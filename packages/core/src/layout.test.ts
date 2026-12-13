import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./media-commands";
import "./timeline-commands";
import { createId } from "./ids";
import { clipBox, clipMarkerTimes, contentShare, isBeatMarker, type Box } from "./layout";
import { migrate } from "./migrate";
import { newProject } from "./new-project";
import { CURRENT_VERSION, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import { snapTargets } from "./timeline";

const SEC = 705_600_000;
const FRAME = SEC / 30;

const media = (id: string, width: number, height: number, rotation = 0) => ({
  id,
  name: `${id}.mp4`,
  link: "copy",
  path: `media/${id}.mp4`,
  fingerprint: { size: 1, modified: 0, head: "x" },
  duration: 60 * SEC,
  video: { width, height, fps: [30, 1], codec: "avc", rotation },
});

/** Three video tracks, one 5 s clip each from 0: wide, wide, tall (1080 × 1920) footage. */
function setup() {
  const store = new ProjectStore(newProject("Layout"));
  const sequence = store.project.sequences[0];
  if (!sequence) throw new Error("no sequence");
  const run = (command: { type: string; payload: unknown }) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(result.error.message);
    return result;
  };
  const wide = createId();
  const tall = createId();
  run({
    type: "media.import",
    payload: { items: [media(wide, 1920, 1080), media(tall, 1080, 1920)] },
  });
  const clips = [createId(), createId(), createId()];
  const tracks = [createId(), createId(), createId()];
  tracks.forEach((track, i) => {
    run({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } });
    run({
      type: "clip.add",
      payload: {
        track,
        clips: [
          { id: clips[i], media: i === 2 ? tall : wide, start: 0, duration: 5 * SEC, in: 2 * SEC },
        ],
      },
    });
  });
  const clip = (id: string): Clip => {
    for (const track of store.project.sequences[0]?.tracks ?? []) {
      const found = track.clips.find((c) => c.id === id);
      if (found) return found;
    }
    throw new Error(`no clip ${id}`);
  };
  const seq = () => store.project.sequences[0] as Project["sequences"][number];
  const box = (id: string, time = 0) => clipBox(store.project, seq(), clip(id), time);
  const set = (ids: string[], field: string, values: unknown[]) =>
    run({
      type: "component.setMany",
      payload: { clips: ids, component: "transform", field, values },
    });
  return { store, run, sequence: sequence.id, clips, tracks, clip, seq, box, set };
}

const close = (a: Box, b: Partial<Box>) => {
  for (const [k, v] of Object.entries(b)) expect(a[k as keyof Box]).toBeCloseTo(v, 9);
};

describe("clip boxes", () => {
  it("measures a fitted picture without its bars, and whole layers otherwise", () => {
    const { store, seq, clip, clips } = setup();
    expect(contentShare(store.project, seq(), clip(clips[0] as string))).toEqual([1, 1]);
    const tall = contentShare(store.project, seq(), clip(clips[2] as string));
    expect(tall[0]).toBeCloseTo(1080 / 1920 / (1920 / 1080), 12);
    expect(tall[1]).toBe(1);
    // A file stored sideways (rotation 90) counts as the way it shows.
    const project = structuredClone(store.project);
    const item = project.media[0];
    if (item?.video) item.video.rotation = 90;
    expect(contentShare(project, seq(), clip(clips[0] as string))[0]).toBeCloseTo(0.31640625, 12);
  });

  it("follows scale, position, anchor, rotation, mirroring and crop", () => {
    const { box, set, clips, run, store } = setup();
    const [a, , c] = clips as [string, string, string];
    close(box(a), { left: 0, top: 0, right: 1, bottom: 1 });
    set([a], "scale", [[0.5, 0.5]]);
    set([a], "position", [[0.1, -0.2]]);
    close(box(a), { left: 0.35, right: 0.85, top: 0.05, bottom: 0.55 });
    // Scale about an anchor at the layer's right edge: the right edge stays put.
    set([a], "anchor", [[0.5, 0]]);
    close(box(a), { left: 0.1, right: 0.6 });
    // A quarter turn of a 16:9 layer in pixels: 1080 px wide, 1920 px tall.
    set([a], "anchor", [[0, 0]]);
    set([a], "scale", [[1, 1]]);
    set([a], "position", [[0, 0]]);
    set([a], "rotation", [90]);
    const turned = box(a);
    expect(turned.right - turned.left).toBeCloseTo(1080 / 1920, 9);
    expect(turned.bottom - turned.top).toBeCloseTo(1920 / 1080, 9);
    // The tall clip's picture is its middle 31.6%; a left crop of 0.2 of it, mirrored, cuts its right.
    const share = 1080 / 1920 / (1920 / 1080);
    close(box(c), { left: 0.5 - share / 2, right: 0.5 + share / 2, top: 0, bottom: 1 });
    run({
      type: "component.setMany",
      payload: { clips: [c], component: "crop", field: "left", value: 0.2 },
    });
    close(box(c), { left: 0.5 - share / 2 + 0.2 * share, right: 0.5 + share / 2 });
    set([c], "flipX", [true]);
    close(box(c), { left: 0.5 - share / 2, right: 0.5 + share / 2 - 0.2 * share });
    expect(store.project.version).toBe(CURRENT_VERSION);
  });
});

describe("layout.align", () => {
  it("lines up left edges with the frame's in one undo step", () => {
    const { store, run, box, set, sequence, clips } = setup();
    set(clips, "scale", [
      [0.3, 0.3],
      [0.2, 0.2],
      [0.5, 0.5],
    ]);
    set(clips, "position", [
      [0.2, 0.1],
      [-0.1, 0],
      [0, -0.3],
    ]);
    const steps = store.undoLabels.length;
    run({
      type: "layout.align",
      payload: { sequence, clips, edge: "left", to: "frame", time: 0 },
    });
    for (const id of clips) expect(box(id).left).toBeCloseTo(0, 9);
    // Only across: the heights stay.
    expect(box(clips[2] as string).top).toBeCloseTo(0.5 - 0.3 - 0.25, 9);
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(store.undoLabels[0]).toBe("Align left edges to the frame");
    store.undo();
    expect(box(clips[0] as string).left).toBeCloseTo(0.5 + 0.2 - 0.15, 9);
  });

  it("lines up each edge with the box around the selection", () => {
    const { run, box, set, sequence, clips } = setup();
    set(clips, "scale", [
      [0.3, 0.3],
      [0.2, 0.2],
      [0.5, 0.5],
    ]);
    set(clips, "position", [
      [0.2, 0.1],
      [-0.1, 0.05],
      [0, -0.3],
    ]);
    const before = clips.map((id) => box(id));
    const union = {
      left: Math.min(...before.map((b) => b.left)),
      right: Math.max(...before.map((b) => b.right)),
      top: Math.min(...before.map((b) => b.top)),
      bottom: Math.max(...before.map((b) => b.bottom)),
    };
    const align = (edge: string) =>
      run({ type: "layout.align", payload: { sequence, clips, edge, to: "selection", time: 0 } });
    align("right");
    for (const id of clips) expect(box(id).right).toBeCloseTo(union.right, 9);
    align("bottom");
    for (const id of clips) expect(box(id).bottom).toBeCloseTo(union.bottom, 9);
    align("centerX");
    const cx = (b: Box) => (b.left + b.right) / 2;
    const centre = cx(box(clips[0] as string));
    for (const id of clips) expect(cx(box(id))).toBeCloseTo(centre, 9);
    align("centerY");
    align("top");
    const top = box(clips[0] as string).top;
    for (const id of clips) expect(box(id).top).toBeCloseTo(top, 9);
    align("left");
    const left = box(clips[0] as string).left;
    for (const id of clips) expect(box(id).left).toBeCloseTo(left, 9);
  });

  it("aligns to the frame's centre and edges on both axes", () => {
    const { run, box, set, sequence, clips } = setup();
    const [a] = clips as [string];
    set([a], "scale", [[0.25, 0.25]]);
    set([a], "position", [[0.31, 0.12]]);
    const align = (edge: string) =>
      run({ type: "layout.align", payload: { sequence, clips: [a], edge, to: "frame", time: 0 } });
    align("centerX");
    align("centerY");
    close(box(a), { left: 0.375, right: 0.625, top: 0.375, bottom: 0.625 });
    align("right");
    align("bottom");
    close(box(a), { right: 1, bottom: 1 });
    align("top");
    close(box(a), { top: 0 });
  });

  it("keys an animated position at the playhead and keeps its motion elsewhere", () => {
    const { store, run, box, sequence, clips, clip } = setup();
    const [a] = clips as [string];
    run({
      type: "keyframe.add",
      payload: { clips: [a], component: "transform", fields: ["position"], time: 0 },
    });
    run({
      type: "component.setMany",
      payload: { clips: [a], component: "transform", field: "scale", value: [0.5, 0.5] },
    });
    run({
      type: "component.setMany",
      payload: {
        clips: [a],
        component: "transform",
        field: "position",
        value: [0.2, 0],
        time: 4 * SEC,
      },
    });
    const at0 = box(a, 0).left;
    run({
      type: "layout.align",
      payload: { sequence, clips: [a], edge: "left", to: "frame", time: 2 * SEC },
    });
    expect(box(a, 2 * SEC).left).toBeCloseTo(0, 9);
    expect(box(a, 0).left).toBeCloseTo(at0, 9);
    const keys = (
      clip(a).components.find((c) => (c as { type: string }).type === "transform") as {
        keys: Record<string, unknown[]>;
      }
    ).keys["position"];
    expect(keys).toHaveLength(3);
    expect(store.undoLabels[0]).toBe("Align left edges to the frame");
  });

  it("uses a measured share for a clip core cannot measure", () => {
    const { run, box, store, seq, clip, sequence, clips } = setup();
    const [a] = clips as [string];
    run({
      type: "layout.align",
      payload: {
        sequence,
        clips: [a],
        edge: "left",
        to: "frame",
        time: 0,
        shares: { [a]: [0.4, 0.1] },
      },
    });
    expect(clipBox(store.project, seq(), clip(a), 0, [0.4, 0.1]).left).toBeCloseTo(0, 9);
    expect(box(a).left).toBeCloseTo(-0.3, 9);
    // What it shows may be off its layer's centre (a shape's paints).
    const off = [0.4, 0.1, 0.2, -0.1] as const;
    const centred = clipBox(store.project, seq(), clip(a), 0, [0.4, 0.1]);
    expect(clipBox(store.project, seq(), clip(a), 0, off).left).toBeCloseTo(centred.left + 0.2, 9);
    expect(clipBox(store.project, seq(), clip(a), 0, off).top).toBeCloseTo(centred.top - 0.1, 9);
  });

  it("refuses one clip against the selection, sound and locked tracks", () => {
    const { store, run, sequence, clips, tracks } = setup();
    const refused = (payload: unknown) => {
      const result = store.dispatch({ type: "layout.align", payload });
      expect(result.ok).toBe(false);
      return result.ok ? null : result.error;
    };
    expect(
      refused({ sequence, clips: [clips[0]], edge: "left", to: "selection", time: 0 })?.message,
    ).toMatch(/two or more/);
    run({ type: "track.set", payload: { tracks: [tracks[1]], locked: true } });
    expect(refused({ sequence, clips, edge: "left", to: "frame", time: 0 })?.message).toMatch(
      /locked/,
    );
    const audio = createId();
    const sound = createId();
    const song = createId();
    run({
      type: "media.import",
      payload: {
        items: [
          {
            ...media(song, 2, 2),
            video: undefined,
            audio: { sampleRate: 48_000, channels: 2, codec: "opus" },
          },
        ],
      },
    });
    run({ type: "track.add", payload: { sequence, id: audio, kind: "audio" } });
    run({
      type: "clip.add",
      payload: { track: audio, clips: [{ id: sound, media: song, start: 0, duration: SEC }] },
    });
    expect(refused({ sequence, clips: [sound], edge: "left", to: "frame", time: 0 })?.code).toBe(
      "rejected",
    );
    expect(
      refused({ sequence, clips: [createId()], edge: "left", to: "frame", time: 0 })?.code,
    ).toBe("not-found");
  });
});

describe("layout.distribute", () => {
  it("evens the gaps between the selection's boxes, keeping the outer two", () => {
    const { store, run, box, set, sequence, clips } = setup();
    set(clips, "scale", [
      [0.1, 0.1],
      [0.3, 0.3],
      [0.2, 0.2],
    ]);
    // Listed out of order: the middle one along x is the second listed.
    set(clips, "position", [
      [-0.4, 0],
      [0.05, 0.2],
      [0.3, -0.1],
    ]);
    const first = box(clips[0] as string);
    const last = box(clips[2] as string);
    run({
      type: "layout.distribute",
      payload: { sequence, clips, axis: "x", to: "selection", time: 0 },
    });
    close(box(clips[0] as string), { left: first.left, right: first.right });
    close(box(clips[2] as string), { left: last.left, right: last.right });
    const middle = box(clips[1] as string);
    expect(middle.left - box(clips[0] as string).right).toBeCloseTo(last.left - middle.right, 9);
    // Heights untouched.
    expect(middle.top).toBeCloseTo(0.5 + 0.2 - 0.15, 9);
    expect(store.undoLabels[0]).toBe("Space evenly across");
  });

  it("evens the gaps to the frame's edges too, down the frame", () => {
    const { run, box, set, sequence, clips } = setup();
    const two = clips.slice(0, 2);
    set(two, "scale", [
      [0.2, 0.2],
      [0.4, 0.4],
    ]);
    run({
      type: "layout.distribute",
      payload: { sequence, clips: two, axis: "y", to: "frame", time: 0 },
    });
    const [a, b] = two.map((id) => box(id)) as [Box, Box];
    const gap = (1 - 0.2 - 0.4) / 3;
    close(a, { top: gap, bottom: gap + 0.2 });
    close(b, { top: 2 * gap + 0.2, bottom: 1 - gap });
  });

  it("needs three clips to space within the selection", () => {
    const { store, sequence, clips } = setup();
    const result = store.dispatch({
      type: "layout.distribute",
      payload: { sequence, clips: clips.slice(0, 2), axis: "x", to: "selection", time: 0 },
    });
    expect(result.ok ? "" : result.error.message).toMatch(/three or more/);
  });
});

describe("guides", () => {
  it("adds, moves and removes guides, one undo step each", () => {
    const { store, run, sequence, seq } = setup();
    const [x, y] = [createId(), createId()];
    const steps = store.undoLabels.length;
    run({ type: "guide.add", payload: { sequence, id: x, axis: "x", at: 0.25 } });
    run({ type: "guide.add", payload: { sequence, id: y, axis: "y", at: 0.5 } });
    run({ type: "guide.move", payload: { sequence, id: x, at: 0.3 } });
    expect(seq().guides).toEqual([
      { id: x, axis: "x", at: 0.3 },
      { id: y, axis: "y", at: 0.5 },
    ]);
    expect(store.undoLabels.slice(0, 3)).toEqual(["Move guide", "Add guide", "Add guide"]);
    run({ type: "guide.remove", payload: { sequence, ids: [x, y] } });
    expect(seq().guides).toEqual([]);
    expect(store.undoLabels[0]).toBe("Remove 2 guides");
    store.undo();
    expect(seq().guides).toHaveLength(2);
    expect(store.undoLabels.length).toBe(steps + 3);
  });

  it("refuses guides off the frame and guides that are not there", () => {
    const { store, sequence } = setup();
    const add = store.dispatch({
      type: "guide.add",
      payload: { sequence, id: createId(), axis: "x", at: 1.5 },
    });
    expect(add.ok ? "" : add.error.code).toBe("invalid-payload");
    const move = store.dispatch({
      type: "guide.move",
      payload: { sequence, id: createId(), at: 0 },
    });
    expect(move.ok ? "" : move.error.code).toBe("not-found");
  });

  it("are saved with the sequence and checked for repeated ids", () => {
    const { store, run, sequence } = setup();
    const id = createId();
    run({ type: "guide.add", payload: { sequence, id, axis: "y", at: 0.1 } });
    const document = JSON.parse(JSON.stringify(store.project)) as Project;
    expect(migrate(document).ok).toBe(true);
    document.sequences[0]?.guides.push({ id, axis: "x", at: 0.2 });
    const result = migrate(document);
    const problems = !result.ok && result.reason === "invalid" ? result.problems : [];
    expect(problems.map((p) => p.message)).toContain(
      `duplicates the id at sequences[0].guides[0].id`,
    );
  });
});

describe("clip markers", () => {
  it("are kept on source time and follow trims, splits and speed", () => {
    const { store, run, clip, clips, seq } = setup();
    const [a] = clips as [string];
    const m = createId();
    run({ type: "clipMarker.add", payload: { clip: a, id: m, time: 3 * SEC + 7, name: "Beat" } });
    // On the frame grid, at the source there (in = 2 s).
    expect(clip(a).markers).toEqual([
      { id: m, t: 5 * SEC, name: "Beat", color: "accent", note: "" },
    ]);
    expect(clipMarkerTimes(clip(a)).map((x) => x.time)).toEqual([3 * SEC]);
    expect(snapTargets(seq())).toContain(3 * SEC);
    expect(snapTargets(seq(), { exclude: [a] })).not.toContain(3 * SEC);
    // Moving the clip moves the marker.
    run({ type: "clip.move", payload: { clips: [a], delta: 2 * SEC } });
    expect(clipMarkerTimes(clip(a))[0]?.time).toBe(5 * SEC);
    // Trimming its start keeps it on the same moment of footage.
    run({ type: "clip.trim", payload: { clips: [a], edge: "start", delta: SEC } });
    expect(clipMarkerTimes(clip(a))[0]?.time).toBe(5 * SEC);
    // Split before it: the left half no longer plays that moment, the right half does.
    run({ type: "clip.split", payload: { clips: [a], t: 4 * SEC } });
    const track = seq().tracks.find((t) => t.clips.some((c) => c.id === a));
    const right = track?.clips.find((c) => c.id !== a) as Clip;
    expect(clipMarkerTimes(clip(a))).toEqual([]);
    expect(clipMarkerTimes(right).map((x) => x.time)).toEqual([5 * SEC]);
    // Rejoined, one marker.
    run({ type: "clip.join", payload: { clips: [a] } });
    expect(clip(a).markers).toHaveLength(1);
    expect(clipMarkerTimes(clip(a))[0]?.time).toBe(5 * SEC);
    // Twice as fast: the marker comes half as far from the start (start 3 s, in 3 s, t 5 s).
    run({ type: "clip.speed", payload: { clips: [a], speed: 2 } });
    expect(clipMarkerTimes(clip(a))[0]?.time).toBe(3 * SEC + SEC);
    expect(store.project.version).toBe(CURRENT_VERSION);
  });

  it("are edited, moved and removed in one undo step each", () => {
    const { store, run, clip, clips } = setup();
    const [a] = clips as [string];
    const [m, n] = [createId(), createId()];
    run({ type: "clipMarker.add", payload: { clip: a, id: m, time: 2 * SEC } });
    run({ type: "clipMarker.add", payload: { clip: a, id: n, time: SEC } });
    expect(clip(a).markers?.map((x) => x.id)).toEqual([n, m]);
    run({
      type: "clipMarker.set",
      payload: { clip: a, id: n, time: 4 * SEC, color: "red", note: "Hit" },
    });
    expect(clip(a).markers?.map((x) => x.id)).toEqual([m, n]);
    expect(clip(a).markers?.[1]).toMatchObject({ t: 6 * SEC, color: "red", note: "Hit" });
    expect(store.undoLabels[0]).toBe("Move clip marker");
    run({ type: "clipMarker.remove", payload: { clip: a, ids: [m, n] } });
    expect(clip(a).markers).toBeUndefined();
    store.undo();
    expect(clip(a).markers).toHaveLength(2);
  });

  it("refuses a marker off the clip and a repeated id", () => {
    const { store, run, clips } = setup();
    const [a] = clips as [string];
    const off = store.dispatch({
      type: "clipMarker.add",
      payload: { clip: a, id: createId(), time: 5 * SEC },
    });
    expect(off.ok ? "" : off.error.message).toMatch(/playhead on the clip/);
    const m = createId();
    run({ type: "clipMarker.add", payload: { clip: a, id: m, time: FRAME } });
    const again = store.dispatch({
      type: "clipMarker.add",
      payload: { clip: a, id: m, time: SEC },
    });
    expect(again.ok).toBe(false);
  });

  it("show only their own moment on a freeze frame", () => {
    const base = {
      start: 10 * SEC,
      duration: 2 * SEC,
      in: SEC,
      speed: 0,
      components: [],
      markers: [
        { id: createId(), t: SEC, name: "", color: "accent" as const, note: "" },
        { id: createId(), t: 2 * SEC, name: "", color: "accent" as const, note: "" },
      ],
    };
    expect(clipMarkerTimes(base).map((x) => x.time)).toEqual([10 * SEC]);
  });
});

describe("schema version 20", () => {
  it("adds empty guides to every sequence of an older project", () => {
    const project = newProject("Old") as unknown as Record<string, unknown> & {
      sequences: Record<string, unknown>[];
    };
    const old = {
      ...project,
      version: 18,
      sequences: project.sequences.map((s) => {
        const copy = { ...s };
        delete copy["guides"];
        return copy;
      }),
    };
    const before = JSON.stringify(old);
    const result = migrate(old);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.project.sequences[0]?.guides).toEqual([]);
    expect(JSON.stringify(old)).toBe(before);
  });
});

describe("beat markers", () => {
  it("are set on several clips in one step, replaced, and removed, keeping the person's own", () => {
    const { store, run, clip, clips, seq } = setup();
    const [a, b] = clips as [string, string];
    const own = createId();
    run({ type: "clipMarker.add", payload: { clip: a, id: own, time: SEC } }); // source 3 s
    const before = JSON.stringify(store.project.sequences);
    const steps = store.undoLabels.length;
    run({
      type: "clipMarker.setBeats",
      payload: {
        clips: [
          { clip: a, beats: [4 * SEC + 1, 2.5 * SEC, 2.5 * SEC] },
          { clip: b, beats: [3 * SEC] },
        ],
      },
    });
    expect(store.undoLabels).toHaveLength(steps + 1);
    expect(store.undoLabels[0]).toBe("Mark beats");
    expect(clip(a).markers?.map((m) => [m.t, isBeatMarker(m)])).toEqual([
      [2.5 * SEC, true],
      [3 * SEC, false],
      [4 * SEC + 1, true],
    ]);
    // Snap targets, and they follow the clip's speed like any clip marker.
    expect(snapTargets(seq())).toContain(0.5 * SEC);
    run({ type: "clip.speed", payload: { clips: [b], speed: 2 } });
    expect(clipMarkerTimes(clip(b))[0]?.time).toBe(0.5 * SEC);
    store.undo();
    // A beat the person moves is theirs: new beats neither remove it nor put it back.
    const moved = clip(a).markers?.[0]?.id as string;
    run({ type: "clipMarker.set", payload: { clip: a, id: moved, time: 0 } });
    run({
      type: "clipMarker.setBeats",
      payload: { clips: [{ clip: a, beats: [2.5 * SEC, 5 * SEC] }] },
    });
    expect(clip(a).markers?.map((m) => m.t)).toEqual([2 * SEC, 3 * SEC, 5 * SEC]);
    expect(migrate(JSON.parse(JSON.stringify(store.project))).ok).toBe(true);
    store.undo();
    store.undo();
    run({
      type: "clipMarker.setBeats",
      payload: {
        clips: [
          { clip: a, beats: [] },
          { clip: b, beats: [] },
        ],
      },
    });
    expect(JSON.stringify(store.project.sequences)).toBe(before);
  });

  it("are refused on a locked track", () => {
    const { store, run, clips, seq } = setup();
    const track = seq().tracks[0]?.id as string;
    run({ type: "track.set", payload: { tracks: [track], locked: true } });
    const result = store.dispatch({
      type: "clipMarker.setBeats",
      payload: { clips: [{ clip: clips[0], beats: [3 * SEC] }] },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "rejected" } });
  });
});
