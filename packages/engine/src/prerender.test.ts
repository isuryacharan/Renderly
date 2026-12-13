import {
  CURRENT_VERSION,
  evaluateSequence,
  flicksPerFrame,
  frameAt,
  IDENTITY_TRANSFORM,
  projectSchema,
  ProjectStore,
  type Command,
  type Project,
  type SequenceGraph,
} from "@renderly/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  cacheEncodings,
  pictureAt,
  rangeAt,
  RangeKeys,
  rangeFrames,
  rangeLength,
  rangeLoads,
  rangeNeed,
  rangeText,
  type PictureContent,
  type PictureSettings,
} from "./prerender";
import { cutsFromGraph } from "./project";
import { toTimeline, type Cut } from "./timeline";

const SEC = 705_600_000;
const FRAME = SEC / 30;
const T = IDENTITY_TRANSFORM;
const id = (prefix: string) => prefix.padEnd(16, "0");
const SEQ = id("sq");
const MEDIA = [id("ma"), id("mb")];

const content = (over: Partial<PictureContent> = {}): PictureContent => ({
  media: (index) => `file ${index}`,
  lut: (name) => `lut ${name}`,
  effect: (key) => `effect ${key}`,
  sticker: (key) => `sticker ${key}`,
  textItem: (key) => `text ${key}`,
  captionStyle: () => undefined,
  fonts: () => "fonts",
  persons: () => "modnet",
  readsPersons: (key) => key.includes("people"),
  picture: (file) => `picture ${file}`,
  ...over,
});
const settings = (over: Partial<PictureSettings> = {}): PictureSettings => ({
  width: 1920,
  height: 1080,
  fps: [30, 1],
  background: { kind: "color", color: "#000000", blur: 0.5 },
  salt: "test",
  ...over,
});

function project(): Project {
  const clip = (name: string, media: number | null, start: number, frames: number) => ({
    id: id(`c${name}`),
    ...(media === null ? {} : { media: MEDIA[media] }),
    start: start * FRAME,
    duration: frames * FRAME,
    in: media === null ? 0 : 300 * FRAME,
    speed: 1,
    enabled: true,
    components: media === null ? [{ type: "adjust", saturation: -1 }] : [],
  });
  const track = (name: string, kind: string, clips: unknown[]) => ({
    id: id(`t${name}`),
    kind,
    name: "",
    locked: false,
    hidden: false,
    muted: false,
    magnetic: false,
    clips,
  });
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Ranges",
    revision: 0,
    media: MEDIA.map((media, i) => ({
      id: media,
      name: `${i}.mp4`,
      link: "handle",
      path: `${i}.mp4`,
      fingerprint: { size: 1, modified: 1, head: `${i}` },
      duration: 600 * SEC,
      video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
    })),
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          track("a", "video", [
            clip("1", 0, 0, 150),
            clip("2", 1, 150, 200),
            clip("3", 0, 380, 90),
          ]),
          track("b", "video", [clip("4", 1, 70, 100), clip("5", 0, 250, 60)]),
          track("e", "effect", [clip("6", null, 200, 100)]),
        ],
      },
    ],
  }) as Project;
}

const graphOf = (p: Project) => evaluateSequence(p, SEQ) as SequenceGraph;
const timelineOf = (graph: SequenceGraph) =>
  toTimeline(cutsFromGraph(graph, (media) => MEDIA.indexOf(media)));

/**
 * What a viewer sees at a time, taken from core's frame graph and not from the code under test:
 * which footage at which of its frames, placed and treated how, bottom to top.
 */
function seenAt(graph: SequenceGraph, t: number): string {
  return JSON.stringify(
    frameAt(graph, t).layers.map(({ media, sourceTime, clipTime, transform }) => [
      media,
      // An adjustment layer shows no footage: its place in time is not seen.
      media === "" ? null : sourceTime,
      { ...transform, effects: transform.effects.map((use) => ({ ...use, id: undefined })) },
      transform.effects.length > 0 ? clipTime : null,
      transform.grade.grain > 0 ? t : null,
    ]),
  );
}

function seenRanges(graph: SequenceGraph): string[] {
  const length = rangeLength(graph.fps);
  return Array.from({ length: Math.ceil(graph.duration / length) }, (_, i) => {
    const { from, frames } = rangeAt(i, graph.fps, graph.duration);
    return Array.from({ length: frames }, (_, k) => seenAt(graph, from + k * FRAME)).join("\n");
  });
}

const clipId = fc.constantFrom("1", "2", "3", "4", "5", "6").map((n) => id(`c${n}`));
const frames = fc.integer({ min: -80, max: 80 }).map((n) => n * FRAME);
const time = fc.integer({ min: 0, max: 480 }).map((n) => n * FRAME);
const edit: fc.Arbitrary<Command | "undo" | "redo"> = fc.oneof(
  fc.record({ clip: clipId, delta: frames }).map(({ clip, delta }) => ({
    type: "clip.move",
    payload: { clips: [clip], delta },
  })),
  fc
    .record({ clip: clipId, delta: frames, edge: fc.constantFrom("start", "end") })
    .map(({ clip, delta, edge }) => ({
      type: "clip.trim",
      payload: { clips: [clip], edge, delta },
    })),
  fc.record({ clip: clipId, t: time }).map(({ clip, t }) => ({
    type: "clip.split",
    payload: { clips: [clip], t },
  })),
  clipId.map((clip) => ({ type: "clip.delete", payload: { clips: [clip] } })),
  fc
    .record({ clip: clipId, speed: fc.constantFrom(0.5, 2, 1) })
    .map(({ clip, speed }) => ({ type: "clip.speed", payload: { clips: [clip], speed } })),
  fc.record({ clip: clipId, value: fc.constantFrom(0, 30, 90) }).map(({ clip, value }) => ({
    type: "component.setMany",
    payload: { clips: [clip], component: "transform", field: "rotation", value },
  })),
  fc
    .record({ clip: clipId, t: time, value: fc.constantFrom(0.2, 0.9) })
    .chain(({ clip, t, value }) =>
      fc.constantFrom<Command>(
        {
          type: "keyframe.add",
          payload: { clips: [clip], component: "transform", fields: ["opacity"], time: t },
        },
        {
          type: "component.setMany",
          payload: { clips: [clip], component: "transform", field: "opacity", value, time: t },
        },
      ),
    ),
  fc.record({ clip: clipId, value: fc.constantFrom(0, 0.5) }).map(({ clip, value }) => ({
    type: "component.setMany",
    payload: { clips: [clip], component: "adjust", field: "grain", value },
  })),
  fc
    .record({ track: fc.constantFrom("a", "b", "e"), hidden: fc.boolean() })
    .map(({ track, hidden }) => ({
      type: "track.set",
      payload: { track: id(`t${track}`), hidden },
    })),
  fc.constant({
    type: "track.move",
    payload: { sequence: SEQ, tracks: [id("ta")], to: 1 },
  }),
  fc.constantFrom("undo" as const, "redo" as const),
) as fc.Arbitrary<Command | "undo" | "redo">;

describe("ranges", () => {
  it("are two seconds of whole frames at any rate, the last ending with the timeline", () => {
    expect(rangeFrames([30, 1])).toBe(60);
    expect(rangeFrames([30000, 1001])).toBe(60);
    expect(rangeFrames([24000, 1001])).toBe(48);
    expect(rangeFrames([25, 1])).toBe(50);
    for (const fps of [[30000, 1001] as const, [60, 1] as const, [24000, 1001] as const]) {
      const rate: [number, number] = [...fps];
      const step = flicksPerFrame(rate);
      expect(Number.isInteger(rangeLength(rate))).toBe(true);
      const duration = rangeLength(rate) * 2 + 5 * step;
      expect(rangeAt(0, rate, duration).to).toBe(rangeAt(1, rate, duration).from);
      expect(rangeAt(2, rate, duration)).toMatchObject({ frames: 5, to: duration });
    }
  });
});

describe("range keys", () => {
  it("change exactly where the pictures do, through any edits (property)", async () => {
    let changed = 0;
    let kept = 0;
    let edits = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 12 }), async (list) => {
        const store = new ProjectStore(project());
        const keys = new RangeKeys();
        /** Every key made so far, with what it was seen to show. */
        const shown = new Map<string, string>();
        const read = async () => {
          const graph = graphOf(store.project);
          const timeline = timelineOf(graph);
          keys.set(timeline, settings(), content(), "");
          const seen = seenRanges(graph);
          expect(keys.count).toBe(seen.length);
          const out: (string | null)[] = [];
          for (let i = 0; i < seen.length; i++) {
            // A key given at once must be the one the pictures themselves give.
            const quick = keys.key(i);
            const key = await keys.compute(i);
            if (quick !== undefined) expect(quick).toBe(key);
            const fresh = new RangeKeys();
            fresh.set(timeline, settings(), content(), "");
            expect(await fresh.compute(i)).toBe(key);
            if (key !== null) {
              expect(shown.get(key) ?? seen[i]).toBe(seen[i]);
              shown.set(key, seen[i] as string);
            }
            out.push(key);
          }
          return { seen, keys: out };
        };
        let before = await read();
        for (const step of list) {
          if (step === "undo") store.undo();
          else if (step === "redo") store.redo();
          else if (!store.dispatch(step).ok) continue;
          edits++;
          const after = await read();
          const count = Math.min(before.seen.length, after.seen.length);
          for (let i = 0; i < count; i++) {
            const same = before.seen[i] === after.seen[i];
            expect(before.keys[i] === after.keys[i]).toBe(same);
            if (same) kept++;
            else changed++;
          }
          before = after;
        }
      }),
      { numRuns: 60 },
    );
    // The property means nothing unless both happened often.
    expect(edits).toBeGreaterThan(100);
    expect(changed).toBeGreaterThan(100);
    expect(kept).toBeGreaterThan(100);
  }, 120_000);

  it("know every other range at once after an edit, and all of them after its undo", async () => {
    const store = new ProjectStore(project());
    const keys = new RangeKeys();
    const set = () => keys.set(timelineOf(graphOf(store.project)), settings(), content(), "");
    set();
    const all: (string | null)[] = [];
    for (let i = 0; i < keys.count; i++) all.push(await keys.compute(i));
    expect(new Set(all).size).toBe(all.length);
    const edited = store.dispatch({
      type: "component.setMany",
      payload: { clips: [id("c5")], component: "transform", field: "rotation", value: 10 },
    });
    expect(edited.ok).toBe(true);
    set();
    // c5 covers frames 250 to 310: ranges 4 and 5.
    const unknown = all.flatMap((_, i) => (keys.key(i) === undefined ? [i] : []));
    expect(unknown).toEqual([4, 5]);
    for (const i of unknown) expect(await keys.compute(i)).not.toBe(all[i]);
    store.undo();
    set();
    expect(all.map((_, i) => keys.key(i))).toEqual(all);
  });

  const cut = (over: Partial<Cut> = {}): Cut => ({
    source: 0,
    in: 0,
    out: 2 * SEC,
    start: 0,
    ...over,
  });
  const textOf = (cuts: Cut[], s = settings(), c = content()) =>
    rangeText(toTimeline(cuts), 0, s, c);

  it("follow everything else that changes pixels", () => {
    const graded = cut({ transform: { ...T, grade: { ...T.grade, grain: 0.5 }, lut: "x" } });
    const base = textOf([graded]);
    expect(base).not.toBeNull();
    const others = [
      textOf([graded], settings({ width: 1280 })),
      textOf([graded], settings({ salt: "another build" })),
      textOf([graded], settings({ background: { kind: "color", color: "#ff0000", blur: 0.5 } })),
      textOf([graded], settings(), content({ media: () => "another file" })),
      textOf([graded], settings(), content({ lut: () => "another table" })),
      textOf([{ ...graded, in: FRAME }]),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
    // A cut-out is drawn from masks (S11.1): another model is another picture, and none is no key.
    const cutout = {
      background: "none" as const,
      color: "#ffffff",
      blur: 0.5,
      edge: 0,
      outlineWidth: 0,
      outlineColor: "#ffffff",
    };
    const person = cut({ transform: { ...T, cutout } });
    expect(textOf([person], settings(), content({ persons: () => "other" }))).not.toBe(
      textOf([person]),
    );
    expect(textOf([person], settings(), content({ persons: () => null }))).toBeNull();
    expect(textOf([graded], settings(), content({ persons: () => null }))).toBe(base);
    // A generator's picture is its item's, its values' and its time's (S12.1).
    const use = {
      id: "g",
      pack: "p",
      item: "noise",
      version: "1.0.0",
      hash: "one",
      params: { amount: 1 },
      seed: 1,
      rate: [30, 1] as const,
    };
    const made = cut({ source: -1, generator: use });
    const key = textOf([made]);
    expect(key).not.toBeNull();
    expect(textOf([cut({ source: -1, generator: { ...use, params: { amount: 2 } } })])).not.toBe(
      key,
    );
    expect(textOf([made], settings(), content({ effect: () => null }))).toBeNull();
    // What the picture does not use is not in it.
    expect(textOf([graded], settings(), content({ fonts: () => "other fonts" }))).toBe(base);
    // The layer's number is not seen, its order is.
    expect(textOf([{ ...graded, layer: 4 }])).toBe(base);
    const two = [cut({ source: 0, layer: 0 }), cut({ source: 1, layer: 1 })];
    const swapped = [cut({ source: 0, layer: 1 }), cut({ source: 1, layer: 0 })];
    expect(textOf(two)).not.toBe(textOf(swapped));
  });

  it("are not made while something the picture needs is not here", async () => {
    const timeline = toTimeline([cut({ transform: { ...T, lut: "x" } })]);
    const keys = new RangeKeys();
    let lut: string | null = null;
    const late = content({ lut: () => lut });
    keys.set(timeline, settings(), late, "0");
    expect(await keys.compute(0)).toBeNull();
    expect(() => pictureAt(timeline, 0, settings(), late)).toThrow();
    lut = "here";
    keys.set(timeline, settings(), late, "1");
    expect(await keys.compute(0)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("leave empty ranges out", async () => {
    const keys = new RangeKeys();
    keys.set(toTimeline([cut({ start: 4 * SEC })]), settings(), content(), "");
    expect([0, 1, 2].map((i) => keys.empty(i))).toEqual([true, true, false]);
    expect(await keys.compute(0)).toBeNull();
  });
});

describe("what a range costs", () => {
  const use = (item: string) => ({
    id: item,
    pack: "p",
    item,
    version: "1.0.0",
    hash: "",
    params: {},
    seed: 1,
    rate: [30, 1] as [number, number],
  });
  const layer = (n: number, start: number, end: number, item?: string): Cut => ({
    source: 0,
    in: 0,
    out: end - start,
    start,
    layer: n,
    transform: { ...T, effects: item ? [use(item)] : [] },
  });
  const device = (over: object = {}) => ({
    decoders: 5,
    effectMs: new Map<string, number>(),
    fps: [30, 1] as [number, number],
    ...over,
  });

  it("counts layers decoded at once and effects drawn at once", () => {
    const loads = rangeLoads(
      toTimeline([
        layer(0, 0, SEC, "glow"),
        layer(0, SEC, 3 * SEC, "glow"),
        layer(1, 0, SEC / 2, "glow"),
        layer(2, SEC / 2, SEC),
      ]),
      [30, 1],
    );
    expect(loads.map((l) => l.decoded)).toEqual([2, 1]);
    expect(loads[0]?.effects.get("p/glow@1.0.0")).toBe(2);
    expect(loads[1]?.effects.get("p/glow@1.0.0")).toBe(1);
  });

  it("goes by how it played when it has, else by its load", () => {
    const light = { decoded: 1, effects: new Map([["glow", 1]]) };
    const many = { decoded: 6, effects: new Map<string, number>() };
    expect(rangeNeed(light, undefined, device())).toBeNull();
    expect(rangeNeed(many, undefined, device())).toBe("decoders");
    expect(rangeNeed(light, undefined, device({ effectMs: new Map([["glow", 25]]) }))).toBe(
      "effects",
    );
    expect(rangeNeed(light, { start: 0, due: 60, missed: 3 }, device())).toBe("missed");
    expect(rangeNeed(light, { start: 0, due: 60, missed: 1 }, device())).toBeNull();
    // Seen to play at full rate: no estimate overrules that.
    expect(rangeNeed(many, { start: 0, due: 60, missed: 0 }, device())).toBeNull();
    // Too little of it played to say.
    expect(rangeNeed(light, { start: 0, due: 10, missed: 9 }, device())).toBeNull();
  });
});

describe("range encoding", () => {
  it("asks for a coarser quantizer above full HD, and never states a rate 4K encoders refuse", () => {
    expect(cacheEncodings(1920, 1080).map((e) => e.quantizer)).toEqual([20, 10]);
    expect(cacheEncodings(3840, 2160)[0]).toMatchObject({ quantizer: 24 });
    for (const e of cacheEncodings(3840, 2160)) expect(e.config.framerate).toBe(30);
  });
});
