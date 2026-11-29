import { describe, expect, it } from "vitest";
import "./timeline-commands";
import "./basic-commands";
import "./keyframe-commands";
import "./audio-commands";
import "./sequence-commands";
import "./editing-commands";
import type { Command } from "./commands";
import { markedRange } from "./editing-commands";
import { valueAt, type Key } from "./keyframes";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, snapTargets } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30;
const s = (seconds: number) => Math.round(seconds * SEC);

const SEQ = id("sq");
const V1 = id("tv1"); // magnetic video
const V2 = id("tv2"); // video
const A1 = id("ta1"); // audio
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

/** V1 (magnetic): a [0,2) b [2,5) · V2: c [1,3) d [5,6) · A1: e [0,4). */
function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Editing",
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
          track(V1, "video", [clip("a", 0, 2), clip("b", 2, 3, { in: s(10) })], true),
          track(V2, "video", [clip("c", 1, 2, { in: s(5) }), clip("d", 5, 1)]),
          track(A1, "audio", [clip("e", 0, 4)]),
        ],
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
  const trackOf = (trackId: string) =>
    store.project.sequences[0]?.tracks.find((t) => t.id === trackId) as Track;
  /** [name, start s, end s, in s] per clip of a track. */
  const layout = (trackId: string) =>
    trackOf(trackId).clips.map((c) => [
      c.id.replace(/0+$/, "").slice(1) || c.id,
      c.start / SEC,
      (c.start + c.duration) / SEC,
      c.in / SEC,
    ]);
  const find = (clipId: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  return { store, ok, fails, trackOf, layout, find };
}

describe("markers", () => {
  it("adds a marker with a colour and a note, edits it, and refuses an unknown colour", () => {
    const { ok, fails, store } = setup();
    ok({
      type: "marker.add",
      payload: { sequence: SEQ, id: id("k1"), t: s(2), name: "Drop", color: "teal", note: "x" },
    });
    ok({ type: "marker.set", payload: { sequence: SEQ, id: id("k1"), note: "Cut on the snare" } });
    expect(store.project.sequences[0]?.markers[0]).toEqual({
      id: id("k1"),
      t: s(2),
      name: "Drop",
      color: "teal",
      note: "Cut on the snare",
    });
    fails({ type: "marker.set", payload: { sequence: SEQ, id: id("k1"), color: "beige" } });
    fails({ type: "marker.set", payload: { sequence: SEQ, id: id("k9"), name: "x" } });
    fails({ type: "marker.set", payload: { sequence: SEQ, id: id("k1") } });
  });

  it("are snap targets", () => {
    const { ok, store } = setup();
    ok({ type: "marker.add", payload: { sequence: SEQ, id: id("k1"), t: s(8) } });
    expect(snapTargets(store.project.sequences[0] as never)).toContain(s(8));
  });
});

describe("clip.label", () => {
  it("labels and unlabels clips, one undo step, refusing locked tracks", () => {
    const { ok, fails, store, find } = setup();
    ok({ type: "clip.label", payload: { clips: [id("ca"), id("cc")], label: "green" } });
    expect(find(id("ca"))?.label).toBe("green");
    expect(find(id("cc"))?.label).toBe("green");
    ok({ type: "clip.label", payload: { clips: [id("ca")], label: null } });
    expect(find(id("ca"))).not.toHaveProperty("label");
    store.undo();
    expect(find(id("ca"))?.label).toBe("green");
    fails({ type: "clip.label", payload: { clips: [id("ca")], label: "beige" } });
    ok({ type: "track.set", payload: { tracks: [V2], locked: true } });
    fails({ type: "clip.label", payload: { clips: [id("cc")], label: "red" } });
  });
});

describe("clip.paste", () => {
  const copy = (c: Clip, newId: string, start: number): Record<string, unknown> => ({
    ...(JSON.parse(JSON.stringify(c)) as Record<string, unknown>),
    id: newId,
    start,
  });

  it("pastes on several tracks in one step, overwriting or inserting", () => {
    const { ok, store, layout, find } = setup();
    const c = find(id("cc")) as Clip;
    const e = find(id("ce")) as Clip;
    ok({
      type: "clip.paste",
      payload: {
        tracks: [
          { track: V2, clips: [copy({ ...c, label: "pink" }, id("cp1"), s(3))] },
          { track: A1, clips: [copy(e, id("cp2"), s(6))] },
        ],
      },
    });
    expect(layout(V2)).toEqual([
      ["c", 1, 3, 5],
      ["p1", 3, 5, 5],
      ["d", 5, 6, 0],
    ]);
    expect(find(id("cp1"))?.label).toBe("pink");
    expect(layout(A1)).toEqual([
      ["e", 0, 4, 0],
      ["p2", 6, 10, 0],
    ]);
    expect(store.undoLabels[0]).toBe("Paste 2 clips");
    store.undo();
    ok({
      type: "clip.paste",
      payload: { mode: "insert", tracks: [{ track: V2, clips: [copy(c, id("cp1"), s(2))] }] },
    });
    // Insert cuts c at 2 and pushes the rest later by 2 s.
    expect(layout(V2).map((r) => r.slice(0, 3))).toEqual([
      ["c", 1, 2],
      ["p1", 2, 4],
      [expect.any(String), 4, 5],
      ["d", 7, 8],
    ]);
  });

  it("takes a magnetic track's slot, keeps freeze frames, and refuses what clip.add refuses", () => {
    const { ok, fails, layout, find } = setup();
    const a = find(id("ca")) as Clip;
    ok({
      type: "clip.paste",
      payload: { tracks: [{ track: V1, clips: [copy({ ...a, speed: 0 }, id("cp1"), s(5))] }] },
    });
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 5, 10],
      ["p1", 5, 7, 0],
    ]);
    expect(find(id("cp1"))?.speed).toBe(0);
    // An id in use; a clip past its source.
    const error = fails({
      type: "clip.paste",
      payload: { tracks: [{ track: V2, clips: [copy(a, id("ca"), s(20))] }] },
    });
    expect(error?.code).toBe("invalid-result");
  });
});

describe("clip.pasteAttributes", () => {
  it("replaces the chosen components on every target, keys included, one undo step", () => {
    const { ok, store, find } = setup();
    const transform = {
      type: "transform",
      position: [0.1, 0],
      scale: [1, 1],
      uniform: true,
      rotation: 0,
      anchor: [0, 0],
      flipX: true,
      flipY: false,
      opacity: 1,
      fit: "fit",
      keys: {
        opacity: [
          { t: 0, v: 0, ease: "linear" },
          { t: s(1), v: 1, ease: "linear" },
        ],
      },
    };
    const before = serialiseProject(store.project);
    ok({
      type: "clip.pasteAttributes",
      payload: {
        clips: [id("cc"), id("cd")],
        components: [transform, { type: "blend", mode: "screen" }],
      },
    });
    for (const target of [id("cc"), id("cd")]) {
      const c = find(target) as Clip;
      expect(c.components).toEqual([transform, { type: "blend", mode: "screen" }]);
    }
    // A copy, not the same object: editing one key leaves the others.
    expect(store.undoLabels[0]).toBe("Paste attributes to 2 clips");
    store.undo();
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(before);
  });

  it("pastes a speed like clip.speed, and never a link", () => {
    const { ok, fails, layout } = setup();
    ok({
      type: "clip.pasteAttributes",
      payload: { clips: [id("cd")], components: [{ type: "speed", keepPitch: false }], speed: 0.5 },
    });
    expect(layout(V2)).toContainEqual(["d", 5, 7, 0]);
    fails({
      type: "clip.pasteAttributes",
      payload: { clips: [id("cd")], components: [{ type: "link", group: id("g1") }] },
    });
  });
});

describe("clip.deleteSide", () => {
  it("deletes left of the playhead and closes the space on that track only", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.deleteSide", payload: { clips: [id("cc")], t: s(2), side: "left" } });
    // The clip keeps its id (so it stays selected).
    expect(layout(V2)).toEqual([
      ["c", 1, 2, 6],
      ["d", 4, 5, 0],
    ]);
    expect(layout(V2).map((r) => r.slice(1))).toEqual([
      [1, 2, 6],
      [4, 5, 0],
    ]);
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 5, 10],
    ]);
  });

  it("deletes right of the playhead on a magnetic track and with linked partners", () => {
    const { ok, layout } = setup();
    ok({ type: "clip.link", payload: { clips: [id("cb"), id("ce")], group: id("g1") } });
    ok({ type: "clip.deleteSide", payload: { clips: [id("cb")], t: s(3), side: "right" } });
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 3, 10],
    ]);
    expect(layout(A1)).toEqual([["e", 0, 3, 0]]);
  });

  it("refuses when no clip spans the playhead", () => {
    const { fails } = setup();
    fails({ type: "clip.deleteSide", payload: { clips: [id("cd")], t: s(2), side: "left" } });
  });
});

describe("clip.join", () => {
  it("rejoins a split back to the original clip, keys and motion included", () => {
    const { ok, store, find } = setup();
    // b gets eased opacity keys at 0 s and 3 s of its own time.
    ok({
      type: "keyframe.add",
      payload: { clips: [id("cb")], component: "transform", fields: ["opacity"], time: s(2) },
    });
    ok({
      type: "keyframe.add",
      payload: { clips: [id("cb")], component: "transform", fields: ["opacity"], time: s(5) },
    });
    ok({
      type: "component.setMany",
      payload: {
        clips: [id("cb")],
        component: "transform",
        field: "opacity",
        value: 0.2,
        time: s(5),
      },
    });
    ok({
      type: "keyframe.ease",
      payload: {
        clips: [id("cb")],
        component: "transform",
        fields: ["opacity"],
        time: s(2),
        preset: "ease-in-out",
      },
    });
    const opacity = (c: Clip) =>
      (
        c.components.find((x) => (x as { type: string }).type === "transform") as {
          keys: { opacity: Key[] };
        }
      ).keys.opacity;
    const times = [0, 0.5, 1, 1.3, 1.31, 2, 2.5, 3];
    const before = times.map((x) => valueAt(opacity(find(id("cb")) as Clip), s(x)) as number);
    ok({ type: "clip.split", payload: { clips: [id("cb")], t: s(3.3) } });
    expect(store.project.sequences[0]?.tracks[0]?.clips).toHaveLength(3);
    ok({ type: "clip.join", payload: { clips: [id("cb")] } });
    const joined = find(id("cb")) as Clip;
    expect(store.project.sequences[0]?.tracks[0]?.clips).toHaveLength(2);
    expect([joined.start, joined.duration, joined.in]).toEqual([s(2), s(3), s(10)]);
    times.forEach((x, i) =>
      expect(valueAt(opacity(joined), s(x)) as number).toBeCloseTo(before[i] as number, 4),
    );
  });

  it("rejoins linked partners cut at the same place", () => {
    const { ok, store, layout } = setup();
    ok({ type: "clip.link", payload: { clips: [id("cb"), id("ce")], group: id("g1") } });
    ok({ type: "clip.split", payload: { clips: [id("cb")], t: s(3) } });
    expect(layout(A1)).toHaveLength(2);
    ok({ type: "clip.join", payload: { clips: [id("cb")] } });
    expect(layout(V1)).toEqual([
      ["a", 0, 2, 0],
      ["b", 2, 5, 10],
    ]);
    expect(layout(A1)).toEqual([["e", 0, 4, 0]]);
    expect(store.undoLabels[0]).toBe("Rejoin 1 cut");
  });

  it("refuses clips that are not continuous footage or differ in their settings", () => {
    const { ok, fails } = setup();
    // a ends where b starts, but b reads from 10 s, not 2 s.
    expect(fails({ type: "clip.join", payload: { clips: [id("ca")] } })?.message).toMatch(
      /not continuous/,
    );
    // c and d do not meet.
    expect(fails({ type: "clip.join", payload: { clips: [id("cc")] } })?.message).toMatch(/meet/);
    ok({ type: "clip.split", payload: { clips: [id("ce")], t: s(2) } });
    ok({
      type: "component.setMany",
      payload: { clips: [id("ce")], component: "blend", field: "mode", value: "screen" },
    });
    expect(fails({ type: "clip.join", payload: { clips: [id("ce")] } })?.message).toMatch(
      /different settings/,
    );
  });
});

describe("sequence.mark", () => {
  it("marks in and out on the frame grid, clears them, and keeps in before out", () => {
    const { ok, fails, store } = setup();
    const range = () => store.project.sequences[0]?.range;
    ok({ type: "sequence.mark", payload: { sequence: SEQ, in: s(1) + 3 } });
    expect(range()).toEqual({ in: s(1) });
    ok({ type: "sequence.mark", payload: { sequence: SEQ, out: s(4) } });
    expect(range()).toEqual({ in: s(1), out: s(4) });
    expect(store.undoLabels.slice(0, 2)).toEqual(["Mark out", "Mark in"]);
    expect(fails({ type: "sequence.mark", payload: { sequence: SEQ, in: s(4) } })?.message).toMatch(
      /before the out/,
    );
    expect(markedRange(store.project.sequences[0] as never)).toEqual({ from: s(1), to: s(4) });
    ok({ type: "sequence.mark", payload: { sequence: SEQ, out: null } });
    expect(markedRange(store.project.sequences[0] as never)).toEqual({ from: s(1), to: s(6) });
    ok({ type: "sequence.mark", payload: { sequence: SEQ, in: null, out: null } });
    expect(range()).toBeUndefined();
    expect(serialiseProject(store.project)).not.toContain('"range"');
  });

  it("moves to a new frame grid with the sequence's frame rate", () => {
    const { ok, store } = setup();
    ok({ type: "sequence.mark", payload: { sequence: SEQ, in: F, out: 2 * F } });
    ok({ type: "sequence.set", payload: { sequence: SEQ, fps: [24, 1] } });
    const range = store.project.sequences[0]?.range;
    const frame = SEC / 24;
    expect((range?.in ?? 0) % frame).toBe(0);
    expect((range?.out ?? 0) > (range?.in ?? 0)).toBe(true);
  });
});

describe("history", () => {
  it("travels back and forward through undo steps", () => {
    const { ok, store } = setup();
    ok({ type: "clip.label", payload: { clips: [id("ca")], label: "red" } });
    ok({ type: "clip.label", payload: { clips: [id("ca")], label: "blue" } });
    ok({ type: "clip.label", payload: { clips: [id("ca")], label: "pink" } });
    expect(store.travel(-2)).toBe(2);
    expect(store.undoLabels).toEqual(["Label 1 clip red"]);
    expect(store.redoLabels).toEqual(["Label 1 clip blue", "Label 1 clip pink"]);
    expect(store.travel(5)).toBe(2);
    expect(store.redoLabels).toEqual([]);
    expect(store.travel(-9)).toBe(3);
    expect(store.canUndo).toBe(false);
  });
});
