import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./compound-commands";
import "./audio-commands";
import "./reference-commands";
import "./sequence-commands";
import { nestedTrackId } from "./compound-commands";
import { deeperThanAllowed } from "./timeline-commands";
import { MAX_NESTING, nestAt, placedMatrix } from "./compound";
import { evaluateAudio } from "./evaluate-audio";
import { evaluateSequence, frameAt, sourceTimeOf, type GraphClip } from "./evaluate";
import { applyMatrix, layerMatrix } from "./matrix";
import { serialiseProject } from "./migrate";
import { checkTimeline } from "./timeline";
import {
  CURRENT_VERSION,
  nestingProblem,
  projectSchema,
  type Clip,
  type Project,
  type Track,
} from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const F = SEC / 30;
const SEQ = id("sq");
const NEST = id("nq");
const AV = id("mav");

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({
  id: id(`c${name}`),
  media: AV,
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

const track = (name: string, kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}) => ({
  id: id(`t${name}`),
  kind,
  name: name.toUpperCase(),
  clips,
  ...extra,
});

const sequence = (sid: string, tracks: unknown[]) => ({
  id: sid,
  name: sid,
  width: 1920,
  height: 1080,
  fps: [30, 1],
  tracks,
});

function make(sequences: unknown[]): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Compounds",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(60),
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
      },
    ],
    sequences,
  });
}

/** V1: a [0,2) b [2,5) from 10 s · A1: e [0,4) · V2: c [1,3) · V3: g [6,7). */
const editProject = () =>
  make([
    sequence(SEQ, [
      track("v1", "video", [clip("a", 0, 2), clip("b", 2, 3, { in: s(10) })]),
      track("a1", "audio", [clip("e", 0, 4)]),
      track("v2", "video", [clip("c", 1, 2, { in: s(20) })]),
      track("v3", "video", [clip("g", 6, 1)]),
    ]),
  ]);

const bytes = (p: Project) => serialiseProject({ ...p, revision: 0 });

describe("compound.make and compound.expand", () => {
  // Regression (fuzz seeds 761152121 and -1370012303, 2026-12-11): once tracks can be reordered,
  // the lowest video track need not be the magnetic one, so make left a hole on the magnetic
  // track the clips came from, and expand could put clips back along it with a hole before them.
  it("keeps a magnetic track packed when it is not the compound's track", () => {
    const store = new ProjectStore(
      make([
        sequence(SEQ, [
          track("v2", "video", [clip("c", 4, 2, { in: s(20) })]),
          track("v1", "video", [clip("a", 0, 2), clip("b", 2, 3, { in: s(10) })], {
            magnetic: true,
          }),
        ]),
      ]),
    );
    const made = store.dispatch({
      type: "compound.make",
      payload: { clips: [id("ca"), id("cc")], sequence: NEST, clip: id("kk") },
    });
    expect(made.ok ? "ok" : made.error.message).toBe("ok");
    expect(checkTimeline(store.project)).toEqual([]);
    const [v2, v1] = store.project.sequences[0]?.tracks ?? [];
    // The compound sits on V2 over a and c's span; b closes up to 0 on the magnetic V1.
    expect(v2?.clips.map((c) => [c.id, c.start, c.duration])).toEqual([[id("kk"), 0, s(6)]]);
    expect(v1?.clips.map((c) => [c.id, c.start])).toEqual([[id("cb"), 0]]);
    // Expanded, a goes back on V1 at 0 s and the track is packed (a, then b).
    const expanded = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
    expect(expanded.ok ? "ok" : expanded.error.message).toBe("ok");
    expect(checkTimeline(store.project)).toEqual([]);
    const after = store.project.sequences[0]?.tracks ?? [];
    expect(after[1]?.clips.map((c) => [c.id, c.start])).toEqual([
      [id("ca"), 0],
      [id("cb"), s(2)],
    ]);
    expect(after[0]?.clips.map((c) => [c.id, c.start])).toEqual([[id("cc"), s(4)]]);
  });

  // Regression (fuzz seed 1943891986): a frame-rate change after make left the nested clips on
  // the old grid, and expand put them off the new one.
  it("expand refuses a compound whose sequence has another frame rate", () => {
    const store = new ProjectStore(editProject());
    store.dispatch({
      type: "compound.make",
      payload: { clips: [id("cc")], sequence: NEST, clip: id("kk") },
    });
    expect(
      store.dispatch({ type: "sequence.set", payload: { sequence: SEQ, fps: [25, 1] } }).ok,
    ).toBe(true);
    const result = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
    expect(result.ok ? "ok" : result.error.message).toMatch(/another frame rate/);
    expect(checkTimeline(store.project)).toEqual([]);
  });

  // Found by the timeline fuzz test (seed -1096548287).
  it("expand refuses a clip that shows the main sequence, which would be deleted", () => {
    const store = new ProjectStore(
      make([
        sequence(SEQ, [track("v", "video", [clip("a", 0, 1)])]),
        sequence(NEST, [
          track("w", "video", [clip("m", 0, 1, { media: undefined, sequence: SEQ })]),
        ]),
      ]),
    );
    const result = store.dispatch({ type: "compound.expand", payload: { clip: id("cm") } });
    expect(result.ok ? "ok" : result.error.message).toContain("main sequence");
  });

  it("expand onto a magnetic track that has room later keeps it packed", () => {
    const store = new ProjectStore(
      make([
        sequence(SEQ, [
          track("v2", "video", [clip("c", 8, 2)]),
          track("v1", "video", [clip("a", 0, 2)], { magnetic: true }),
        ]),
      ]),
    );
    expect(
      store.dispatch({
        type: "compound.make",
        payload: { clips: [id("cc")], sequence: NEST, clip: id("kk") },
      }).ok,
    ).toBe(true);
    // The compound moves later on V2; its nested track goes back to V2, made a magnetic track
    // in between, so the clip lands at 9 s and closes up to 0.
    store.dispatch({ type: "clip.move", payload: { clips: [id("kk")], delta: s(1) } });
    store.dispatch({ type: "track.set", payload: { tracks: [id("tv2")], magnetic: true } });
    const expanded = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
    expect(expanded.ok ? "ok" : expanded.error.message).toBe("ok");
    expect(checkTimeline(store.project)).toEqual([]);
    expect(store.project.sequences[0]?.tracks[0]?.clips.map((c) => [c.id, c.start])).toEqual([
      [id("cc"), 0],
    ]);
  });

  it("make moves clips into a new sequence and puts a compound in their place", () => {
    const store = new ProjectStore(editProject());
    const result = store.dispatch({
      type: "compound.make",
      payload: {
        clips: [id("ca"), id("cb"), id("cc"), id("ce")],
        sequence: NEST,
        clip: id("kk"),
      },
    });
    expect(result.ok).toBe(true);
    const [main, nested] = store.project.sequences;
    expect(nested?.id).toBe(NEST);
    expect(nested?.tracks.map((t) => [t.id, t.kind])).toEqual([
      [nestedTrackId(id("tv1"), NEST), "video"],
      [nestedTrackId(id("ta1"), NEST), "audio"],
      [nestedTrackId(id("tv2"), NEST), "video"],
    ]);
    expect(nested?.tracks[2]?.clips[0]).toMatchObject({ id: id("cc"), start: s(1) });
    const v1 = main?.tracks[0]?.clips.map((c) => [c.id, c.start, c.duration, c.sequence]);
    expect(v1).toEqual([[id("kk"), 0, s(5), NEST]]);
    expect(main?.tracks[1]?.clips).toEqual([]);
  });

  it("refuses to cover a clip left on its track", () => {
    const store = new ProjectStore(editProject());
    const result = store.dispatch({
      type: "compound.make",
      payload: { clips: [id("ca"), id("ce")], sequence: NEST, clip: id("kk") },
    });
    // a [0,2) and e [0,4): the compound would be [0,4) on V1, over b [2,5).
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/cover other clips/);
  });

  it("make then expand gives back the same bytes (any selection)", () => {
    const ids = ["ca", "cb", "ce", "cc", "cg"].map(id);
    let made = 0;
    fc.assert(
      fc.property(fc.subarray(ids, { minLength: 1 }), fc.boolean(), (chosen, linked) => {
        const store = new ProjectStore(editProject());
        const before = bytes(store.project);
        const result = store.dispatch({
          type: "compound.make",
          payload: { clips: chosen, sequence: NEST, clip: id("kk"), linked },
        });
        if (!result.ok) return;
        made++;
        expect(bytes(store.project)).not.toBe(before);
        const back = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
        expect(back.ok).toBe(true);
        expect(bytes(store.project)).toBe(before);
      }),
      { numRuns: 200 },
    );
    expect(made).toBeGreaterThan(20);
  });

  it("expand refuses a compound with changes of its own or trimmed through a clip", () => {
    const store = new ProjectStore(editProject());
    store.dispatch({
      type: "compound.make",
      payload: { clips: [id("cg")], sequence: NEST, clip: id("kk") },
    });
    expect(
      store.dispatch({ type: "clip.speed", payload: { clips: [id("kk")], speed: 2 } }).ok,
    ).toBe(true);
    const fast = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
    expect(fast.ok).toBe(false);
    store.undo();
    store.dispatch({
      type: "clip.trim",
      payload: { clips: [id("kk")], edge: "end", delta: -s(0.5) },
    });
    const trimmed = store.dispatch({ type: "compound.expand", payload: { clip: id("kk") } });
    expect(trimmed.ok).toBe(false);
    if (!trimmed.ok) expect(trimmed.error.message).toMatch(/trimmed through/);
  });

  it("clip.speed refuses a curve on a compound clip", () => {
    const store = new ProjectStore(editProject());
    store.dispatch({
      type: "compound.make",
      payload: { clips: [id("cg")], sequence: NEST, clip: id("kk") },
    });
    const result = store.dispatch({
      type: "clip.speed",
      payload: {
        clips: [id("kk")],
        curve: [
          { x: 0, v: 1 },
          { x: 1, v: 2 },
        ],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/constant speed/);
  });
});

describe("nesting limits", () => {
  it("refuses a cycle in the commands", () => {
    const store = new ProjectStore(editProject());
    store.dispatch({
      type: "compound.make",
      payload: { clips: [id("cg")], sequence: NEST, clip: id("kk") },
    });
    const nestedTrack = nestedTrackId(id("tv3"), NEST);
    const result = store.dispatch({
      type: "clip.add",
      payload: {
        track: nestedTrack,
        clips: [{ id: id("cyc"), sequence: SEQ, start: s(5), duration: s(1) }],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/contain itself/);
  });

  it("allows eight levels and refuses a ninth", () => {
    const store = new ProjectStore(editProject());
    let inner = id("cg");
    for (let level = 1; level <= MAX_NESTING + 1; level++) {
      const result = store.dispatch({
        type: "compound.make",
        payload: { clips: [inner], sequence: id(`n${level}q`), clip: id(`k${level}k`) },
      });
      if (level <= MAX_NESTING) {
        expect(result.ok, `level ${level}`).toBe(true);
        inner = id(`k${level}k`);
      } else {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("rejected");
          expect(result.error.message).toMatch(/8 levels/);
        }
      }
    }
    expect(nestingProblem(store.project.sequences)).toBeNull();
    // The innermost sequence holding any compound (clip.add's check) would be a ninth level.
    const withEmpty = {
      sequences: [
        ...store.project.sequences,
        { ...store.project.sequences[0]!, id: id("em"), tracks: [] },
      ],
    };
    expect(deeperThanAllowed(withEmpty, id("n1q"), id("em"))).toBe(true);
    expect(deeperThanAllowed(withEmpty, id("n2q"), id("em"))).toBe(false);
  });

  it("the whole-project check refuses a cycle and nesting past eight levels", () => {
    const compoundOf = (name: string, of: string) =>
      clip(name, 0, 1, { media: undefined, sequence: of });
    const cyclic = projectSchema().safeParse({
      ...editProject(),
      sequences: [
        sequence(SEQ, [track("v1", "video", [compoundOf("x", NEST)])]),
        sequence(NEST, [track("v9", "video", [compoundOf("y", SEQ)])]),
      ],
    });
    expect(cyclic.success).toBe(false);
    const chain = (levels: number) =>
      Array.from({ length: levels + 1 }, (_, i) =>
        sequence(
          id(`q${i}q`),
          i < levels ? [track(`v${i}`, "video", [compoundOf(`z${i}`, id(`q${i + 1}q`))])] : [],
        ),
      );
    expect(projectSchema().safeParse({ ...editProject(), sequences: chain(8) }).success).toBe(true);
    const nine = projectSchema().safeParse({ ...editProject(), sequences: chain(9) });
    expect(nine.success).toBe(false);
    if (!nine.success) expect(JSON.stringify(nine.error.issues)).toMatch(/at most 8 levels/);
  });
});

describe("evaluating a compound", () => {
  /** S: V1 compound K [1 s, 3 s) of N from 0.5 s at `speed` · N: V1 a [0,2) from 10 s, b [2,6). */
  const nestedProject = (speed: number, extra: Partial<Clip> = {}) =>
    make([
      sequence(SEQ, [
        track("v1", "video", [
          clip("k", 1, 2, { media: undefined, sequence: NEST, in: s(0.5), speed, ...extra }),
        ]),
      ]),
      sequence(NEST, [
        track("n1", "video", [clip("a", 0, 2, { in: s(10) }), clip("b", 2, 4, { in: s(30) })]),
        track("na", "audio", [clip("e", 0, 6, { in: s(40) })]),
      ]),
    ]);

  const graphClip = (p: Project, name: string) =>
    evaluateSequence(p, SEQ)
      .layers.flatMap((l) => l.clips)
      .find((c) => c.clip === id(`c${name}`)) as GraphClip;

  it("maps nested time exactly at clip edges and under a constant speed", () => {
    for (const speed of [1, 2, 0.5]) {
      const p = nestedProject(speed);
      const a = graphClip(p, "a");
      const b = graphClip(p, "b");
      // Nested time n = 0.5 s + speed × (t − 1 s): a ends, and b starts, at n = 2 s.
      const cut = s(1) + Math.round(s(1.5) / speed);
      expect(a.start).toBe(s(1));
      expect(sourceTimeOf(a, s(1))).toBe(s(10.5));
      if (cut < s(3)) {
        expect(a.start + a.duration).toBe(cut);
        expect(b.start).toBe(cut);
        expect(sourceTimeOf(b, cut)).toBe(s(30));
      }
      for (let t = s(1); t < s(3); t += F) {
        const n = s(0.5) + speed * (t - s(1));
        const shown = n < s(2) ? a : b;
        const expected = n < s(2) ? s(10) + n : s(30) + n - s(2);
        if (t < shown.start || t >= shown.start + shown.duration) continue;
        expect(sourceTimeOf(shown, t)).toBe(Math.round(expected));
      }
    }
  });

  it("a frozen compound shows one nested frame", () => {
    const p = nestedProject(0);
    const a = graphClip(p, "a");
    expect(a.freeze).toBe(true);
    expect(a.in).toBe(s(10.5));
  });

  it("at the identity, nested layers are placed exactly as un-nested ones", () => {
    const p = nestedProject(1);
    const a = graphClip(p, "a");
    const frame = frameAt(evaluateSequence(p, SEQ), s(1.5));
    const layer = frame.layers[0];
    expect(layer?.clip).toBe(id("ca"));
    const nested = placedMatrix(layer?.transform as never, 1920, 1080);
    const plain = layerMatrix(a.transform, 1920, 1080);
    for (const point of [
      [0, 0],
      [960, 540],
      [-300, 200],
    ] as const) {
      const [x0, y0] = applyMatrix(nested, point[0], point[1]);
      const [x1, y1] = applyMatrix(plain, point[0], point[1]);
      expect(x0).toBeCloseTo(x1, 6);
      expect(y0).toBeCloseTo(y1, 6);
    }
    expect(nestAt(a.chain, s(1.5))?.planes.length).toBe(12);
  });

  it("skips a compound past the nesting limit or in a cycle", () => {
    const p = make([
      sequence(SEQ, [
        track("v1", "video", [clip("k", 0, 1, { media: undefined, sequence: NEST })]),
      ]),
      sequence(NEST, [track("n1", "video", [clip("a", 0, 1)])]),
    ]);
    // Make a cycle by hand (the schema would refuse it; the evaluator must not loop).
    (p.sequences[1]?.tracks[0]?.clips as Clip[]).push(
      clip("back", 1, 1, { media: undefined, sequence: SEQ }),
    );
    const graph = evaluateSequence(p, SEQ);
    expect(graph.skipped).toContainEqual({ clip: id("cback"), reason: "compound" });
  });
});

describe("a compound's sound", () => {
  const project = (speed: number, components: unknown[] = []) =>
    make([
      sequence(SEQ, [
        track("v1", "video", [
          clip("k", 1, 2, {
            media: undefined,
            sequence: NEST,
            in: s(0.5),
            speed,
            components: components as Clip["components"],
          }),
        ]),
      ]),
      sequence(NEST, [track("na", "audio", [clip("e", 0, 6, { in: s(40) })])]),
    ]);

  it("plays the nested voices trimmed to the compound, on its track", () => {
    const graph = evaluateAudio(project(1), SEQ);
    expect(graph.voices).toHaveLength(1);
    expect(graph.voices[0]).toMatchObject({
      clip: id("ce"),
      track: 0,
      in: s(40.5),
      start: s(1),
      end: s(3),
      fadeStart: s(0.5),
    });
    expect(graph.voices[0]?.timing).toBeUndefined();
    expect(graph.voices[0]?.outer).toHaveLength(1);
  });

  it("gives a nested voice its path id, so two compounds keep it apart (S8.2)", () => {
    const p = make([
      sequence(SEQ, [
        track("v1", "video", [clip("k", 1, 2, { media: undefined, sequence: NEST })]),
        track("v2", "video", [clip("j", 1, 2, { media: undefined, sequence: NEST })]),
      ]),
      sequence(NEST, [track("na", "audio", [clip("e", 0, 6)])]),
    ]);
    const ids = evaluateAudio(p, SEQ).voices.map((v) => [v.clip, v.id]);
    expect(ids).toEqual([
      [id("ce"), `${id("ck")}/${id("ce")}`],
      [id("ce"), `${id("cj")}/${id("ce")}`],
    ]);
  });

  it("maps a constant speed into the voice's timing", () => {
    const voice = evaluateAudio(project(2), SEQ).voices[0];
    expect(voice).toMatchObject({ in: s(40.5), start: s(1), end: s(3), keyRate: 2 });
    expect(voice?.timing).toEqual({ duration: s(2), span: s(4) });
  });

  it("carries the compound's volume, pan and fades as an outer stage", () => {
    const voice = evaluateAudio(
      project(1, [
        { type: "audio", gain: -6, pan: 0.5 },
        { type: "audioFade", in: s(0.25), out: 0 },
      ]),
      SEQ,
    ).voices[0];
    expect(voice?.outer?.[0]).toMatchObject({
      gain: -6,
      pan: 0.5,
      start: s(1),
      end: s(3),
      fadeIn: s(0.25),
      keyStart: s(1),
      keyRate: 1,
    });
  });

  it("is silent when frozen or turned off", () => {
    expect(evaluateAudio(project(0), SEQ).voices).toHaveLength(0);
    expect(evaluateAudio(project(1, [{ type: "audio", enabled: false }]), SEQ).voices).toHaveLength(
      0,
    );
  });
});

describe("parents and mattes inside compounds (S7.3, S7.5 with S7.2)", () => {
  const transform = (extra: Record<string, unknown>) => ({ type: "transform", ...extra });
  // Nested: P a parent whose position moves over 2 s, C its child, U matted by S (luma).
  const nestedTracks = () => [
    track("np", "video", [
      clip("p", 0, 4, {
        components: [
          transform({
            rotation: 20,
            keys: {
              position: [
                { t: 0, v: [0, 0], ease: "linear" },
                { t: s(2), v: [0.2, -0.1], ease: "linear" },
              ],
            },
          }),
        ],
      }),
    ]),
    track("nc", "video", [
      clip("k", 0, 4, { components: [transform({ parent: id("cp"), scale: [0.5, 0.5] })] }),
    ]),
    track("ns", "video", [clip("s", 0, 2)]),
    track("nv", "video", [
      clip("v", 0, 4, { components: [{ type: "matte", source: id("cs"), channel: "luma" }] }),
    ]),
  ];
  // The compound twice, from 1 s into the nested sequence: at 3 s (moved) and at 10 s.
  const played = (compound: Record<string, unknown>[] = []) =>
    make([
      sequence(SEQ, [
        track("v1", "video", [
          clip("y", 3, 3, { media: undefined, sequence: NEST, in: s(1), components: compound }),
        ]),
        track("v2", "video", [clip("z", 10, 3, { media: undefined, sequence: NEST, in: s(1) })]),
      ]),
      sequence(NEST, nestedTracks()),
    ]);

  it("places a nested child through its parent at the nested sequence's time, inside the chain", () => {
    const project = played([transform({ position: [0.1, 0.05], scale: [0.8, 0.8] })]);
    const graph = evaluateSequence(project, SEQ);
    const alone = evaluateSequence(project, NEST);
    // 3.5 s played is 1.5 s of the nested sequence (the compound starts at 3 s, from 1 s in).
    const at = frameAt(graph, s(3.5)).layers.find((l) => l.clip === id("ck"));
    const own = frameAt(alone, s(1.5)).layers.find((l) => l.clip === id("ck"));
    expect(at?.transform.nest).toBeDefined();
    expect(at?.transform.parents).toHaveLength(1);
    // Inside the chain the child is placed exactly as in the nested sequence on its own.
    const inner = layerMatrix(at!.transform, 1920, 1080);
    const plain = layerMatrix(own!.transform, 1920, 1080);
    inner.forEach((v, i) => expect(v).toBeCloseTo(plain[i] as number, 9));
    // And the chain is outside it: O · F · P · L.
    const placed = placedMatrix(at!.transform, 1920, 1080);
    const nest = at!.transform.nest!;
    const [x, y] = applyMatrix(placed, 100, 50);
    const [ix, iy] = applyMatrix(inner, 100, 50);
    const [ox, oy] = applyMatrix(nest.outer, ix, iy);
    expect(x).toBeCloseTo(ox, 6);
    expect(y).toBeCloseTo(oy, 6);
  });

  it("names a nested matte source by its compound's path, so two uses keep their mattes apart", () => {
    const graph = evaluateSequence(played(), SEQ);
    const first = frameAt(graph, s(3.5));
    const second = frameAt(graph, s(10.5));
    for (const [frame, compound] of [
      [first, id("cy")],
      [second, id("cz")],
    ] as const) {
      const user = frame.layers.find((l) => l.clip === id("cv"));
      const source = frame.layers.find((l) => l.clip === id("cs"));
      expect(user?.matte?.source).toBe(`/${compound}/${id("cs")}`);
      expect(user?.matte?.empty).toBe(false);
      expect(source?.matteSource).toBe(true);
      expect(source?.ref).toBe(`/${compound}/${id("cs")}`);
    }
    // S covers the nested sequence's first 2 s: 1 s of it from the compound's in-point, so from
    // 4 s played the user's matte is empty.
    const later = frameAt(graph, s(4.5)).layers.find((l) => l.clip === id("cv"));
    expect(later?.matte?.empty).toBe(true);
    expect(frameAt(graph, s(4.5)).layers.some((l) => l.clip === id("cs"))).toBe(false);
  });

  it("places a compound through its own parent, and carries its own matte on its link", () => {
    const base = played();
    const main = base.sequences[0]!;
    // A null on an effect track moves the compound; S2 on V3 mattes it.
    const withRefs = make([
      sequence(SEQ, [
        ...main.tracks.map((t) =>
          t.id === id("tv1")
            ? {
                ...t,
                clips: t.clips.map((c) => ({
                  ...c,
                  components: [
                    transform({ parent: id("cn") }),
                    { type: "matte", source: id("cw"), channel: "alpha" },
                  ],
                })),
              }
            : t,
        ),
        track("v3", "video", [clip("w", 0, 20)]),
        track("e1", "effect", [
          clip("n", 0, 20, {
            media: undefined,
            components: [{ type: "null" }, transform({ position: [0.25, 0] })],
          }),
        ]),
      ]),
      base.sequences[1],
    ]);
    const graph = evaluateSequence(withRefs, SEQ);
    const layer = frameAt(graph, s(3.5)).layers.find((l) => l.clip === id("ck"));
    const link = layer?.transform.nest;
    const plain = frameAt(evaluateSequence(base, SEQ), s(3.5)).layers.find(
      (l) => l.clip === id("ck"),
    );
    // The null moves the whole compound a quarter of the frame to the right.
    const [x] = applyMatrix(placedMatrix(layer!.transform, 1920, 1080), 0, 0);
    const [px] = applyMatrix(placedMatrix(plain!.transform, 1920, 1080), 0, 0);
    expect(link).toBeDefined();
    expect(x - px).toBeCloseTo(0.25 * 1920, 6);
    const chain = graph.layers.flatMap((l) => l.clips).find((c) => c.clip === id("ck"))?.chain;
    expect(chain?.[0]?.matte).toMatchObject({ source: id("cw"), channel: "alpha" });
  });

  it("refuses a compound as a matte source", () => {
    const store = new ProjectStore(
      make([
        sequence(SEQ, [
          track("v1", "video", [clip("y", 0, 3, { media: undefined, sequence: NEST })]),
          track("v2", "video", [clip("a", 0, 3)]),
        ]),
        sequence(NEST, [track("nv", "video", [clip("b", 0, 3)])]),
      ]),
    );
    const result = store.dispatch({
      type: "matte.set",
      payload: { clip: id("ca"), source: id("cy"), channel: "alpha", invert: false },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/compound clip cannot be a matte source/);
  });
});
