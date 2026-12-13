import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import "./audio-commands";
import "./basic-commands";
import "./compound-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./remap-command";
import "./reverse-command";
import "./sequence-commands";
import "./text-commands";
import { captionSources } from "./caption-generate";
import type { Command } from "./commands";
import { clockAt, keyedTime } from "./clock";
import { cutPoints, evaluateSequence, frameAt, graphHash, sourceTimeOf } from "./evaluate";
import { audioGraphHash, evaluateAudio, type AudioVoice } from "./evaluate-audio";
import type { Key } from "./keyframes";
import { clipSubject } from "./loudness";
import { serialiseProject } from "./migrate";
import { remapOf, remapPieces, remapTimes, REVERSE_SLACK, type RemapComponent } from "./remap";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, clipMarkerTimes } from "./timeline";
import { presetCurve, sourceOffset } from "./timemap";

// Thousands of random clips: a few seconds beside the other files on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30;
const SEQ = id("sq");
const NEST = id("sn");
const DEEP = id("sd");
const A = id("ca");
const S = id("cs");
/** A length that is no whole number of frames, as real files have. */
const LENGTH = 60 * SEC + 12_345;

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}) => ({
  id: id(name),
  media: id("mav"),
  start: Math.round(start * SEC),
  duration: Math.round(duration * SEC),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});
const compound = (name: string, sequence: string, start: number, duration: number) => {
  const made: Partial<Clip> = { ...clip(name, start, duration), sequence };
  delete made.media;
  return made as Clip;
};
const linked = { type: "link", group: id("gr") };

const track = (name: string, kind: string, clips: unknown[], magnetic = false) => ({
  id: id(name),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic,
  clips,
});
const sequence = (name: string, tracks: unknown[]) => ({
  id: name,
  name,
  width: 1920,
  height: 1080,
  fps: [30, 1],
  sampleRate: 48_000,
  tracks,
  markers: [],
});

function project(main: unknown[], nested: unknown[] = [], deep: unknown[] = []): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Remap",
    revision: 0,
    media: [
      {
        id: id("mav"),
        name: "a.mp4",
        link: "handle",
        path: "a.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: LENGTH,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
      },
    ],
    sequences: [sequence(SEQ, main), sequence(NEST, nested), sequence(DEEP, deep)],
  }) as Project;
}

/** A picture from 10 s with its sound, and a clip after it. */
const plain = (extra: Partial<Clip> = {}) =>
  project([
    track("tv", "video", [
      clip("ca", 0, 4, {
        in: 10 * SEC,
        ...extra,
        components: [linked, ...(extra.components ?? [])] as never,
      }),
      clip("cb", 4, 2, { in: 2 * SEC }),
    ]),
    track("ta", "audio", [
      clip("cs", 0, 4, {
        in: 10 * SEC,
        ...extra,
        components: [linked, ...(extra.components ?? [])] as never,
      }),
    ]),
  ]);

function open(p: Project) {
  const store = new ProjectStore(p);
  const ok = (type: string, payload: unknown) => {
    const result = store.dispatch({ type, payload } as Command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const fails = (type: string, payload: unknown) => {
    const before = store.project;
    const result = store.dispatch({ type, payload } as Command);
    expect(result.ok).toBe(false);
    expect(store.project).toBe(before);
    return result.ok ? "" : result.error.message;
  };
  const get = (clipId: string) =>
    store.project.sequences
      .flatMap((s) => s.tracks)
      .flatMap((t) => t.clips)
      .find((c) => c.id === clipId) as Clip;
  return { store, ok, fails, get };
}

const remap = (time: Key[], extra: object[] = []) =>
  [{ type: "remap", time: 0, keys: { time } }, ...extra] as never;
const key = (t: number, v: number, ease: Key["ease"] = "linear", more: Partial<Key> = {}): Key => ({
  t: Math.round(t * SEC),
  v: Math.round(v * SEC),
  ease,
  ...more,
});

/**
 * The real source time whose frame a graph clip shows at `t`: backwards, the decoder looks up
 * `reverse − r − slack` (media time.ts).
 */
function shown(c: Parameters<typeof sourceTimeOf>[0], t: number): number {
  const s = sourceTimeOf(c, t);
  return c.reverse === undefined ? s : c.reverse - s - REVERSE_SLACK;
}
const frameOf = (s: number) => Math.floor(s / F);

/** Keys with every ease, holds, backwards stretches, overshoots and behaviours outside them. */
const keysArb = (duration: number, length: number): fc.Arbitrary<Key[]> =>
  fc
    .record({
      times: fc.uniqueArray(fc.integer({ min: -30, max: Math.round(duration / F) + 30 }), {
        minLength: 1,
        maxLength: 6,
      }),
      values: fc.array(fc.integer({ min: 0, max: Math.round(length / F) }), {
        minLength: 6,
        maxLength: 6,
      }),
      same: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
      eases: fc.array(fc.constantFrom("hold", "linear", "auto", "bezier"), {
        minLength: 6,
        maxLength: 6,
      }),
      handles: fc.array(
        fc.option(
          fc.tuple(
            fc.double({ min: -1, max: 2, noNaN: true }),
            fc.double({ min: 0.05, max: 0.9, noNaN: true }),
          ),
        ),
        {
          minLength: 6,
          maxLength: 6,
        },
      ),
      before: fc.constantFrom(undefined, "loop", "pingPong", "continue"),
      after: fc.constantFrom(undefined, "loop", "pingPong", "continue"),
    })
    .map(({ times, values, same, eases, handles, before, after }) => {
      const sorted = [...times].sort((a, b) => a - b);
      const keys = sorted.map((t, i): Key => {
        const next = sorted[i + 1];
        const handle = handles[i];
        return {
          t: t * F,
          v: (same[i] && i > 0 ? (values[i - 1] as number) : (values[i] as number)) * F,
          ease: eases[i] as Key["ease"],
          ...(handle && next !== undefined && eases[i] === "bezier"
            ? { out: [Math.round((next - t) * F * handle[1]), handle[0]] as [number, number] }
            : {}),
        };
      });
      if (keys.length > 1) {
        if (before) (keys[0] as Key).before = before as never;
        if (after) (keys[keys.length - 1] as Key).after = after as never;
      }
      return keys;
    });

describe("stretches", () => {
  it("cover the clip end to end, each running one way", () => {
    fc.assert(
      fc.property(keysArb(4 * SEC, 8 * SEC), (keys) => {
        const duration = 4 * SEC;
        const length = 8 * SEC;
        const pieces = remapPieces(keys, duration, length);
        expect(pieces[0]?.from).toBe(0);
        expect(pieces[pieces.length - 1]?.to).toBe(duration);
        pieces.forEach((p, i) => {
          if (i > 0) expect(p.from).toBe(pieces[i - 1]?.to);
          if (p.to - p.from < 100) return;
          // Sampled inside; a stretch may have taken in a sliver at either end.
          const edge = Math.min(REVERSE_SLACK, (p.to - p.from) / 4);
          let last = keyedTime(keys, Math.ceil(p.from + edge), length - 1);
          for (let k = 1; k <= 40; k++) {
            const t = Math.floor(p.from + edge + ((p.to - p.from - 2 * edge) * k) / 40);
            const v = keyedTime(keys, t, length - 1);
            if (p.direction === 0) expect(Math.abs(v - last)).toBeLessThanOrEqual(32);
            else expect((v - last) * p.direction).toBeGreaterThanOrEqual(-32);
            last = v;
          }
        });
      }),
      { numRuns: 1000 },
    );
  });

  it("finds holds, turns inside a curve, the source's end and repeated cycles", () => {
    const dirs = (keys: Key[], d: number, length = 60) =>
      remapPieces(keys, d * SEC, length * SEC).map((p) => p.direction);
    expect(dirs([key(0, 1), key(1, 2, "hold"), key(2, 2), key(3, 0)], 3)).toEqual([1, 0, -1]);
    expect(dirs([key(0, 1), key(1, 5)], 2, 3)).toEqual([1, 0]);
    expect(dirs([key(0, 0), key(1, 1, "linear", { after: "pingPong" })], 3)).toEqual([1, -1, 1]);
    expect(dirs([key(0, 0), key(1, 1, "linear", { after: "loop" })], 3)).toEqual([1, 1, 1]);
    // An overshoot: past the value, then back to it.
    expect(
      dirs(
        [
          key(0, 1, "bezier", { out: [SEC / 3, 1.8] }),
          key(1, 3, "bezier", { in: [-SEC / 3, 0.5] }),
        ],
        1,
      ),
    ).toEqual([1, -1]);
  });

  it("finds every time a moment is shown", () => {
    const r = {
      type: "remap",
      time: 0,
      keys: { time: [key(0, 0), key(1, 2), key(2, 0)] },
    } as RemapComponent;
    const times = remapTimes(r, 2 * SEC, SEC);
    expect(times).toEqual([SEC / 2, 1.5 * SEC]);
  });
});

describe("clip.remap", () => {
  const frames = (p: Project, from = 0, to = 4) => {
    const graph = evaluateSequence(p, SEQ);
    const out: (number | null)[] = [];
    for (let n = Math.round(from * 30); n < Math.round(to * 30); n++) {
      const c = graph.layers[0]?.clips.find(
        (x) => x.start <= n * F && n * F < x.start + x.duration,
      );
      out.push(c ? frameOf(shown(c, n * F)) : null);
    }
    return out;
  };

  it.each([
    ["speed 1", {}],
    ["twice as fast", { speed: 2 }],
    ["a quarter", { speed: 0.25 }],
  ])("keeps every frame and gives the clip back: %s", (_, extra) => {
    const { store, ok, get } = open(plain(extra));
    const before = frames(store.project);
    const start = serialiseProject({ ...store.project, revision: 0 });
    ok("clip.remap", { clips: [A], on: true });
    expect(get(A)).toMatchObject({ in: 0, speed: 1, duration: 4 * SEC });
    expect(remapOf(get(S))?.keys).toEqual(remapOf(get(A))?.keys);
    expect(frames(store.project)).toEqual(before);
    ok("clip.remap", { clips: [A], on: false });
    expect(get(A)).toMatchObject({ in: 10 * SEC, ...extra });
    expect(frames(store.project)).toEqual(before);
    store.undo();
    store.undo();
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(start);
  });

  it("keeps every frame of a reversed clip, and its markers on their pictures", () => {
    const { store, ok, get } = open(plain());
    ok("clipMarker.add", { clip: A, id: id("k1"), time: SEC });
    ok("clip.reverse", { clips: [A], reversed: true });
    const before = frames(store.project);
    const marks = clipMarkerTimes(get(A)).map((m) => m.time);
    ok("clip.remap", { clips: [A], on: true });
    expect(get(A).components.some((c) => (c as { type: string }).type === "reverse")).toBe(false);
    expect(frames(store.project)).toEqual(before);
    const after = clipMarkerTimes(get(A)).map((m) => m.time);
    expect(Math.abs((after[0] ?? 0) - (marks[0] ?? 0))).toBeLessThan(2 * REVERSE_SLACK);
    ok("clip.remap", { clips: [A], on: false });
    expect(get(A).speed).toBe(1);
    expect(frames(store.project)).toEqual(before);
  });

  it.each(["montage", "hero", "bullet", "flashIn", "flashOut"])(
    "fits a speed curve to a hundredth of a frame: %s",
    (name) => {
      for (const reversed of [false, true]) {
        const { store, ok, get } = open(plain());
        ok("clip.speed", { clips: [A], curve: presetCurve(name) });
        if (reversed) ok("clip.reverse", { clips: [A], reversed: true });
        const graph = evaluateSequence(store.project, SEQ).layers[0]?.clips[0] as never;
        const { duration } = get(A);
        const want = (t: number) => shown(graph, t);
        const expected = Array.from({ length: 200 }, (_, k) =>
          want(Math.round((duration * k) / 200)),
        );
        ok("clip.remap", { clips: [A], on: true });
        const keys = remapOf(get(A))?.keys?.time as Key[];
        expect(keys.length).toBeLessThan(60);
        expected.forEach((s, k) => {
          const v = keyedTime(keys, Math.round((duration * k) / 200));
          expect(Math.abs(v - s)).toBeLessThan(F / 100 + 8);
        });
      }
    },
  );

  it("turns a freeze frame into one key, and a hold into a freeze frame", () => {
    const { ok, get } = open(plain({ speed: 0 }));
    ok("clip.remap", { clips: [A], on: true });
    expect(remapOf(get(A))?.keys?.time).toEqual([{ t: 0, v: 10 * SEC, ease: "hold" }]);
    ok("clip.remap", { clips: [A], on: false });
    expect(get(A)).toMatchObject({ speed: 0, in: 10 * SEC });
  });

  it("refuses what has no source time, and the other timings on a remapped clip", () => {
    const { store, ok, fails, get } = open(plain());
    ok("track.add", { sequence: SEQ, id: id("tt"), kind: "text" });
    ok("text.add", {
      track: id("tt"),
      id: id("cx"),
      start: 0,
      duration: SEC,
      content: "Hello",
    });
    expect(fails("clip.remap", { clips: [id("cx")], on: true })).toContain("Only video");
    ok("clip.remap", { clips: [A], on: true });
    expect(fails("clip.speed", { clips: [A], speed: 2 })).toContain("time remap");
    expect(fails("clip.reverse", { clips: [A], reversed: true })).toContain("time remap");
    expect(
      fails("component.set", { clip: A, component: "remap", field: "time", value: 5 }),
    ).toContain("time remap");
    expect(
      fails("keyframe.add", {
        time: 0,
        entries: [{ clip: id("cb"), component: "remap", field: "time", v: 1 }],
      }),
    ).not.toBe("");
    // Its pitch is still set by the speed command.
    ok("clip.speed", { clips: [A], keepPitch: false });
    expect(get(A).speed).toBe(1);
    const skipped = captionSources(store.project, SEQ, { kind: "sequence" } as never).skipped;
    expect(skipped).toContainEqual({ clip: A, reason: "remapped" });
  });

  it("changes linked clips' keys together, while they are the same", () => {
    const { store, ok, get } = open(plain());
    ok("clip.remap", { clips: [A], on: true });
    const base = store.project.revision;
    ok("keyframe.set", {
      clip: A,
      component: "remap",
      field: "time",
      time: 4 * SEC,
      value: 12.34 * SEC + 0.4,
    });
    expect(store.project.revision).toBe(base + 1);
    expect(remapOf(get(S))?.keys).toEqual(remapOf(get(A))?.keys);
    for (const k of remapOf(get(A))?.keys?.time ?? []) expect(Number.isInteger(k.v)).toBe(true);
  });
});

describe("evaluation", () => {
  const RUNS = 150;
  /** The graph clip on a layer at `t`. */
  const at = (p: Project, t: number, seq = SEQ) =>
    evaluateSequence(p, seq).layers.map((l) =>
      l.clips.find((c) => c.start <= t && t < c.start + c.duration),
    );

  it("footage shows the frame its keys say at every frame, forwards, held and backwards", () => {
    fc.assert(
      fc.property(keysArb(4 * SEC, LENGTH), fc.boolean(), (keys, blend) => {
        const extra = blend ? [{ type: "retime", interpolation: "blend", shutter: 0 }] : [];
        const p = project([
          track("tv", "video", [clip("ca", 1, 4, { components: remap(keys, extra) })]),
        ]);
        const clips = evaluateSequence(p, SEQ).layers[0]?.clips ?? [];
        // One stretch after another, over the clip's whole span, each reading its file forwards.
        expect(clips[0]?.start).toBe(SEC);
        clips.forEach((c, i) => {
          expect(c.out).toBeGreaterThan(c.in);
          const next = clips[i + 1];
          expect(c.start + c.duration).toBe(next ? next.start : 5 * SEC);
        });
        for (let n = 30; n < 150; n++) {
          const t = n * F;
          const c = clips.find((x) => x.start <= t && t < x.start + x.duration);
          if (!c) throw new Error(`nothing at frame ${n}`);
          const v = keyedTime(keys, t - SEC, LENGTH - 1);
          // Blended, a backwards stretch leads by a frame: the pair's later frame is the nearer.
          const lead = blend && c.reverse !== undefined ? F - REVERSE_SLACK : 0;
          expect(Math.abs(shown(c, t) - lead - v)).toBeLessThanOrEqual(1);
          if (!blend) expect(frameOf(shown(c, t))).toBe(frameOf(v));
          if (!c.freeze) {
            expect(sourceTimeOf(c, t)).toBeGreaterThanOrEqual(c.in - 32);
            expect(sourceTimeOf(c, t)).toBeLessThan(c.out + 32);
          }
        }
      }),
      { numRuns: RUNS },
    );
  });

  const nest = [
    track("nv", "video", [
      clip("n1", 0, 1, { in: 20 * SEC }),
      clip("n2", 1, 2, { in: 5 * SEC, speed: 2 }),
      clip("n3", 3.5, 1, { in: 30 * SEC, components: [{ type: "reverse" }] as never }),
      clip("n4", 5, 1, { in: 3 * SEC, speed: 0 }),
      clip("n5", 6, 2, {
        components: remap([key(0, 4), key(1, 6, "auto"), key(2, 1)]),
      }),
    ]),
    track("nw", "video", [compound("nc", DEEP, 0.5, 6)]),
  ];
  const deep = [
    track("dv", "video", [
      clip("d1", 0, 2, { in: 40 * SEC }),
      clip("d2", 2, 4, { in: 50 * SEC, speed: 0.5 }),
    ]),
  ];

  it("a remapped compound equals its nested sequence at the mapped times", () => {
    fc.assert(
      fc.property(keysArb(4 * SEC, 9 * SEC), keysArb(6 * SEC, 6 * SEC), (keys, inner) => {
        const tracks = structuredClone(nest) as typeof nest;
        // The compound inside is remapped too.
        (tracks[1]?.clips[0] as Clip).components = remap(inner);
        const main = { ...compound("cc", NEST, 1, 4), components: remap(keys) };
        const p = project([track("tv", "video", [main])], tracks, deep);
        const outer = evaluateSequence(p, SEQ);
        const nested = evaluateSequence(p, NEST);
        for (let f = 30; f < 150; f += 3) {
          const t = f * F;
          const n = keyedTime(keys, t - SEC);
          const see = (graph: typeof outer, time: number) =>
            graph.layers
              .map((l) => l.clips.find((c) => c.start <= time && time < c.start + c.duration))
              .filter((c) => c !== undefined)
              .map((c) => ({ c, s: shown(c, time) }))
              .sort((a, b) => a.c.clip.localeCompare(b.c.clip));
          const a = see(outer, t);
          const b = see(nested, n);
          expect(a.map((x) => x.c.clip)).toEqual(b.map((x) => x.c.clip));
          a.forEach((x, i) => {
            const y = b[i] as (typeof b)[number];
            expect(Math.abs(x.s - y.s)).toBeLessThanOrEqual(2);
          });
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("texts and keys inside run on the mapped time, and every input reaches the hashes", () => {
    const words = (v: number) =>
      project(
        [
          track("tv", "video", [
            { ...compound("cc", NEST, 0, 4), components: remap([key(0, 0), key(2, v), key(4, 0)]) },
          ]),
        ],
        [
          track("nv", "video", [
            clip("n1", 0, 4, {
              components: [
                {
                  type: "transform",
                  keys: {
                    opacity: [key(0, 0), key(4, 1)].map((k) => ({ ...k, v: Number(k.v) / SEC })),
                  },
                },
              ] as never,
            }),
          ]),
        ],
      );
    const p = words(3);
    const graph = evaluateSequence(p, SEQ);
    const opacity = (t: number) => frameAt(graph, t).layers[0]?.transform.opacity as number;
    expect(opacity(SEC)).toBeCloseTo((1.5 / 4) * 0.25 * 4, 2);
    // The same moment on the way back: the same picture.
    expect(opacity(3 * SEC)).toBeCloseTo(opacity(SEC), 6);
    expect(graphHash(evaluateSequence(words(3.01), SEQ))).not.toBe(graphHash(graph));
    expect(frameAt(evaluateSequence(words(3.2), SEQ), SEC).hash).not.toBe(frameAt(graph, SEC).hash);
    expect(audioGraphHash(evaluateAudio(words(3.01), SEQ))).not.toBe(
      audioGraphHash(evaluateAudio(p, SEQ)),
    );
  });

  it("footage blur's length is in the frame hash", () => {
    const blurred = (v: number) => {
      const extra = [{ type: "retime", interpolation: "nearest", shutter: 180 }];
      const keys = [key(0, 10 - v), key(1, 10), key(2, 10 + v)];
      return frameAt(
        evaluateSequence(
          project([track("tv", "video", [clip("ca", 0, 2, { components: remap(keys, extra) })])]),
          SEQ,
        ),
        SEC,
      ).hash;
    };
    expect(blurred(1)).not.toBe(blurred(2));
  });

  it("trims and splits change no frame, and the halves rejoin to the same bytes", () => {
    fc.assert(
      fc.property(
        keysArb(4 * SEC, LENGTH),
        fc.integer({ min: 1, max: 119 }),
        fc.integer({ min: 0, max: 118 }),
        fc.integer({ min: 1, max: 60 }),
        (keys, cut, from, length) => {
          const { store, ok, get } = open(
            project([track("tv", "video", [clip("ca", 1, 4, { components: remap(keys) })])]),
          );
          const start = serialiseProject({ ...store.project, revision: 0 });
          const seen = (n: number) => {
            const c = at(store.project, n * F)[0];
            return c && frameOf(shown(c, n * F));
          };
          const before = Array.from({ length: 180 }, (_, n) => seen(n));
          ok("clip.split", { clips: [A], t: (30 + cut) * F });
          expect(Array.from({ length: 180 }, (_, n) => seen(n))).toEqual(before);
          ok("clip.join", { clips: [A] });
          expect(serialiseProject({ ...store.project, revision: 0 })).toBe(start);
          const to = Math.min(120, from + length);
          ok("clip.trim", { clips: [A], edge: "start", delta: from * F });
          ok("clip.trim", { clips: [A], edge: "end", delta: (to - 120) * F });
          expect(get(A)).toMatchObject({ start: (30 + from) * F, in: 0 });
          for (let n = 30 + from; n < 30 + to; n++) expect(seen(n)).toBe(before[n]);
          // Pulled out again, what was trimmed is there.
          ok("clip.trim", { clips: [A], edge: "start", delta: -from * F });
          ok("clip.trim", { clips: [A], edge: "end", delta: (120 - to) * F });
          expect(serialiseProject({ ...store.project, revision: 0 })).toBe(start);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("a freeze frame on it is the moment shown there, and a transition beside it holds its edge", () => {
    const keys = [key(0, 10), key(2, 14), key(4, 8)];
    const { store, ok } = open(
      project([
        track("tv", "video", [
          clip("ca", 0, 4, { components: remap(keys) }),
          clip("cb", 4, 2, { components: remap([key(0, 30), key(2, 20)]) }),
        ]),
      ]),
    );
    const before = store.project;
    ok("clip.freeze", { clip: A, t: 3 * SEC, duration: SEC, id: id("cf") });
    const still = store.project.sequences[0]?.tracks[0]?.clips.find((c) => c.id === id("cf"));
    expect(still).toMatchObject({ speed: 0, in: 11 * SEC });
    expect(remapOf(still as Clip)).toBeUndefined();
    expect(cutPoints(evaluateSequence(before, SEQ))).toEqual([0, 4 * SEC, 6 * SEC]);
  });

  it("a new frame rate keeps the map; markers show each time they are passed", () => {
    const { ok, get } = open(
      project([
        track("tv", "video", [
          clip("ca", 0, 4, { components: remap([key(0, 10), key(2, 14), key(4, 10)]) }),
        ]),
      ]),
    );
    ok("clipMarker.add", { clip: A, id: id("k1"), time: SEC });
    expect(get(A).markers?.[0]?.t).toBe(12 * SEC);
    expect(clipMarkerTimes(get(A)).map((m) => m.time)).toEqual([SEC, 3 * SEC]);
    ok("sequence.set", { sequence: SEQ, fps: [25, 1] });
    expect(remapOf(get(A))?.keys?.time?.map((k) => k.t)).toEqual([0, 2 * SEC, 4 * SEC]);
  });
});

describe("sound", () => {
  /** Real source time a voice plays at timeline `t`. */
  const heard = (v: AudioVoice, t: number) => {
    const s = v.in + (v.timing ? sourceOffset(v.timing, t - v.start) : t - v.start);
    return v.reverse === undefined ? s : v.reverse - s;
  };

  it("plays what the keys say wherever it sounds, and is silent held or past 16 times", () => {
    fc.assert(
      fc.property(keysArb(4 * SEC, LENGTH), (keys) => {
        const p = project([track("ta", "audio", [clip("ca", 1, 4, { components: remap(keys) })])]);
        const { voices } = evaluateAudio(p, SEQ);
        for (const v of voices) {
          expect(v.start).toBeGreaterThanOrEqual(SEC);
          expect(v.end).toBeLessThanOrEqual(5 * SEC);
          const edge = Math.min(REVERSE_SLACK, (v.end - v.start) / 4);
          for (let k = 0; k <= 20; k++) {
            const t = Math.round(v.start + edge + ((v.end - v.start - 2 * edge) * k) / 20);
            const want = keyedTime(keys, t - SEC, LENGTH - 1);
            expect(Math.abs(heard(v, t) - want)).toBeLessThanOrEqual(8);
          }
        }
      }),
      { numRuns: 300 },
    );
    const one = (keys: Key[]) =>
      evaluateAudio(
        project([track("ta", "audio", [clip("ca", 0, 4, { components: remap(keys) })])]),
        SEQ,
      ).voices.map((v) => [v.start / SEC, v.end / SEC, v.reverse !== undefined, v.timing?.span]);
    expect(
      one([key(0, 10), key(1, 11, "hold"), key(2, 11), key(3, 10), key(3.5, 40), key(4, 40.5)]),
    ).toEqual([
      [0, 1, false, undefined],
      [2, 3, true, undefined],
      [3.5, 4, false, undefined],
    ]);
  });

  it("a remapped compound's sound follows the map through its nested clips", () => {
    fc.assert(
      fc.property(keysArb(4 * SEC, 6 * SEC), (keys) => {
        const nested = [
          track("na", "audio", [
            clip("n1", 0, 2, {
              in: 20 * SEC,
              components: [
                {
                  type: "audio",
                  gain: 0,
                  keys: {
                    gain: [
                      { t: 0, v: -6, ease: "linear" },
                      { t: 2 * SEC, v: 0, ease: "linear" },
                    ],
                  },
                },
                { type: "audioFade", in: SEC / 2, out: 0 },
              ] as never,
            }),
            clip("n2", 2, 2, { in: 5 * SEC, speed: 2 }),
            clip("n3", 4, 2, { in: 30 * SEC, components: [{ type: "reverse" }] as never }),
          ]),
        ];
        const p = project(
          [track("tv", "video", [{ ...compound("cc", NEST, 1, 4), components: remap(keys) }])],
          nested,
        );
        const inner = evaluateAudio(p, NEST).voices;
        for (const v of evaluateAudio(p, SEQ).voices) {
          const own = inner.find((x) => x.clip === v.clip) as AudioVoice;
          const edge = Math.min(REVERSE_SLACK, (v.end - v.start) / 4);
          for (let k = 0; k <= 10; k++) {
            const t = Math.round(v.start + edge + ((v.end - v.start - 2 * edge) * k) / 10);
            const n = keyedTime(keys, t - SEC);
            expect(Math.abs(heard(v, t) - heard(own, n))).toBeLessThanOrEqual(1000);
            // Its keys and fades are counted in the nested sequence's time.
            expect(clockAt(v.clock as never, t)).toBe(n);
            expect([v.keyStart, v.fadeStart, v.fadeEnd]).toEqual([own.start, own.start, own.end]);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("linked sound stays with its picture, and a clip is measured whole", () => {
    const { store, ok } = open(plain());
    ok("clip.remap", { clips: [A], on: true });
    ok("keyframe.set", {
      clip: A,
      component: "remap",
      field: "time",
      time: 4 * SEC,
      value: 4 * SEC,
    });
    const picture = evaluateSequence(store.project, SEQ).layers[0]?.clips[0];
    const voice = evaluateAudio(store.project, SEQ).voices.find((v) => v.clip === S) as AudioVoice;
    for (const t of [0, SEC, 3 * SEC])
      expect(Math.abs(shown(picture as never, t) - heard(voice, t))).toBeLessThan(8);
    expect(clipSubject(store.project, SEQ, S)).toMatchObject({ from: 0, to: 4 * SEC });
  });
});
