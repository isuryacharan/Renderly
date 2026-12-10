import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./effect-commands";
import "./timeline-commands";
import "./transition-commands";
import type { Command } from "./commands";
import { evaluateAudio } from "./evaluate-audio";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import type { TransitionEasing } from "./components";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline } from "./timeline";
import {
  easeProgress,
  trackTransitions,
  transitionClock,
  transitionOf,
  transitionRoom,
} from "./transitions";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const FRAME = SEC / 30;
const s = (seconds: number) => Math.round(seconds * SEC);
const f = (frames: number) => frames * FRAME;
const SEQ = id("sq");
const V1 = id("tv1");
const V2 = id("tv2");
const AV = id("mav");
const CA = id("ca");
const CB = id("cb");
const CC = id("cc");
const CD = id("cd");
const HASH = "sha256-AAAA";
const WIPE = { pack: "example.soft-wipe", item: "soft-wipe", version: "1.0.0", hash: HASH };
const FADE = { pack: "builtin.transitions", item: "crossfade", version: "1.0.0" };

function project(magnetic = false): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Transitions",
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
        audio: { sampleRate: 48000, channels: 2, codec: "aac" },
      },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: V1,
            kind: "video",
            magnetic,
            clips: [
              // A starts at source 0 (no head handle); B and C have handles on both sides.
              { id: CA, media: AV, start: 0, duration: s(4), in: 0 },
              { id: CB, media: AV, start: s(4), duration: s(4), in: s(10) },
              { id: CC, media: AV, start: s(8), duration: s(2), in: s(20) },
            ],
          },
          {
            id: V2,
            kind: "video",
            clips: [{ id: CD, media: AV, start: s(1), duration: s(1), in: s(30) }],
          },
        ],
      },
    ],
  }) as Project;
}

function setup(magnetic = false) {
  const store = new ProjectStore(project(magnetic));
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const clip = (clipId: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const track = () => store.project.sequences[0]?.tracks[0] as Project["sequences"][0]["tracks"][0];
  const sequence = () => store.project.sequences[0] as Project["sequences"][0];
  return { store, ok, fails, clip, track, sequence };
}

const add = (clips: string[], extra: Record<string, unknown> = {}): Command => ({
  type: "transition.add",
  payload: { clips, ...WIPE, duration: s(1), overlap: true, ...extra },
});

describe("easing and the clock", () => {
  it("is exact at both ends and follows the named curves", () => {
    for (const easing of [
      "linear",
      "easeIn",
      "easeOut",
      "easeInOut",
      [0.1, 0.9, 0.2, 1],
    ] satisfies TransitionEasing[]) {
      expect(easeProgress(easing, 0)).toBe(0);
      expect(easeProgress(easing, 1)).toBe(1);
    }
    expect(easeProgress("linear", 0.25)).toBe(0.25);
    expect(easeProgress("easeIn", 0.5)).toBeLessThan(0.5);
    expect(easeProgress("easeOut", 0.5)).toBeGreaterThan(0.5);
    expect(easeProgress("easeInOut", 0.5)).toBeCloseTo(0.5, 9);
    // Monotone over the span.
    let last = 0;
    for (let i = 1; i <= 100; i++) {
      const v = easeProgress("easeInOut", i / 100);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });

  it("steps by whole frames: progress is frame / frames", () => {
    const window = { start: s(3), end: s(4) };
    const use = { easing: "linear" as const, rate: [30, 1] as const };
    expect(transitionClock(window, use, s(3))).toEqual({ frame: 0, time: 0, progress: 0 });
    // Anywhere inside frame 15 is frame 15.
    expect(transitionClock(window, use, s(3) + f(15) + 1234).progress).toBe(0.5);
    expect(transitionClock(window, use, s(3) + f(15) + 1234).time).toBeCloseTo(0.5, 12);
  });
});

describe("transition windows", () => {
  it("puts an overlap at the end of the outgoing clip and an at-cut one across the cut", () => {
    const { ok, track, sequence } = setup();
    ok(add([CA]));
    ok(add([CB], { overlap: false, duration: f(31) }));
    const windows = trackTransitions(sequence(), track());
    expect(windows.map(({ from, to, start, at, end }) => ({ from, to, start, at, end }))).toEqual([
      { from: CA, to: CB, start: s(3), at: s(4), end: s(4) },
      // 31 frames: 15 before the cut, 16 after.
      { from: CB, to: CC, start: s(8) - f(15), at: s(8), end: s(8) + f(16) },
    ]);
  });

  it("clamps to the clips around the cut and to the transition before", () => {
    const { ok, track, sequence, clip } = setup();
    // C is 2 s long: an overlap out of B may be as long as B (4 s) and C (2 s) allow.
    ok(add([CB], { duration: s(9) }));
    expect(transitionOf(clip(CB) as never)?.duration).toBe(s(2));
    // At the cut out of A: half of 3 s before (A has 4 s), half after (B has 4 s).
    ok(add([CA], { overlap: false, duration: s(3) }));
    expect(transitionRoom(sequence(), track(), CA, false)).toBe(s(8));
    // B's head now holds 1.5 s of A's transition, so an overlap out of B can use 2.5 s of B, but C
    // is only 2 s.
    const [first, second] = trackTransitions(sequence(), track());
    expect(first).toMatchObject({ start: s(2.5), at: s(4), end: s(5.5) });
    expect(second).toMatchObject({ start: s(6), at: s(8), end: s(8) });
  });

  it("waits while there is no clip to go into, and comes back when one meets it", () => {
    const { ok, fails, store, track, sequence } = setup();
    // C is the last clip on its track: nothing to go into.
    expect(fails(add([CC]))?.message).toMatch(/No clip starts where this one ends/);
    ok(add([CA]));
    // Moving B away leaves a gap: the transition stays on A but does not play.
    ok({ type: "clip.move", payload: { clips: [CB], delta: s(1) } });
    expect(trackTransitions(sequence(), track())).toEqual([]);
    store.undo();
    expect(trackTransitions(sequence(), track())).toHaveLength(1);
  });

  it("never moves clips: a magnetic track stays packed", () => {
    const { ok, track, sequence, store } = setup(true);
    const before = JSON.stringify(track().clips.map((c) => [c.start, c.duration, c.in]));
    ok({
      type: "transition.applyToAll",
      payload: { sequence: SEQ, ...FADE, duration: s(1), overlap: true },
    });
    expect(JSON.stringify(track().clips.map((c) => [c.start, c.duration, c.in]))).toBe(before);
    expect(trackTransitions(sequence(), track())).toHaveLength(2);
    expect(store.project.packs).toEqual([]); // the app's own pack is never listed
  });
});

describe("transition commands", () => {
  it("adds a transition, pins its pack and replaces one already there", () => {
    const { ok, clip, store } = setup();
    ok(add([CA], { params: { softness: 0.4 }, easing: "easeInOut" }));
    expect(transitionOf(clip(CA) as never)).toEqual({
      type: "transitionOut",
      ...{ pack: WIPE.pack, item: WIPE.item, version: WIPE.version },
      duration: s(1),
      overlap: true,
      easing: "easeInOut",
      params: { softness: 0.4 },
    });
    expect(store.project.packs).toEqual([{ id: WIPE.pack, version: "1.0.0", hash: HASH }]);
    ok(add([CA], { ...FADE, hash: undefined }));
    expect(transitionOf(clip(CA) as never)?.item).toBe("crossfade");
    // Nothing uses the wipe's pack any more.
    expect(store.project.packs).toEqual([]);
  });

  it("refuses a pack without its hash, a second copy, audio and locked tracks", () => {
    const { ok, fails } = setup();
    expect(fails(add([CA], { hash: undefined }))?.message).toMatch(/content hash/);
    ok(add([CA]));
    expect(fails(add([CB], { hash: "sha256-BBBB" }))?.message).toMatch(/another copy/);
    expect(fails(add([CD]))?.message).toMatch(/No clip starts/);
    ok({ type: "track.set", payload: { tracks: [V1], locked: true } });
    expect(fails(add([CB]))?.message).toMatch(/locked/);
  });

  it("changes length (snapped and clamped), placement, easing and a parameter", () => {
    const { ok, clip, fails } = setup();
    ok(add([CA]));
    ok({ type: "transition.set", payload: { clips: [CA], duration: f(20) + 100 } });
    expect(transitionOf(clip(CA) as never)?.duration).toBe(f(20));
    ok({ type: "transition.set", payload: { clips: [CA], duration: s(30) } });
    expect(transitionOf(clip(CA) as never)?.duration).toBe(s(4));
    ok({ type: "transition.set", payload: { clips: [CA], overlap: false } });
    expect(transitionOf(clip(CA) as never)).toMatchObject({ overlap: false, duration: s(4) });
    ok({ type: "transition.set", payload: { clips: [CA], easing: [0.2, 0, 0.8, 1] } });
    ok({ type: "transition.set", payload: { clips: [CA], param: "angle", value: 90 } });
    expect(transitionOf(clip(CA) as never)).toMatchObject({
      easing: [0.2, 0, 0.8, 1],
      params: { angle: 90 },
    });
    expect(fails({ type: "transition.set", payload: { clips: [CB], duration: f(3) } })?.code).toBe(
      "not-found",
    );
  });

  it("removes transitions and the pack nothing uses", () => {
    const { ok, clip, store } = setup();
    ok(add([CA, CB]));
    ok({ type: "transition.remove", payload: { clips: [CA] } });
    expect(transitionOf(clip(CA) as never)).toBeUndefined();
    expect(store.project.packs).toHaveLength(1);
    ok({ type: "transition.remove", payload: { clips: [CB] } });
    expect(store.project.packs).toEqual([]);
  });

  it("applies to all cuts in one undo step", () => {
    const { ok, clip, store } = setup();
    const before = JSON.stringify(store.project);
    ok({
      type: "transition.applyToAll",
      payload: { sequence: SEQ, ...WIPE, duration: s(1), overlap: false },
    });
    // The two cuts on V1 (A→B, B→C); C and the lone clip on V2 have nothing to go into.
    expect(transitionOf(clip(CA) as never)?.item).toBe("soft-wipe");
    expect(transitionOf(clip(CB) as never)?.item).toBe("soft-wipe");
    expect(transitionOf(clip(CC) as never)).toBeUndefined();
    expect(transitionOf(clip(CD) as never)).toBeUndefined();
    expect(store.undoLabels[0]).toBe("Apply soft-wipe to all cuts");
    store.undo();
    // Revision lives outside undo.
    expect(JSON.stringify({ ...store.project, revision: 0 })).toBe(
      JSON.stringify({ ...JSON.parse(before), revision: 0 }),
    );
  });

  it("stays on the clip's end through split and rejoin, and goes with a deleted clip", () => {
    const { ok, clip, store, track } = setup();
    ok(add([CB]));
    ok({ type: "clip.split", payload: { clips: [CB], t: s(6) } });
    const [left, right] = track().clips.filter((c) => c.start >= s(4) && c.start < s(8));
    expect(left?.id).toBe(CB);
    expect(transitionOf(left as never)).toBeUndefined();
    expect(transitionOf(right as never)?.item).toBe("soft-wipe");
    ok({ type: "clip.join", payload: { clips: [CB] } });
    expect(transitionOf(clip(CB) as never)?.item).toBe("soft-wipe");
    ok({ type: "clip.delete", payload: { clips: [CB] } });
    expect(store.project.packs).toHaveLength(1); // kept until something drops it explicitly
  });
});

describe("evaluating transitions", () => {
  it("gives the layer its window and the pieces it reads past the clips", () => {
    const { ok, store } = setup();
    ok(add([CA], { duration: s(1) })); // overlap: B is read from its head handle
    ok(add([CB], { overlap: false, duration: s(1) })); // across the cut into C
    const graph = evaluateSequence(store.project, SEQ);
    const layer = graph.layers[0];
    const [ab, bc] = layer?.transitions ?? [];
    expect(ab?.pieces).toEqual([
      expect.objectContaining({ clip: CB, in: s(9), out: s(10), start: s(3), duration: s(1) }),
    ]);
    expect(ab?.pieces[0]?.freeze).toBeUndefined();
    expect(ab?.pieces[0]?.origin).toBe(s(4));
    expect(bc?.pieces).toEqual([
      expect.objectContaining({ clip: CC, in: s(19.5), out: s(20), start: s(7.5) }),
      // B past its end: its source continues after s(14).
      expect.objectContaining({ clip: CB, in: s(14), out: s(14.5), start: s(8), origin: s(4) }),
    ]);
    expect(ab?.use).toMatchObject({ pack: WIPE.pack, hash: HASH, overlap: true, rate: [30, 1] });
    // The layer itself is unchanged.
    expect(layer?.clips.map((c) => [c.clip, c.start, c.duration])).toEqual([
      [CA, 0, s(4)],
      [CB, s(4), s(4)],
      [CC, s(8), s(2)],
    ]);
  });

  it("holds the edge frame where a clip has no handle", () => {
    const { ok, store } = setup();
    // A (source from 0) moves to just after C, so the cut C → A goes into a clip with no head.
    ok({ type: "clip.move", payload: { clips: [CA], delta: s(10) } });
    ok(add([CC], { overlap: true, duration: s(1) }));
    const graph = evaluateSequence(store.project, SEQ);
    const [cut] = graph.layers[0]?.transitions ?? [];
    // A starts at source 0: no frames before it, so its first frame is held.
    expect(cut?.pieces[0]).toMatchObject({ clip: CA, in: 0, freeze: true, start: s(9) });
  });

  it("puts the transition in the frame graph, with the other clip and the progress", () => {
    const { ok, store } = setup();
    ok(add([CA], { duration: s(1) }));
    const graph = evaluateSequence(store.project, SEQ);
    const frame = frameAt(graph, s(3.5));
    const layer = frame.layers.find((l) => l.layer === 0);
    expect(layer?.clip).toBe(CA);
    expect(layer?.transition).toMatchObject({
      item: "example.soft-wipe/soft-wipe@1.0.0",
      progress: 0.5,
      from: CA,
      to: CB,
      other: { clip: CB, media: AV, sourceTime: s(9.5) },
    });
    // Outside the window there is none, and the hash tells the frames apart.
    expect(frameAt(graph, s(2.5)).layers[0]?.transition).toBeUndefined();
    expect(frameAt(graph, s(3.4)).hash).not.toBe(frameAt(graph, s(3.5)).hash);
    // The whole-graph hash changes with the transition.
    const without = evaluateSequence(setup().store.project, SEQ);
    expect(graphHash(graph)).not.toBe(graphHash(without));
  });
});

describe("the sound of an overlap transition", () => {
  it("crossfades with equal power, the incoming sound read from before its start", () => {
    const { ok, store } = setup();
    ok(add([CA], { duration: s(1) }));
    const sound = evaluateAudio(store.project, SEQ);
    const a = sound.voices.find((v) => v.clip === CA);
    const b = sound.voices.find((v) => v.clip === CB);
    expect(a).toMatchObject({ end: s(4), fadeOut: s(1), fadeOutCurve: "equalPower" });
    expect(b).toMatchObject({
      start: s(3),
      in: s(9),
      end: s(8),
      fadeIn: s(1),
      fadeInCurve: "equalPower",
    });
  });

  it("leaves the sound alone for a transition at the cut", () => {
    const { ok, store } = setup();
    ok(add([CA], { duration: s(1), overlap: false }));
    const sound = evaluateAudio(store.project, SEQ);
    expect(sound.voices.find((v) => v.clip === CB)).toMatchObject({ start: s(4), fadeIn: 0 });
    expect(sound.voices.find((v) => v.clip === CA)).toMatchObject({ fadeOut: 0 });
  });
});
