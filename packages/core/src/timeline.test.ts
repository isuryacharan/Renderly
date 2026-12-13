import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./sequence-commands";
import "./basic-commands";
import "./keyframe-commands";
import "./audio-commands";
import "./editing-commands";
import "./text-commands";
import "./compound-commands";
import "./link-commands";
import { linkProblems } from "./links";
import "./reverse-command";
import "./remap-command";
import { evaluateSequence } from "./evaluate";
import { isRemapped, remapOf } from "./remap";
import "./transcript-commands";
import { isDucked } from "./duck";
import "./shape-commands";
import type { Command } from "./commands";
import { valueAt, type Key } from "./keyframes";
import { serialiseProject } from "./migrate";
import {
  CURRENT_VERSION,
  nestingProblem,
  projectSchema,
  type Clip,
  type Project,
  type Track,
} from "./schema";
import { shapeProblems, shapeRows, type ShapeComponent } from "./shape";
import { ShapeTree } from "./shape-schema";
import { ProjectStore } from "./store";
import {
  checkTimeline,
  clipEnd,
  clipAt,
  clipsInRange,
  isShape,
  sequenceDuration,
  snapTargets,
  snapTo,
  sourceAt,
  sourceSpan,
} from "./timeline";
import { SPEED_PRESETS, curveLength, presetCurve, type CurvePoint } from "./timemap";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30; // one frame at 30 fps
const s = (seconds: number) => Math.round(seconds * SEC);

const SEQ = id("sq");
const NEST = id("sn");
const V1 = id("tv1"); // magnetic video
const V2 = id("tv2"); // video
const A1 = id("ta1"); // audio
const T1 = id("tt1"); // text
const AV = id("mav"); // 60 s video + audio
const AUD = id("maa"); // 30 s audio only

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

const track = (trackId: string, kind: Track["kind"], clips: Clip[], magnetic = false): Track => ({
  id: trackId,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic,
  clips,
});

/** V1 (magnetic): a [0,2) b [2,5) · V2: c [1,3) d [5,6) · A1: e [0,4) · T1 empty. */
function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Timeline",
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
      {
        id: AUD,
        name: "a.wav",
        link: "handle",
        path: "a.wav",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(30),
        audio: { sampleRate: 48000, channels: 2, codec: "pcm" },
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
          track(V1, "video", [clip("a", 0, 2), clip("b", 2, 3, { in: s(10) })], true),
          track(V2, "video", [clip("c", 1, 2, { in: s(5) }), clip("d", 5, 1)]),
          track(A1, "audio", [clip("e", 0, 4)]),
          track(T1, "text", []),
        ],
        markers: [{ id: id("k1"), t: s(7), name: "", color: "accent" }],
      },
      {
        id: NEST,
        name: "Nested",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [track(id("tn1"), "video", [clip("n", 0, 3)])],
      },
    ],
  }) as Project;
}

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
    return result;
  };
  const fails = (command: Command) => {
    const before = store.project;
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    expect(store.project).toBe(before);
    return result.ok ? undefined : result.error;
  };
  /** Clips of a track as [name, start s, end s, in s], names from the first letters of the id. */
  const layout = (trackId: string) => {
    const t = store.project.sequences.flatMap((q) => q.tracks).find((x) => x.id === trackId);
    return (t?.clips ?? []).map((c) => [
      c.id.replace(/0+$/, "").slice(1) || c.id,
      c.start / SEC,
      (c.start + c.duration) / SEC,
      c.in / SEC,
    ]);
  };
  const trackOf = (trackId: string) =>
    store.project.sequences.flatMap((q) => q.tracks).find((x) => x.id === trackId);
  return { store, ok, fails, layout, trackOf };
}

it("the starting timeline keeps every rule", () => {
  expect(checkTimeline(project())).toEqual([]);
});

describe("track.add / track.remove / track.set", () => {
  it("adds a track at an index, or at the end when the index is past it", () => {
    const { store, ok } = setup();
    ok({ type: "track.add", payload: { sequence: SEQ, id: id("tnew"), kind: "video", index: 1 } });
    ok({ type: "track.add", payload: { sequence: SEQ, id: id("tend"), kind: "audio", index: 99 } });
    expect(store.project.sequences[0]?.tracks.map((t) => t.id)).toEqual([
      V1,
      id("tnew"),
      V2,
      A1,
      T1,
      id("tend"),
    ]);
  });

  it("removes several tracks, but not a locked one", () => {
    const { store, ok, fails } = setup();
    ok({ type: "track.remove", payload: { tracks: [V2, T1] } });
    expect(store.project.sequences[0]?.tracks.map((t) => t.id)).toEqual([V1, A1]);
    ok({ type: "track.set", payload: { tracks: [A1], locked: true } });
    expect(fails({ type: "track.remove", payload: { tracks: [A1] } })?.code).toBe("rejected");
    expect(fails({ type: "track.remove", payload: { tracks: [id("tmxssxng")] } })?.code).toBe(
      "not-found",
    );
  });

  it("sets flags on several tracks; turning magnetic on closes the gaps", () => {
    const { ok, fails, layout, trackOf } = setup();
    ok({ type: "track.set", payload: { tracks: [V2, A1], muted: true, name: "Side" } });
    expect([trackOf(V2)?.muted, trackOf(A1)?.name]).toEqual([true, "Side"]);
    ok({ type: "track.set", payload: { tracks: [V2], magnetic: true } });
    expect(layout(V2)).toEqual([
      ["c", 0, 2, 5],
      ["d", 2, 3, 0],
    ]);
    expect(fails({ type: "track.set", payload: { tracks: [V2] } })?.code).toBe("invalid-payload");
  });
});

describe("track.move", () => {
  const order = (store: ProjectStore) => store.project.sequences[0]?.tracks.map((t) => t.id);
  const A2 = id("ta2");
  const A3 = id("ta3");
  const withAudio = () => {
    const ctx = setup();
    ctx.ok({ type: "track.add", payload: { sequence: SEQ, id: A2, kind: "audio" } });
    ctx.ok({ type: "track.add", payload: { sequence: SEQ, id: A3, kind: "audio", index: 1 } });
    return ctx; // [V1, A3, V2, A1, T1, A2]
  };

  it("moves picture tracks within their group, leaving audio tracks in their places", () => {
    const { store, ok } = withAudio();
    const before = store.project.sequences[0]?.tracks.flatMap((t) => t.clips);
    // Picture group [V1, V2, T1]: V1 to the top.
    ok({ type: "track.move", payload: { sequence: SEQ, tracks: [V1], to: 2 } });
    expect(order(store)).toEqual([V2, A3, T1, A1, V1, A2]);
    // T1 to the bottom.
    ok({ type: "track.move", payload: { sequence: SEQ, tracks: [T1], to: 0 } });
    expect(order(store)).toEqual([T1, A3, V2, A1, V1, A2]);
    // Clips are the same objects, untouched; only the order changed.
    const after = store.project.sequences[0]?.tracks.flatMap((t) => t.clips);
    expect(new Set(after)).toEqual(new Set(before));
  });

  it("moves audio tracks within theirs, several at once in their own order", () => {
    const { store, ok } = withAudio();
    // Audio group [A3, A1, A2]: A2 and A3 (given out of order) after A1, A3 first.
    ok({ type: "track.move", payload: { sequence: SEQ, tracks: [A2, A3], to: 1 } });
    expect(order(store)).toEqual([V1, A1, V2, A3, T1, A2]);
  });

  it("refuses a move across groups, past the end, or of a track elsewhere", () => {
    const { fails } = withAudio();
    expect(
      fails({ type: "track.move", payload: { sequence: SEQ, tracks: [V1, A1], to: 0 } })?.code,
    ).toBe("rejected");
    // Three picture tracks: moving one leaves two, so places 0, 1, 2.
    expect(
      fails({ type: "track.move", payload: { sequence: SEQ, tracks: [V1], to: 3 } })?.code,
    ).toBe("rejected");
    expect(
      fails({ type: "track.move", payload: { sequence: SEQ, tracks: [id("tn1")], to: 0 } })?.code,
    ).toBe("not-found");
    expect(
      fails({ type: "track.move", payload: { sequence: id("sx"), tracks: [V1], to: 0 } })?.code,
    ).toBe("not-found");
  });

  it("moves locked and magnetic tracks; one undo step restores the bytes", () => {
    const { store, ok } = setup();
    ok({ type: "track.set", payload: { tracks: [V1], locked: true } });
    const start = serialiseProject({ ...store.project, revision: 0 });
    ok({ type: "track.move", payload: { sequence: SEQ, tracks: [V1], to: 1 } });
    expect(order(store)).toEqual([V2, V1, A1, T1]);
    expect(store.project.sequences[0]?.tracks[1]).toMatchObject({ magnetic: true, locked: true });
    store.undo();
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(start);
  });

  it("a move to the same place changes nothing", () => {
    const { store, ok } = setup();
    const start = serialiseProject({ ...store.project, revision: 0 });
    ok({ type: "track.move", payload: { sequence: SEQ, tracks: [V2], to: 1 } });
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(start);
  });
});

describe("clip.add", () => {
  it("overwrites: a new clip inside another cuts it in two", () => {
    const { ok, layout } = setup();
    ok({
      type: "clip.add",
      payload: { track: V2, clips: [{ id: id("cx"), media: AV, start: s(1.5), duration: s(1) }] },
    });
    const rows = layout(V2);
    expect(rows.map((r) => r.slice(1))).toEqual([
      [1, 1.5, 5],
      [1.5, 2.5, 0],
      [2.5, 3, 6.5],
      [5, 6, 0],
    ]);
    expect(rows[1]?.[0]).toBe("x");
  });

  it("inserts: clips from the insert point move later", () => {
    const { ok, layout } = setup();
    ok({
      type: "clip.add",
      payload: {
        track: V2,
        mode: "insert",
        clips: [{ id: id("cx"), media: AV, start: s(2), duration: s(1) }],
      },
    });
    expect(layout(V2).map((r) => r.slice(1))).toEqual([
      [1, 2, 5],
      [2, 3, 0],
      [3, 4, 6],
      [6, 7, 0],
    ]);
  });

  it("goes in at the nearest clip boundary on a magnetic track", () => {
    const { ok, layout } = setup();
    // 3.0 s is before the middle of b (3.5 s), so it lands between a and b.
    ok({
      type: "clip.add",
      payload: { track: V1, clips: [{ id: id("cx"), media: AV, start: s(3), duration: s(1) }] },
    });
    expect(layout(V1).map((r) => r[0])).toEqual(["a", "x", "b"]);
    expect(layout(V1).map((r) => r.slice(1, 3))).toEqual([
      [0, 2],
      [2, 3],
      [3, 6],
    ]);
  });

  it("adds several clips at once and snaps them to the frame grid", () => {
    const { store, ok, layout } = setup();
    ok({
      type: "clip.add",
      payload: {
        track: A1,
        clips: [
          { id: id("cx"), media: AUD, start: s(10) + F / 3, duration: s(1) - F / 3 },
          { id: id("cy"), media: AV, start: s(12), duration: s(2) },
        ],
      },
    });
    expect(layout(A1).map((r) => r.slice(0, 3))).toEqual([
      ["e", 0, 4],
      ["x", 10, 11],
      ["y", 12, 14],
    ]);
    expect(sequenceDuration(store.project.sequences[0] as never)).toBe(s(14));
  });

  it("refuses clips that do not fit", () => {
    const { ok, fails } = setup();
    const add = (track: string, c: Record<string, unknown>) =>
      fails({ type: "clip.add", payload: { track, clips: [{ id: id("cx"), start: 0, ...c }] } });
    expect(add(V2, { media: AV, duration: s(61) })).toMatchObject({ code: "rejected" });
    expect(add(V2, { media: AV, in: s(59), duration: s(2) })).toMatchObject({ code: "rejected" });
    expect(add(V2, { media: AUD, duration: s(1) })).toMatchObject({ code: "rejected" });
    expect(add(T1, { media: AV, duration: s(1) })).toMatchObject({ code: "rejected" });
    expect(add(V2, { media: AV, duration: F / 3 })).toMatchObject({ code: "rejected" });
    expect(add(V2, { media: id("mnnne"), duration: s(1) })).toMatchObject({ code: "not-found" });
    expect(add(V2, { sequence: SEQ, duration: s(1) })).toMatchObject({ code: "rejected" });
    expect(
      fails({
        type: "clip.add",
        payload: {
          track: V2,
          clips: [
            { id: id("cx"), media: AV, start: 0, duration: s(2) },
            { id: id("cy"), media: AV, start: s(1), duration: s(2) },
          ],
        },
      }),
    ).toMatchObject({ code: "rejected" });
    // A compound clip may nest another sequence, but not one that contains this one.
    ok({
      type: "clip.add",
      payload: {
        track: V2,
        clips: [{ id: id("cz"), sequence: NEST, start: s(8), duration: s(3) }],
      },
    });
    const nestTrack = id("tn1");
    expect(
      fails({
        type: "clip.add",
        payload: {
          track: nestTrack,
          clips: [{ id: id("cw"), sequence: SEQ, start: s(5), duration: s(1) }],
        },
      }),
    ).toMatchObject({ code: "rejected", path: "clips[0].sequence" });
  });
});

describe("clip.move", () => {
  it("moves within a track, overwriting what it lands on", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.move", payload: { clips: [id("cd")], delta: s(-3.5) } });
    // d lands inside c: c keeps [1, 1.5), and its tail [2.5, 3) becomes a new clip.
    const rows = layout(V2);
    expect(rows.map((r) => r.slice(1))).toEqual([
      [1, 1.5, 5],
      [1.5, 2.5, 0],
      [2.5, 3, 6.5],
    ]);
    expect(rows.map((r) => r[0]).slice(0, 2)).toEqual(["c", "d"]);
    expect(rows[2]?.[0]).not.toBe("c");
  });

  it("inserts, pushing later clips along", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.move", payload: { clips: [id("cd")], delta: s(-4), mode: "insert" } });
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([
      ["d", 1, 2],
      ["c", 2, 4],
    ]);
  });

  it("moves several clips across tracks, keeping their spacing, and stops at 0", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.move", payload: { clips: [id("cc"), id("cd")], delta: s(-10), tracks: -1 } });
    // Clamped to -1 s (c started at 1 s); V1 is magnetic, so they go in at its start, packed.
    expect(layout(V1).map((r) => r.slice(0, 3))).toEqual([
      ["c", 0, 2],
      ["d", 2, 3],
      ["a", 3, 5],
      ["b", 5, 8],
    ]);
    expect(layout(V2)).toEqual([]);
  });

  it("reorders on a magnetic track", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.move", payload: { clips: [id("ca")], delta: s(4) } });
    expect(layout(V1).map((r) => r.slice(0, 3))).toEqual([
      ["b", 0, 3],
      ["a", 3, 5],
    ]);
  });

  it("refuses locked tracks, other kinds and missing tracks", () => {
    const { ok, fails } = setup();
    expect(
      fails({ type: "clip.move", payload: { clips: [id("ce")], delta: 0, tracks: -1 } }),
    ).toMatchObject({ code: "rejected" });
    expect(
      fails({ type: "clip.move", payload: { clips: [id("ca")], delta: 0, tracks: -1 } }),
    ).toMatchObject({ code: "rejected" });
    ok({ type: "track.set", payload: { tracks: [V2], locked: true } });
    expect(fails({ type: "clip.move", payload: { clips: [id("cd")], delta: s(1) } })).toMatchObject(
      { code: "rejected", path: "tracks" },
    );
    expect(
      fails({ type: "clip.move", payload: { clips: [id("ca")], delta: 0, tracks: 1 } }),
    ).toMatchObject({ code: "rejected" });
  });
});

describe("clip.trim", () => {
  it("trims either edge; the in-point follows the start edge", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.trim", payload: { clips: [id("cc")], edge: "start", delta: s(0.5) } });
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "end", delta: s(2) } });
    expect(layout(V2)).toEqual([
      ["c", 1.5, 3, 5.5],
      ["d", 5, 8, 0],
    ]);
  });

  it("stops at neighbours, the source and one frame", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.trim", payload: { clips: [id("cc")], edge: "end", delta: s(10) } });
    expect(layout(V2)[0]).toEqual(["c", 1, 5, 5]); // stops at d
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "start", delta: s(-10) } });
    expect(layout(V2)[1]).toEqual(["d", 5, 6, 0]); // d's source starts at 0: nothing to reveal
    ok({ type: "clip.trim", payload: { clips: [id("cc")], edge: "start", delta: s(-10) } });
    expect(layout(V2)[0]).toEqual(["c", 0, 5, 4]); // stops at 0
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "end", delta: s(100) } });
    expect(layout(V2)[1]).toEqual(["d", 5, 65, 0]); // stops at the 60 s source end
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "end", delta: s(-100) } });
    expect(layout(V2)[1]?.slice(1, 3)).toEqual([5, 5 + 1 / 30]); // one frame left
  });

  it("ripples on a magnetic track and trims several clips at once", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.trim", payload: { clips: [id("ca"), id("cb")], edge: "start", delta: s(1) } });
    expect(layout(V1)).toEqual([
      ["a", 0, 1, 1],
      ["b", 1, 3, 11],
    ]);
    ok({ type: "clip.trim", payload: { clips: [id("ca")], edge: "end", delta: s(0.5) } });
    expect(layout(V1)).toEqual([
      ["a", 0, 1.5, 1],
      ["b", 1.5, 3.5, 11],
    ]);
  });
});

describe("clip.split", () => {
  it("splits several clips at one time, with deterministic ids and shifted keyframes", () => {
    const { store, ok, layout } = setup();
    ok({
      type: "clip.add",
      payload: {
        track: V2,
        clips: [
          {
            id: id("ck"),
            media: AV,
            start: s(10),
            duration: s(4),
            components: [
              {
                type: "transform",
                position: [0, 0],
                scale: [1, 1],
                rotation: 0,
                opacity: 1,
                keys: {
                  opacity: [
                    { t: 0, v: 0, ease: "auto" },
                    { t: s(3), v: 1, ease: "auto" },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    ok({
      type: "clip.split",
      payload: { clips: [id("ca"), id("cb"), id("ce"), id("ck")], t: s(1) },
    });
    expect(layout(V1).map((r) => r.slice(1))).toEqual([
      [0, 1, 0],
      [1, 2, 1],
      [2, 5, 10],
    ]);
    ok({ type: "clip.split", payload: { clips: [id("ck")], t: s(12) } });
    const right = store.project.sequences[0]?.tracks[1]?.clips.at(-1);
    expect(right?.start).toBe(s(12));
    expect(right?.in).toBe(s(2));
    // The right half gets a key at its new start, and its fade is the same as before the split.
    const keys = (right?.components[0] as { keys: { opacity: Key[] } }).keys.opacity;
    expect(keys[0]?.t).toBe(0);
    expect(keys.at(-1)).toMatchObject({ t: s(1), v: 1 });
    const original: Key[] = [
      { t: 0, v: 0, ease: "auto" },
      { t: s(3), v: 1, ease: "auto" },
    ];
    for (const at of [0, 0.25, 0.5, 0.75, 1, 1.5])
      expect(valueAt(keys, s(at))).toBeCloseTo(valueAt(original, s(at + 2)) as number, 9);

    // The same split on a fresh store gives the same ids.
    const again = setup();
    again.ok({ type: "clip.split", payload: { clips: [id("ca")], t: s(1) } });
    expect(again.store.project.sequences[0]?.tracks[0]?.clips[1]?.id).toBe(
      store.project.sequences[0]?.tracks[0]?.clips[1]?.id,
    );
  });

  it("refuses a time on a clip's edge or outside every clip", () => {
    const { fails } = setup();
    expect(fails({ type: "clip.split", payload: { clips: [id("ca")], t: s(2) } })?.code).toBe(
      "rejected",
    );
    expect(
      fails({ type: "clip.split", payload: { clips: [id("ca"), id("cd")], t: s(9) } })?.code,
    ).toBe("rejected");
  });
});

describe("clip.delete / clip.rippleDelete / track.closeGap", () => {
  it("delete leaves a gap, except on a magnetic track", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.delete", payload: { clips: [id("cc"), id("ca")] } });
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([["d", 5, 6]]);
    expect(layout(V1).map((r) => r.slice(0, 3))).toEqual([["b", 0, 3]]);
  });

  it("ripple delete closes the space each clip took", () => {
    const { ok, layout } = setup();
    ok({
      type: "clip.add",
      payload: { track: V2, clips: [{ id: id("cx"), media: AV, start: s(8), duration: s(1) }] },
    });
    ok({ type: "clip.rippleDelete", payload: { clips: [id("cc"), id("cd")] } });
    // c (2 s) and d (1 s) are gone; x moves 3 s earlier; the gap before c stays.
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([["x", 5, 6]]);
  });

  it("closes the gap at a time on several tracks, including a leading gap", () => {
    const { ok, fails, layout } = setup();
    ok({ type: "track.closeGap", payload: { tracks: [V2], t: s(4) } });
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([
      ["c", 1, 3],
      ["d", 3, 4],
    ]);
    ok({ type: "track.closeGap", payload: { tracks: [V2, A1], t: s(0.5) } });
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([
      ["c", 0, 2],
      ["d", 2, 3],
    ]);
    expect(fails({ type: "track.closeGap", payload: { tracks: [V2], t: s(1) } })?.code).toBe(
      "rejected",
    );
    expect(fails({ type: "track.closeGap", payload: { tracks: [V2], t: s(20) } })?.code).toBe(
      "rejected",
    );
  });
});

describe("queries", () => {
  it("finds clips in a range and at a time, snap targets and the duration", () => {
    const sequence = project().sequences[0];
    if (!sequence) throw new Error("no sequence");
    const names = (refs: { clip: Clip }[]) => refs.map((r) => r.clip.id[1]);
    expect(names(clipsInRange(sequence, s(2), s(5)))).toEqual(["b", "c", "e"]);
    expect(names(clipsInRange(sequence, s(2), s(5), [V2]))).toEqual(["c"]);
    expect(names(clipsInRange(sequence, s(3), s(5), [V2]))).toEqual([]); // ends are open
    const v2 = sequence.tracks[1];
    if (!v2) throw new Error("no track");
    expect(clipAt(v2, s(1))?.id).toBe(id("cc"));
    expect(clipAt(v2, s(3))).toBeUndefined();
    expect(snapTargets(sequence, { exclude: [id("cd")], extra: [s(9)] })).toEqual(
      [0, 1, 2, 3, 4, 5, 7, 9].map(s),
    );
    expect(snapTo([0, s(1), s(2)], s(1.1), s(0.2))).toBe(s(1));
    expect(snapTo([0, s(1), s(2)], s(1.5), s(0.2))).toBe(s(1.5));
    expect(sequenceDuration(sequence)).toBe(s(6));
  });
});

describe("clip.freeze", () => {
  it("cuts the clip and inserts a still of the frame there, pushing the rest of the track", () => {
    const { store, ok, layout } = setup();
    ok({
      type: "clip.freeze",
      payload: { clip: id("cc"), t: s(2), duration: s(1.5), id: id("cz") },
    });
    // c [1,3) from 5 s in: [1,2) from 5, the still [2,3.5) of source 6 s, the rest [3.5,4.5) from 6.
    const v2 = layout(V2);
    expect(v2[0]).toEqual(["c", 1, 2, 5]);
    expect(v2[1]).toEqual(["z", 2, 3.5, 6]);
    expect(v2[2]?.slice(1)).toEqual([3.5, 4.5, 6]);
    expect(v2[3]).toEqual(["d", 6.5, 7.5, 0]);
    const still = store.project.sequences[0]?.tracks[1]?.clips[1];
    expect(still?.speed).toBe(0);
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 5, 10],
    ]); // other tracks stay
  });

  it("freezes at a clip's first frame without a cut, and ripples a magnetic track", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.freeze", payload: { clip: id("cb"), t: s(2), duration: s(1), id: id("cz") } });
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["z", 2, 3, 10],
      ["b", 3, 6, 10],
    ]);
  });

  it("holds animated fields at their value there, without keys", () => {
    const { store, ok } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [id("cc")], component: "transform", fields: ["opacity"], time: s(1) },
    });
    ok({
      type: "component.setMany",
      payload: {
        clips: [id("cc")],
        component: "transform",
        field: "opacity",
        value: 0,
        time: s(3) - F,
      },
    });
    ok({ type: "clip.freeze", payload: { clip: id("cc"), t: s(2), duration: s(1), id: id("cz") } });
    const still = store.project.sequences[0]?.tracks[1]?.clips[1];
    const transform = still?.components[0] as { opacity: number; keys?: unknown };
    expect(transform.keys).toBeUndefined();
    expect(transform.opacity).toBeGreaterThan(0.4);
    expect(transform.opacity).toBeLessThan(0.6);
  });

  it("a still can be trimmed longer than its media, and refuses audio and wrong times", () => {
    const { ok, fails, layout } = setup();
    ok({ type: "clip.freeze", payload: { clip: id("cd"), t: s(5), duration: s(1), id: id("cz") } });
    ok({ type: "clip.delete", payload: { clips: [id("cd")] } });
    // Past the media's 60 s: a still reads no more of it.
    ok({ type: "clip.trim", payload: { clips: [id("cz")], edge: "end", delta: s(100) } });
    expect(layout(V2).find((c) => c[0] === "z")).toEqual(["z", 5, 106, 0]);
    ok({ type: "clip.trim", payload: { clips: [id("cz")], edge: "start", delta: s(-10) } });
    expect(layout(V2).find((c) => c[0] === "z")).toEqual(["z", 3, 106, 0]);
    const audio = { clip: id("ce"), t: s(1), duration: s(1), id: id("cy") };
    expect(fails({ type: "clip.freeze", payload: audio })?.code).toBe("rejected");
    const outside = { clip: id("ca"), t: s(9), duration: s(1), id: id("cy") };
    expect(fails({ type: "clip.freeze", payload: outside })?.code).toBe("rejected");
  });
});

describe("clip.speed", () => {
  const curveOf = (c: Clip | undefined) =>
    c?.components.find((x) => (x as { type: string }).type === "speed") as
      { curve?: CurvePoint[]; keepPitch: boolean } | undefined;
  const find = (store: ProjectStore, name: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === id(`c${name}`));

  it("keeps the source span and changes the length; a magnetic track ripples", () => {
    const { store, ok, layout } = setup();
    // a [0,2) at 2× is [0,1): b moves up to 1 s.
    ok({ type: "clip.speed", payload: { clips: [id("ca")], speed: 2 } });
    expect(layout(V1)).toEqual([
      ["a", 0, 1, 0],
      ["b", 1, 4, 10],
    ]);
    expect(find(store, "a")?.speed).toBe(2);
    // b [1,4) at 0.25× is 12 s long and still reads 10..13 s.
    ok({ type: "clip.speed", payload: { clips: [id("cb")], speed: 0.25 } });
    expect(layout(V1)).toEqual([
      ["a", 0, 1, 0],
      ["b", 1, 13, 10],
    ]);
    expect(sourceSpan(find(store, "b") as Clip)).toBe(s(3));
    // Undo puts it back as it was.
    store.undo();
    store.undo();
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 5, 10],
    ]);
  });

  it("on other tracks a clip that grows pushes the clips after it; one that shrinks leaves a gap", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.speed", payload: { clips: [id("cc")], speed: 0.5 } });
    expect(layout(V2)).toEqual([
      ["c", 1, 5, 5],
      ["d", 7, 8, 0],
    ]);
    ok({ type: "clip.speed", payload: { clips: [id("cc")], speed: 4 } });
    expect(layout(V2)).toEqual([
      ["c", 1, 1.5, 5],
      ["d", 7, 8, 0],
    ]);
  });

  it("a curve sets the length from the curve and the average speed; null keeps it as a constant", () => {
    const { store, ok } = setup();
    const hero = presetCurve("hero") ?? [];
    ok({ type: "clip.speed", payload: { clips: [id("cc")], curve: hero } });
    const c = find(store, "c") as Clip;
    expect(curveOf(c)?.curve).toEqual(hero);
    expect(Math.abs(c.duration - s(2) * curveLength(hero))).toBeLessThanOrEqual(F / 2);
    expect(c.duration % F).toBe(0);
    expect(sourceSpan(c)).toBe(s(2));
    ok({ type: "clip.speed", payload: { clips: [id("cc")], curve: null } });
    const flat = find(store, "c") as Clip;
    expect(curveOf(flat)?.curve).toBeUndefined();
    expect(flat.duration).toBe(c.duration);
  });

  it("keys stay on the frames they were set on", () => {
    const { store, ok } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [id("cc")], component: "transform", fields: ["opacity"], time: s(1.5) },
    });
    ok({ type: "clip.speed", payload: { clips: [id("cc")], speed: 0.5 } });
    // 0.5 s into the clip at 1× is source 5.5 s; at 0.5× that is 1 s into the clip.
    const keys = (find(store, "c")?.components[0] as { keys: Record<string, Key[]> }).keys;
    expect(keys["opacity"]?.[0]?.t).toBe(s(1));
  });

  it("splits and trims of a curved clip keep the motion", () => {
    const { store, ok } = setup();
    ok({ type: "clip.speed", payload: { clips: [id("cd")], curve: presetCurve("montage") ?? [] } });
    const whole = find(store, "d") as Clip;
    const at = (t: number) => {
      const clips = store.project.sequences[0]?.tracks[1]?.clips ?? [];
      const c = clips.find((x) => x.start <= t && t < x.start + x.duration) as Clip;
      return c.in + sourceAt(c, t - c.start);
    };
    const times = [0.1, 0.3, 0.45, 0.6, 0.9].map(
      (f) => whole.start + Math.round((whole.duration * f) / F) * F,
    );
    const before = times.map(at);
    const cut = whole.start + Math.round(whole.duration / 2 / F) * F;
    ok({ type: "clip.split", payload: { clips: [id("cd")], t: cut } });
    times.map(at).forEach((v, i) => expect(Math.abs(v - (before[i] ?? 0))).toBeLessThanOrEqual(1));
    // Trimming the right half's start later and back keeps the source under each frame within a flick.
    const right = store.project.sequences[0]?.tracks[1]?.clips.at(-1) as Clip;
    ok({ type: "clip.trim", payload: { clips: [right.id], edge: "start", delta: 3 * F } });
    ok({ type: "clip.trim", payload: { clips: [right.id], edge: "start", delta: -3 * F } });
    times.map(at).forEach((v, i) => expect(Math.abs(v - (before[i] ?? 0))).toBeLessThanOrEqual(2));
    // An end trim past the curve holds its last speed.
    const last = store.project.sequences[0]?.tracks[1]?.clips.at(-1) as Clip;
    ok({ type: "clip.trim", payload: { clips: [last.id], edge: "end", delta: s(1) } });
    const grown = store.project.sequences[0]?.tracks[1]?.clips.at(-1) as Clip;
    expect(curveOf(grown)?.curve?.at(-1)?.v).toBeCloseTo(1, 9);
  });

  it("keep pitch is a flag of the speed component; freeze frames refuse a speed", () => {
    const { store, ok, fails } = setup();
    ok({ type: "clip.speed", payload: { clips: [id("ce")], keepPitch: false } });
    expect(curveOf(find(store, "e"))?.keepPitch).toBe(false);
    ok({ type: "clip.freeze", payload: { clip: id("cd"), t: s(5), duration: s(1), id: id("cz") } });
    expect(fails({ type: "clip.speed", payload: { clips: [id("cz")], speed: 2 } })?.code).toBe(
      "rejected",
    );
    expect(fails({ type: "clip.speed", payload: { clips: [id("ca")], speed: 50 } })?.code).toBe(
      "invalid-payload",
    );
  });
});

describe("sequence.set", () => {
  it("changes the canvas size and background, leaving clips centred and fitted", () => {
    const { store, ok, fails } = setup();
    const before = JSON.stringify(store.project.sequences[0]?.tracks);
    ok({ type: "sequence.set", payload: { sequence: SEQ, width: 1080, height: 1920 } });
    ok({ type: "sequence.set", payload: { sequence: SEQ, background: { kind: "blur" } } });
    const sequence = store.project.sequences[0];
    expect([sequence?.width, sequence?.height]).toEqual([1080, 1920]);
    expect(sequence?.background).toEqual({ kind: "blur", color: "#000000", blur: 0.5 });
    expect(JSON.stringify(sequence?.tracks)).toBe(before);
    const odd = { sequence: SEQ, width: 1081 };
    expect(fails({ type: "sequence.set", payload: odd })?.code).toBe("invalid-payload");
    const colour = { sequence: SEQ, background: { color: "blue" } };
    expect(fails({ type: "sequence.set", payload: colour })?.code).toBe("invalid-payload");
  });

  it("sets a picture background (version 18) in one step, and refuses one without a picture", () => {
    const { store, ok, fails } = setup();
    const before = store.undoLabels.length;
    expect(
      fails({ type: "sequence.set", payload: { sequence: SEQ, background: { kind: "image" } } })
        ?.code,
    ).toBe("rejected");
    const image = { file: "images/sky00000000000000.png", name: "Sky.png" };
    ok({
      type: "sequence.set",
      payload: { sequence: SEQ, background: { kind: "image", image } },
    });
    expect(store.project.sequences[0]?.background).toEqual({
      kind: "image",
      color: "#000000",
      blur: 0.5,
      image,
    });
    expect(store.undoLabels.length).toBe(before + 1);
    // Back to a colour: the picture stays named, so choosing "Picture" again brings it back.
    ok({ type: "sequence.set", payload: { sequence: SEQ, background: { kind: "color" } } });
    expect(store.project.sequences[0]?.background.image).toEqual(image);
    const outside = { kind: "image", image: { file: "media/x.png", name: "x" } };
    expect(
      fails({ type: "sequence.set", payload: { sequence: SEQ, background: outside } })?.code,
    ).toBe("invalid-payload");
  });

  it("moves every clip edge and marker onto the new frame grid", () => {
    const { store, ok } = setup();
    // Put one clip edge off the 25 fps grid: 30 fps frame 31 is 1.0333 s.
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "end", delta: F } });
    ok({ type: "sequence.set", payload: { sequence: SEQ, fps: [25, 1] } });
    const frame = SEC / 25;
    const sequence = store.project.sequences[0];
    for (const clip of sequence?.tracks.flatMap((t) => t.clips) ?? []) {
      expect(clip.start % frame).toBe(0);
      expect(clip.duration % frame).toBe(0);
    }
    expect(sequence?.markers[0]?.t).toBe(s(7));
    const d = sequence?.tracks[1]?.clips[1];
    expect([d?.start, (d?.start ?? 0) + (d?.duration ?? 0)]).toEqual([s(5), s(6.04)]);
  });
});

// --- fuzz: random edits never break a timeline rule, and undo restores everything ---

type Pick = { a: number; b: number; c: number };
const pickArb = fc.record({ a: fc.nat(), b: fc.nat(), c: fc.nat() });
const editArb = fc.tuple(
  fc.constantFrom(
    "add",
    "insert",
    "move",
    "moveInsert",
    "moveTrack",
    "trimStart",
    "trimEnd",
    "split",
    "delete",
    "ripple",
    "closeGap",
    "magnetic",
    "lock",
    // Track order (2026-12-11): any track, to any place in its group.
    "reorder",
    "freeze",
    "speed",
    "curve",
    "fps",
    "link",
    "unlinked",
    "label",
    "paste",
    "pasteInsert",
    "attributes",
    "deleteLeft",
    "deleteRight",
    // Twice: a join needs a cut to rejoin, and half the time it first has to make one.
    "join",
    "join",
    "mark",
    // Text clips (S4.3) on the text track, then edited like any clip and by their own commands.
    "text",
    "textContent",
    "textStyle",
    // Compound clips (S7.2): made, expanded, and nested again (cycles and depth are refused).
    "compound",
    "expand",
    "expand",
    "nest",
    // Property links (S7.6): set, with and without a delay, and removed; staggered clips.
    "expr",
    "expr",
    "unexpr",
    "stagger",
    // Played backwards and forwards again (S9.5).
    "reverse",
    // Time remaps (S9.6): added, their keys edited, removed.
    "remap",
    "remap",
    "remapKey",
    "remapKey",
    // Words deleted from the transcript and brought back (S11.5).
    "words",
    "wordsBack",
    "wordsBack",
    "duck",
    "unduck",
    // Shapes (S10.3): added on video tracks, their trees changed.
    "shape",
    "shapeTree",
    "shapeTree",
    "shapeTree",
    "undo",
  ),
  pickArb,
  fc.integer({ min: -s(8), max: s(8) }),
  fc.boolean(),
);

function toCommand(
  project: Project,
  [kind, pick, amount, flag]: [string, Pick, number, boolean],
  serial: number,
): Command | "undo" {
  const sequence = project.sequences[0];
  if (!sequence) throw new Error("no sequence");
  const tracks = sequence.tracks.filter((t) => t.kind === "video" || t.kind === "audio");
  const track = tracks[pick.a % tracks.length] as Track;
  const clips = sequence.tracks.flatMap((t) => t.clips);
  const makeCompound = (): Command => ({
    type: "compound.make",
    payload: {
      clips: some(),
      sequence: id(`w${serial.toString(32).replace(/[ilou]/g, "x")}`),
      clip: id(`y${serial.toString(32).replace(/[ilou]/g, "x")}`),
      linked: flag,
    },
  });
  const some = () => {
    if (clips.length === 0) return [id("cnnne")];
    const first = clips[pick.b % clips.length] as Clip;
    const second = clips[pick.c % clips.length] as Clip;
    return flag && first.id !== second.id ? [first.id, second.id] : [first.id];
  };
  const t = Math.abs(amount) + (pick.c % 7) * F;
  const duck = (): Command => ({
    type: "audio.duck",
    payload: {
      clips: some(),
      speech: [
        { from: t, to: t + F + Math.abs(amount) },
        { from: t + s(4), to: t + s(5) },
      ],
      amount: 1 + (pick.a % 30),
      fadeDown: (pick.b % 10) * F,
      fadeUp: (pick.c % 20) * F,
      hold: s(1),
    },
  });
  const setExpression = (): Command | "undo" => {
    const reader = clips[pick.a % Math.max(1, clips.length)];
    const source = clips[pick.b % Math.max(1, clips.length)];
    if (!reader || !source) return "undo";
    const paths = ["opacity", "rotation", "position.x"];
    return {
      type: "expr.set",
      payload: {
        clip: reader.id,
        component: "transform",
        path: paths[pick.c % 3] as string,
        source: flag ? "src * 0.5 + wiggle(2, 0.1)" : "src + time",
        links: {
          src: {
            clip: source.id,
            component: "transform",
            path: paths[(pick.c >> 2) % 3] as string,
            delay: flag ? 0 : Math.abs(amount) % s(2),
          },
        },
      },
    };
  };
  switch (kind) {
    case "add":
    case "insert":
      return {
        type: "clip.add",
        payload: {
          track: track.id,
          mode: kind === "add" ? "overwrite" : "insert",
          clips: [
            {
              id: id(`f${serial.toString(32).replace(/[ilou]/g, "x")}`),
              media: AV,
              start: t,
              duration: 1 + ((pick.b * F) % s(5)),
              in: (pick.c % 20) * F,
            },
          ],
        },
      };
    case "move":
    case "moveInsert":
      return {
        type: "clip.move",
        payload: { clips: some(), delta: amount, mode: kind === "move" ? "overwrite" : "insert" },
      };
    case "moveTrack":
      return {
        type: "clip.move",
        payload: { clips: some(), delta: amount, tracks: flag ? 1 : -1 },
      };
    case "trimStart":
    case "trimEnd":
      return {
        type: "clip.trim",
        payload: { clips: some(), edge: kind === "trimStart" ? "start" : "end", delta: amount },
      };
    case "words": {
      const spoken = clips[pick.a % Math.max(1, clips.length)];
      if (!spoken) return "undo";
      const from = spoken.start + (pick.b % spoken.duration);
      return {
        type: "words.remove",
        payload: {
          sequence: sequence.id,
          clips: [spoken.id],
          ranges: [
            { from, to: from + F + (pick.c % s(3)) },
            ...(flag ? [{ from: from + s(4), to: from + s(4) + Math.abs(amount) + 1 }] : []),
          ],
          keep: flag ? clips.filter((_, i) => i % 3 === 0).map((c) => c.id) : [],
        },
      };
    }
    case "wordsBack": {
      const cut = clips.filter((c) => c.media !== undefined && c.speed > 0);
      const beside = cut[pick.a % Math.max(1, cut.length)];
      if (!beside) return "undo";
      const end = beside.in + sourceSpan(beside);
      const a = flag ? end + (pick.b % 3) * F : Math.max(0, beside.in - (1 + (pick.b % 90)) * F);
      const b = flag ? a + (1 + (pick.c % 90)) * F : beside.in - (pick.c % 3) * F;
      return {
        type: "words.restore",
        payload: {
          sequence: sequence.id,
          restore: [{ clip: beside.id, side: flag ? "after" : "before", from: a, to: b }],
        },
      };
    }
    case "split":
      return { type: "clip.split", payload: { clips: some(), t } };
    case "delete":
      return { type: "clip.delete", payload: { clips: some() } };
    case "ripple":
      return { type: "clip.rippleDelete", payload: { clips: some() } };
    case "closeGap":
      return { type: "track.closeGap", payload: { tracks: [track.id], t } };
    case "magnetic":
      return { type: "track.set", payload: { tracks: [track.id], magnetic: flag } };
    case "freeze":
      return {
        type: "clip.freeze",
        payload: {
          clip: some()[0] as string,
          t,
          duration: 1 + ((pick.b * F) % s(3)),
          id: id(`z${serial.toString(32).replace(/[ilou]/g, "x")}`),
        },
      };
    case "speed":
      return {
        type: "clip.speed",
        payload: { clips: some(), speed: [0.25, 0.5, 1, 1.5, 2, 4][pick.c % 6] as number },
      };
    case "curve": {
      const preset = SPEED_PRESETS[pick.c % SPEED_PRESETS.length]?.points ?? [];
      return { type: "clip.speed", payload: { clips: some(), curve: flag ? preset : null } };
    }
    case "link": {
      const pair = some();
      if (pair.length < 2) return "undo";
      return {
        type: "clip.link",
        payload: { clips: pair, group: id(`g${serial.toString(32).replace(/[ilou]/g, "x")}`) },
      };
    }
    case "unlinked":
      return { type: "clip.move", payload: { clips: some(), delta: amount, linked: false } };
    case "fps": {
      const rates: [number, number][] = [
        [24, 1],
        [25, 1],
        [30, 1],
        [60, 1],
      ];
      return {
        type: "sequence.set",
        payload: { sequence: SEQ, fps: rates[pick.c % rates.length] as [number, number] },
      };
    }
    case "label":
      return {
        type: "clip.label",
        payload: {
          clips: some(),
          label: flag ? null : (["red", "teal", "pink"][pick.c % 3] as string),
        },
      };
    case "paste":
    case "pasteInsert": {
      // Copies of one or two clips, each on its own track, at t: what the editor's paste sends.
      const chosen = some()
        .map((cid) => sequence.tracks.find((tr) => tr.clips.some((c) => c.id === cid)))
        .filter((tr): tr is Track => tr !== undefined);
      const ids = some();
      const entries = new Map<string, Record<string, unknown>[]>();
      ids.forEach((cid, i) => {
        const owner = chosen[i];
        const source = clips.find((c) => c.id === cid);
        if (!owner || !source) return;
        const list = entries.get(owner.id) ?? [];
        if (list.length > 0) return;
        const copy = JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
        copy["id"] = id(`p${serial.toString(32).replace(/[ilou]/g, "x")}${i}`);
        copy["start"] = t;
        copy["components"] = source.components.filter(
          (c) => (c as { type: string }).type !== "link",
        );
        entries.set(owner.id, [copy]);
      });
      if (entries.size === 0) return "undo";
      return {
        type: "clip.paste",
        payload: {
          mode: kind === "paste" ? "overwrite" : "insert",
          tracks: [...entries].map(([trackId, list]) => ({ track: trackId, clips: list })),
        },
      };
    }
    case "attributes": {
      const source = clips[pick.c % Math.max(1, clips.length)];
      const components = (source?.components ?? []).filter(
        (c) => (c as { type: string }).type !== "link",
      ) as Record<string, unknown>[];
      if (components.length === 0)
        components.push({ type: "blend", mode: flag ? "screen" : "normal" });
      return {
        type: "clip.pasteAttributes",
        payload: { clips: some(), components, speed: source?.speed },
      };
    }
    case "deleteLeft":
    case "deleteRight":
      return {
        type: "clip.deleteSide",
        payload: { clips: some(), t, side: kind === "deleteLeft" ? "left" : "right" },
      };
    case "join": {
      // Cuts that could be rejoined: neighbours over continuous footage (often left by a split).
      const candidates = sequence.tracks.flatMap((tr) =>
        tr.clips.filter((c, i) => {
          const next = tr.clips[i + 1];
          return (
            next !== undefined &&
            next.start === c.start + c.duration &&
            next.media === c.media &&
            next.speed === c.speed &&
            next.in === c.in + Math.round(c.duration * c.speed)
          );
        }),
      );
      const left = candidates[pick.b % Math.max(1, candidates.length)];
      // None yet: make one, so a later join has something to rejoin.
      return left
        ? { type: "clip.join", payload: { clips: [left.id] } }
        : (() => {
            const target = clips[pick.b % Math.max(1, clips.length)];
            if (!target || target.duration < 2 * F) return "undo";
            const middle = target.start + Math.round(target.duration / 2 / F) * F;
            return { type: "clip.split", payload: { clips: [target.id], t: middle } } as Command;
          })();
    }
    case "mark":
      return {
        type: "sequence.mark",
        payload: flag
          ? { sequence: SEQ, in: t }
          : { sequence: SEQ, out: pick.c % 5 === 0 ? null : t },
      };
    case "text":
    case "textContent":
    case "textStyle": {
      const texts = sequence.tracks.filter((x) => x.kind === "text").flatMap((x) => x.clips);
      // With no text to edit, an edit of one adds one first.
      if (kind === "text" || texts.length === 0)
        return {
          type: "text.add",
          payload: {
            track: T1,
            mode: flag ? "overwrite" : "insert",
            id: id(`g${serial.toString(32).replace(/[ilou]/g, "x")}`),
            start: t,
            duration: 1 + ((pick.b * F) % s(5)),
            content: "Hello שלום \u{1F600}".slice(0, 1 + (pick.c % 11)),
            runs: [{ start: 0, end: 1 + (pick.a % 3), style: { size: 40 } }],
          },
        };
      const target = texts[pick.b % texts.length] as Clip;
      const text = target.components.find((c) => (c as { type: string }).type === "text") as {
        content: string;
      };
      const content = text.content || "x";
      const a = pick.a % content.length;
      const b = a + 1 + (pick.c % (content.length - a));
      if (kind === "textContent")
        return {
          type: "text.setContent",
          payload: { clip: target.id, content: `${content.slice(0, a)}ab${content.slice(b)}` },
        };
      return {
        type: "text.setStyle",
        payload: flag
          ? { clips: [target.id], range: [a, b], style: { font: { weight: 700 } } }
          : { clips: [target.id], style: { fill: { color: "#ff0000" } } },
      };
    }
    case "compound":
      return makeCompound();
    case "expand": {
      const compounds = project.sequences
        .flatMap((q) => q.tracks.flatMap((x) => x.clips))
        .filter((c) => c.sequence !== undefined)
        // Mostly ones that can expand (others are refused, which is checked too, less often).
        .filter((c) => !flag || (c.speed === 1 && c.components.length === 0));
      const target = compounds[pick.b % Math.max(1, compounds.length)];
      // Nothing to expand yet: make one, so a later expand has a compound to take apart.
      if (!target) return makeCompound();
      return { type: "compound.expand", payload: { clip: target.id } };
    }
    case "nest": {
      // A compound of any sequence, this one included, into any sequence's video track: the
      // commands must refuse cycles and nesting past 8 levels.
      const into = project.sequences[pick.a % project.sequences.length] as Project["sequences"][0];
      const of = project.sequences[pick.c % project.sequences.length] as Project["sequences"][0];
      const videoTrack = into.tracks.find((x) => x.kind === "video");
      if (!videoTrack) return "undo";
      return {
        type: "clip.add",
        payload: {
          track: videoTrack.id,
          mode: flag ? "insert" : "overwrite",
          clips: [
            {
              id: id(`n${serial.toString(32).replace(/[ilou]/g, "x")}`),
              sequence: of.id,
              start: t,
              duration: F * (1 + (pick.b % 40)),
            },
          ],
        },
      };
    }
    case "expr":
      return setExpression();
    case "unexpr": {
      const exprsIn = (c: Clip) =>
        (c.components as { type: string; exprs?: object }[]).find((k) => k.exprs)?.exprs;
      const held = clips.find(exprsIn);
      // Nothing to remove yet: set one.
      if (!held) return setExpression();
      return {
        type: "expr.remove",
        payload: {
          clip: held.id,
          component: "transform",
          path: Object.keys(exprsIn(held) ?? {})[0] as string,
        },
      };
    }
    case "stagger":
      return {
        type: "clip.stagger",
        payload: { clips: some(), step: pick.c % s(3), order: flag ? "track" : "selection" },
      };
    case "reorder": {
      const moved = sequence.tracks[pick.b % sequence.tracks.length] as Track;
      const group = sequence.tracks.filter(
        (x) => (x.kind === "audio") === (moved.kind === "audio"),
      );
      return {
        type: "track.move",
        payload: { sequence: sequence.id, tracks: [moved.id], to: pick.c % group.length },
      };
    }
    case "duck":
      return duck();
    case "unduck": {
      const held = clips.find(isDucked);
      // Nothing is ducked yet: duck something.
      return held ? { type: "audio.unduck", payload: { clips: [held.id] } } : duck();
    }
    case "shape":
    case "shapeTree": {
      const name = (k: string) => id(`${k}${serial.toString(32).replace(/[ilou]/g, "x")}`);
      const tree = ShapeTree.parse({
        root: [name("g")],
        nodes: {
          [name("g")]: { kind: "group", children: [name("r"), name("f")] },
          [name("r")]: { kind: "rectangle", size: [pick.a % 900, 80] },
          [name("f")]: { kind: "fill" },
        },
      });
      const held = clips.filter(isShape).map((c) => ({
        clip: c.id,
        shape: (c.components as { type: string }[]).find(
          (k) => k.type === "shape",
        ) as unknown as ShapeComponent,
      }))[0];
      const videos = sequence.tracks.filter((x) => x.kind === "video");
      if (kind === "shape" || !held)
        return {
          type: "shape.add",
          payload: {
            track: videos[pick.a % videos.length]?.id,
            mode: flag ? "insert" : "overwrite",
            id: name("c"),
            start: t,
            duration: F * (1 + (pick.b % 90)),
            shape: tree,
          },
        };
      const rows = shapeRows(held.shape);
      const node = rows[pick.b % Math.max(1, rows.length)]?.id ?? "";
      const groups = [null, ...rows.filter((r) => r.node.kind === "group").map((r) => r.id)];
      const parent = groups[pick.c % groups.length];
      if (pick.a % 3 === 0 || rows.length === 0)
        return { type: "shape.addNodes", payload: { clip: held.clip, parent, shape: tree } };
      if (pick.a % 3 === 1)
        return {
          type: "shape.moveNode",
          payload: { clip: held.clip, node, parent, index: pick.c % 4 },
        };
      return { type: "shape.removeNode", payload: { clip: held.clip, node } };
    }
    case "reverse":
      return {
        type: "clip.reverse",
        payload: { clips: some(), reversed: pick.a % 3 > 0, linked: pick.c % 2 === 0 },
      };
    case "remap":
      return {
        type: "clip.remap",
        payload: { clips: some(), on: pick.a % 4 > 0, linked: pick.c % 2 === 0 },
      };
    case "remapKey": {
      const held = clips.filter(isRemapped);
      const clip = held[pick.b % Math.max(1, held.length)];
      // Nothing to edit yet: remap a clip.
      if (!clip) return { type: "clip.remap", payload: { clips: some(), on: true } };
      const of = { component: "remap", field: "time" };
      const keys = remapOf(clip)?.keys?.time ?? [];
      const key = keys[pick.c % Math.max(1, keys.length)];
      const time = clip.start + (pick.a % Math.max(1, clip.duration / F)) * F;
      if (pick.a % 5 === 0 || !key)
        return {
          type: "keyframe.add",
          payload: { clips: [clip.id], component: "remap", fields: ["time"], time },
        };
      if (pick.a % 5 === 1)
        return {
          type: "keyframe.remove",
          payload: {
            clips: [clip.id],
            component: "remap",
            fields: ["time"],
            time: clip.start + key.t,
          },
        };
      if (pick.a % 5 === 2)
        return {
          type: "keyframe.behaviour",
          payload: {
            clips: [clip.id],
            component: "remap",
            fields: ["time"],
            after: flag ? "loop" : "pingPong",
          },
        };
      return {
        type: "keyframe.set",
        payload: { clip: clip.id, ...of, time: clip.start + key.t, value: Math.abs(amount) * 6 },
      };
    }
    case "lock":
      return {
        type: "track.set",
        payload: { tracks: [track.id], locked: flag && pick.c % 4 === 0 },
      };
    default:
      return "undo";
  }
}

// Found by the test below (seed -324636609): the cut where the space opens cut the clip again, a
// flick later, for the link that reads it late, and that piece stayed behind under its neighbour.
it("bringing words back moves every piece of a clip a delayed link reads", () => {
  const store = new ProjectStore(project());
  const run = (type: string, payload: unknown) => {
    const result = store.dispatch({ type, payload } as Command);
    expect(result.ok ? "ok" : result.error.message).toBe("ok");
  };
  const read = id("cf");
  run("clip.add", {
    track: A1,
    mode: "overwrite",
    clips: [{ id: read, media: AV, start: 44 * F, duration: 76 * F, in: 5 * F }],
  });
  run("audio.duck", {
    clips: [read],
    speech: [{ from: 50 * F, to: 51 * F }],
    amount: 1,
    fadeDown: 0,
    fadeUp: 0,
    hold: 0,
  });
  run("expr.set", {
    clip: id("ce"),
    component: "transform",
    path: "opacity",
    source: "src",
    links: { src: { clip: read, component: "transform", path: "opacity", delay: 1 } },
  });
  run("words.restore", {
    sequence: SEQ,
    restore: [{ clip: id("ca"), side: "after", from: 60 * F, to: 61 * F }],
  });
  expect(checkTimeline(store.project)).toEqual([]);
  const sound = store.project.sequences[0]?.tracks.find((x) => x.id === A1)?.clips ?? [];
  expect(clipEnd(sound.at(-1) as Clip)).toBe(121 * F);
});

it("no random sequence of edits breaks a timeline rule, and undo restores the start", () => {
  const counts = new Map<string, number>();
  fc.assert(
    fc.property(fc.array(editArb, { minLength: 1, maxLength: 40 }), (edits) => {
      const store = new ProjectStore(project());
      const original = serialiseProject(store.project);
      edits.forEach((edit, serial) => {
        const command = toCommand(store.project, edit, serial);
        if (command === "undo") store.undo();
        else {
          const result = store.dispatch(command);
          const key = `${command.type} ${result.ok ? "ok" : result.error.code}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          if (
            !result.ok &&
            /time remap/.test(result.error.message) &&
            result.error.code === "invalid-result"
          )
            throw new Error(`${JSON.stringify(edit)}: ${result.error.message}`);
        }
        const problems = checkTimeline(store.project);
        if (problems.length > 0) throw new Error(`${JSON.stringify(edit)}: ${problems.join("; ")}`);
        for (const c of store.project.sequences.flatMap((q) => q.tracks.flatMap((x) => x.clips))) {
          if (!isShape(c)) continue;
          const parts = c.components as { type: string }[];
          const shape = parts.find((k) => k.type === "shape") as unknown as ShapeComponent;
          if (
            shapeProblems(shape).length > 0 ||
            c.speed !== 1 ||
            parts.some((k) => k.type === "reverse")
          )
            throw new Error(`${JSON.stringify(edit)}: ${JSON.stringify(c)}`);
        }
        const nesting = nestingProblem(store.project.sequences);
        if (nesting) throw new Error(`${JSON.stringify(edit)}: ${nesting.message}`);
        // No cycle, no link to nothing, no chain past its limit (S7.6).
        const link = store.project.sequences.flatMap((q) => linkProblems(q))[0];
        if (link) throw new Error(`${JSON.stringify(edit)}: ${link.message}`);
      });
      // What it draws is in order and never overlaps, remapped or not (S9.6).
      for (const layer of evaluateSequence(store.project, SEQ).layers)
        layer.clips.forEach((c, i) => {
          const before = layer.clips[i - 1];
          if (before && before.start + before.duration > c.start)
            throw new Error(`${c.clip} overlaps ${before.clip} at ${c.start}`);
        });
      while (store.undo().ok);
      expect(serialiseProject({ ...store.project, revision: 0 })).toBe(original);
    }),
    // FUZZ_SEED replays a failing run's seed.
    { numRuns: 6000, ...(process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : {}) },
  );
  // Most edits should succeed; a fuzz test that only exercises refusals proves little. Each type
  // must succeed often enough to matter (closing a gap is the rarest: about 25-60 per 3,000 runs
  // since S2.9 added its edits to the mix; more runs since S7.6 and S9.5 added theirs).
  const succeeded = [...counts].filter(([k]) => k.endsWith(" ok")).reduce((n, [, v]) => n + v, 0);
  const total = [...counts.values()].reduce((n, v) => n + v, 0);
  expect(succeeded / total).toBeGreaterThan(0.5);
  for (const type of [
    "clip.add",
    "clip.move",
    "clip.trim",
    "clip.split",
    "clip.delete",
    "clip.rippleDelete",
    "clip.freeze",
    "clip.speed",
    "clip.link",
    "sequence.set",
    "track.closeGap",
    "clip.label",
    "clip.paste",
    "clip.pasteAttributes",
    "clip.deleteSide",
    "clip.join",
    "sequence.mark",
    "text.add",
    "text.setContent",
    "text.setStyle",
    "compound.make",
    "compound.expand",
    "words.remove",
    "words.restore",
    "track.move",
    "expr.set",
    "expr.remove",
    "clip.stagger",
    "clip.reverse",
    "clip.remap",
    "keyframe.set",
    "audio.duck",
    "audio.unduck",
    "shape.add",
    "shape.addNodes",
    "shape.moveNode",
    "shape.removeNode",
  ])
    expect(counts.get(`${type} ok`) ?? 0, type).toBeGreaterThan(20);
  // 6,000 runs take ~5 s alone and ~2.5 s beside the other test files; the default 5 s limit
  // was hit once on a busy machine (2026-11-30).
}, 30_000);
