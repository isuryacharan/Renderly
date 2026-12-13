// Layout tools (S5.5): where a clip's picture sits in the frame, aligning and distributing clips
// to the frame or to each other, guides over the picture, and clip markers.
//
// A clip's box is what it shows: its own picture inside its layer (a fitted video's picture
// without its bars, a compound clip's frame, or a share the caller measured, such as a text's
// laid-out block), less its crop, placed by its transform at a timeline time, as the axis-aligned
// bounds in frame fractions from the top left, after its parents (S7.3) and the cameras above it
// (S7.4): the box on screen. Positions are fractions of the frame from its centre, so moving a box
// by d moves its position by d, mapped back through whatever is above the clip's own transform.
//
// Clip markers are stored on the clip's own source time, so they move with the clip and stay on
// the same moment of footage through trims, splits and speed changes (decision record 0035).

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { outerAt } from "./camera";
import { SetComponentFieldMany } from "./basic-commands";
import { componentDefaults } from "./components";
import { valueAt, type Key } from "./keyframes";
import { deriveId } from "./ids";
import { drivenClip } from "./links";
import { applyMatrix, invertMatrix, type Mat3 } from "./matrix";
import { Flicks, Id, MARKER_COLORS, type Clip, type Project, type Sequence } from "./schema";
import { flicksPerFrame } from "./time";
import { sourceOffset } from "./timemap";
import { clipEnd, clipTiming } from "./timeline";

export { clipMarkerTimes } from "./timeline";

/** A box in frame fractions from the frame's top left (0 to 1 across the frame). */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type ComponentLike = { type: string; keys?: Record<string, Key[]> } & Record<string, unknown>;

const componentOf = (clip: Pick<Clip, "components">, type: string) =>
  (clip.components as ComponentLike[]).find((c) => c.type === type);

/** A field of a component at clip time `local`: its key there when animated, else its value. */
function fieldAt(clip: Pick<Clip, "components">, type: string, field: string, local: number) {
  const component = componentOf(clip, type);
  const keys = component?.keys?.[field];
  if (keys && keys.length > 0) return valueAt(keys, local);
  return component?.[field] ?? componentDefaults(type)[field];
}

const num = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
const pair = (value: unknown, fallback: [number, number]): [number, number] =>
  Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number"
    ? [value[0], value[1]]
    : fallback;

/**
 * The share of the frame, per axis, a clip's own picture covers inside its layer (centred): a
 * video fitted with bars covers less than all of it; filled and stretched pictures, stickers,
 * adjustment layers and texts (unless measured) count as the whole layer.
 */
export function contentShare(
  project: Project,
  sequence: Pick<Sequence, "width" | "height">,
  clip: Clip,
): [number, number] {
  const fit = componentOf(clip, "transform")?.["fit"] ?? "fit";
  if (fit !== "fit") return [1, 1];
  let size: { width: number; height: number } | undefined;
  if (clip.media !== undefined) {
    const video = project.media.find((m) => m.id === clip.media)?.video;
    if (video)
      size =
        video.rotation % 180 === 0
          ? { width: video.width, height: video.height }
          : { width: video.height, height: video.width };
  } else if (clip.sequence !== undefined) {
    size = project.sequences.find((s) => s.id === clip.sequence);
  }
  if (!size) return [1, 1];
  const content = size.width / size.height;
  const target = sequence.width / sequence.height;
  return content > target ? [1, target / content] : [content / target, 1];
}

/**
 * The clip's box at timeline time `time` (clamped to the clip), with its picture covering
 * `share` of the frame (default: `contentShare`).
 */
export function clipBox(
  project: Project,
  sequence: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  clip: Clip,
  time: number,
  share: ContentShare = contentShare(project, sequence, clip),
): Box {
  const local = Math.min(clip.duration, Math.max(0, time - clip.start));
  const field = (type: string, name: string) => fieldAt(clip, type, name, local);
  const [px, py] = pair(field("transform", "position"), [0, 0]);
  const [sx, sy] = pair(field("transform", "scale"), [1, 1]);
  const [ax, ay] = pair(field("transform", "anchor"), [0, 0]);
  const rotation = num(field("transform", "rotation"), 0);
  const flipX = field("transform", "flipX") === true;
  const flipY = field("transform", "flipY") === true;
  const crop = (edge: string) => (componentOf(clip, "crop") ? num(field("crop", edge), 0) : 0);
  const [bw, bh, cx = 0, cy = 0] = share;
  // The picture less its crop, in layer fractions from the layer's centre; a mirrored picture
  // loses its left crop on the right.
  let x0 = cx - bw / 2 + crop("left") * bw;
  let x1 = cx + bw / 2 - crop("right") * bw;
  let y0 = cy - bh / 2 + crop("top") * bh;
  let y1 = cy + bh / 2 - crop("bottom") * bh;
  if (flipX) [x0, x1] = [-x1, -x0];
  if (flipY) [y0, y1] = [-y1, -y0];
  const { width: W, height: H } = sequence;
  const a = (rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const box: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const outer = outerAt(sequence, clip, time);
  for (const [lx, ly] of [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ] as const) {
    // As the compositor maps it: scale about the anchor, turn in pixels, then place.
    const qx = (lx - ax) * sx * W;
    const qy = (ly - ay) * sy * H;
    let x = 0.5 + px + (cos * qx - sin * qy) / W;
    let y = 0.5 + py + (sin * qx + cos * qy) / H;
    if (outer) {
      const [ox, oy] = applyMatrix(outer, x * W, y * H);
      [x, y] = [ox / W, oy / H];
    }
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

// --- align and distribute ---

export const ALIGN_EDGES = ["left", "centerX", "right", "top", "centerY", "bottom"] as const;
export type AlignEdge = (typeof ALIGN_EDGES)[number];

type DProject = Draft<Project>;

/**
 * What a clip shows as shares of the frame, when core cannot measure it: its width and height
 * (a text's laid-out block, centred on its layer), and where its centre is from the layer's when
 * that is elsewhere (what a shape paints).
 */
export type ContentShare =
  | readonly [width: number, height: number]
  | readonly [width: number, height: number, x: number, y: number];
const Share = z.number().positive();
const Shares = z.record(
  Id,
  z.union([z.tuple([Share, Share]), z.tuple([Share, Share, z.number(), z.number()])]),
);

/** The listed clips of a sequence that have a place in the picture, refused otherwise. */
function pictureClips(project: DProject, sequenceId: string, ids: readonly string[]) {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
  return {
    sequence: sequence as Sequence,
    clips: ids.map((id) => {
      for (const track of sequence.tracks) {
        const clip = track.clips.find((c) => c.id === id);
        if (!clip) continue;
        if (track.kind === "audio" || track.kind === "effect" || track.captions)
          throw new CommandError(
            "rejected",
            "Only pictures, texts, shapes and stickers have a place in the frame to line up",
            "clips",
          );
        if (track.locked) throw new CommandError("rejected", "The track is locked", "clips");
        const driven = (componentOf(clip as Clip, "transform")?.["exprs"] ?? {}) as object;
        if (Object.keys(driven).some((path) => path.startsWith("position.")))
          throw new CommandError(
            "rejected",
            "A clip's position follows an expression: remove it to line the clip up",
            "clips",
          );
        // Its box as it is drawn, a driven scale or turn (S7.6) included.
        return drivenClip<Clip>(sequence as Sequence, clip.id) ?? (clip as Clip);
      }
      throw new CommandError("not-found", `No clip ${id} in this sequence`, "clips");
    }),
  };
}

/**
 * The change of a clip's own position that moves it by (dx, dy) on screen (frame fractions), under
 * everything above its transform (`outer`, camera.ts `outerAt`). Null when the outer placement is
 * scaled to nothing.
 */
export function ownDelta(
  outer: Mat3 | null,
  [dx, dy]: readonly [number, number],
  width: number,
  height: number,
): [number, number] | null {
  if (!outer) return [dx, dy];
  const inverse = invertMatrix(outer);
  if (!inverse) return null;
  const [ox, oy] = applyMatrix(inverse, 0, 0);
  const [x, y] = applyMatrix(inverse, dx * width, dy * height);
  return [(x - ox) / width, (y - oy) / height];
}

/** Moves each clip by its (dx, dy) at `time`, through `component.setMany` (keys at `time`). */
function moveBy(
  project: DProject,
  sequence: Sequence,
  clips: readonly Clip[],
  deltas: readonly [number, number][],
  time: number,
): void {
  const values = clips.map((clip, i) => {
    const local = Math.min(clip.duration, Math.max(0, time - clip.start));
    const [x, y] = pair(fieldAt(clip, "transform", "position", local), [0, 0]);
    const [dx, dy] = ownDelta(
      outerAt(sequence, clip, time),
      deltas[i] ?? [0, 0],
      sequence.width,
      sequence.height,
    ) ?? [0, 0];
    return [x + dx, y + dy];
  });
  SetComponentFieldMany.apply(project, {
    clips: clips.map((c) => c.id),
    component: "transform",
    field: "position",
    values,
    time,
  });
}

const edgeLabels: Record<AlignEdge, string> = {
  left: "Align left edges",
  centerX: "Align centres across",
  right: "Align right edges",
  top: "Align top edges",
  centerY: "Align centres down",
  bottom: "Align bottom edges",
};

/**
 * Lines the clips' boxes up at `time`: their left edges, centres or right edges (or top,
 * middle, bottom) to the frame's, or to the box around all of them ("selection", two or more
 * clips). One undo step; an animated position is keyed at `time`.
 */
export const AlignClips = defineCommand({
  type: "layout.align",
  payload: z.strictObject({
    sequence: Id,
    clips: z.array(Id).min(1),
    edge: z.enum(ALIGN_EDGES),
    to: z.enum(["frame", "selection"]),
    time: Flicks,
    shares: Shares.optional(),
  }),
  label: ({ edge, to }) => `${edgeLabels[edge]}${to === "frame" ? " to the frame" : ""}`,
  apply: (project, { sequence: id, clips: ids, edge, to, time, shares }) => {
    const { sequence, clips } = pictureClips(project, id, ids);
    if (to === "selection" && clips.length < 2)
      throw new CommandError("rejected", "Select two or more clips to line them up", "clips");
    const boxes = clips.map((clip) =>
      clipBox(project as Project, sequence, clip, time, shares?.[clip.id]),
    );
    const vertical = edge === "top" || edge === "centerY" || edge === "bottom";
    const start = (b: Box) => (vertical ? b.top : b.left);
    const end = (b: Box) => (vertical ? b.bottom : b.right);
    const at = (b: Box) =>
      edge === "left" || edge === "top"
        ? start(b)
        : edge === "right" || edge === "bottom"
          ? end(b)
          : (start(b) + end(b)) / 2;
    const around =
      to === "frame"
        ? { left: 0, top: 0, right: 1, bottom: 1 }
        : boxes.reduce((u, b) => ({
            left: Math.min(u.left, b.left),
            top: Math.min(u.top, b.top),
            right: Math.max(u.right, b.right),
            bottom: Math.max(u.bottom, b.bottom),
          }));
    const target = at(around);
    moveBy(
      project,
      sequence,
      clips,
      boxes.map((b) => (vertical ? [0, target - at(b)] : [target - at(b), 0])),
      time,
    );
  },
});

/**
 * Spaces the clips' boxes evenly at `time` along an axis. To the selection (three or more
 * clips): the first and last stay and the gaps between neighbours become equal. To the frame:
 * equal gaps between neighbours and to the frame's edges. One undo step.
 */
export const DistributeClips = defineCommand({
  type: "layout.distribute",
  payload: z.strictObject({
    sequence: Id,
    clips: z.array(Id).min(1),
    axis: z.enum(["x", "y"]),
    to: z.enum(["frame", "selection"]),
    time: Flicks,
    shares: Shares.optional(),
  }),
  label: ({ axis, to }) =>
    `${axis === "x" ? "Space evenly across" : "Space evenly down"}${to === "frame" ? " the frame" : ""}`,
  apply: (project, { sequence: id, clips: ids, axis, to, time, shares }) => {
    const { sequence, clips } = pictureClips(project, id, ids);
    if (to === "selection" && clips.length < 3)
      throw new CommandError("rejected", "Select three or more clips to space them", "clips");
    const boxes = clips.map((clip) =>
      clipBox(project as Project, sequence, clip, time, shares?.[clip.id]),
    );
    const start = (b: Box) => (axis === "x" ? b.left : b.top);
    const size = (b: Box) => (axis === "x" ? b.right - b.left : b.bottom - b.top);
    // Neighbours in order along the axis (by centre; equal centres keep the listed order).
    const order = boxes
      .map((b, i) => ({ i, centre: start(b) + size(b) / 2 }))
      .sort((a, b) => a.centre - b.centre || a.i - b.i)
      .map((o) => o.i);
    const total = boxes.reduce((sum, b) => sum + size(b), 0);
    const deltas: [number, number][] = boxes.map(() => [0, 0]);
    let from: number;
    let gap: number;
    if (to === "frame") {
      gap = (1 - total) / (boxes.length + 1);
      from = gap;
    } else {
      const first = boxes[order[0] as number] as Box;
      const last = boxes[order[order.length - 1] as number] as Box;
      from = start(first);
      gap = (start(last) + size(last) - from - total) / (boxes.length - 1);
    }
    let cursor = from;
    for (const i of order) {
      const b = boxes[i] as Box;
      const d = cursor - start(b);
      deltas[i] = axis === "x" ? [d, 0] : [0, d];
      cursor += size(b) + gap;
    }
    moveBy(project, sequence, clips, deltas, time);
  },
});

// --- guides ---

function findSequence(project: DProject, id: string) {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
  return sequence;
}

const At = z.number().min(0).max(1);

/** Adds a guide over the picture (`at`: a fraction of the frame's width or height). */
export const AddGuide = defineCommand({
  type: "guide.add",
  payload: z.strictObject({ sequence: Id, id: Id, axis: z.enum(["x", "y"]), at: At }),
  label: () => "Add guide",
  apply: (project, { sequence, id, axis, at }) => {
    findSequence(project, sequence).guides.push({ id, axis, at });
  },
});

export const MoveGuide = defineCommand({
  type: "guide.move",
  payload: z.strictObject({ sequence: Id, id: Id, at: At }),
  label: () => "Move guide",
  apply: (project, { sequence, id, at }) => {
    const guide = findSequence(project, sequence).guides.find((g) => g.id === id);
    if (!guide) throw new CommandError("not-found", `No guide ${id}`, "id");
    guide.at = at;
  },
});

/** Removes guides; every one of them clears the guides. */
export const RemoveGuides = defineCommand({
  type: "guide.remove",
  payload: z.strictObject({ sequence: Id, ids: z.array(Id).min(1) }),
  label: ({ ids }) => (ids.length > 1 ? `Remove ${ids.length} guides` : "Remove guide"),
  apply: (project, { sequence: id, ids }) => {
    const sequence = findSequence(project, id);
    for (const guide of ids)
      if (!sequence.guides.some((g) => g.id === guide))
        throw new CommandError("not-found", `No guide ${guide}`, "ids");
    sequence.guides = sequence.guides.filter((g) => !ids.includes(g.id));
  },
});

// --- clip markers ---

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clip");
}

/**
 * The source time a clip shows at timeline time `time`, on the sequence's frame grid and inside
 * the clip; refused outside it.
 */
function sourceTimeAt(sequence: Pick<Sequence, "fps">, clip: Clip, time: number): number {
  const frame = flicksPerFrame(sequence.fps);
  const snapped = Math.round(time / frame) * frame;
  if (snapped < clip.start || snapped >= clipEnd(clip))
    throw new CommandError("rejected", "Put the playhead on the clip", "time");
  return clip.in + Math.round(sourceOffset(clipTiming(clip), snapped - clip.start));
}

function insertSorted(markers: Clip["markers"] & object, marker: (Clip["markers"] & object)[0]) {
  const at = markers.findIndex((m) => m.t > marker.t);
  markers.splice(at < 0 ? markers.length : at, 0, marker);
}

/** Adds a marker to a clip at timeline time `time` (kept on the clip's source time there). */
export const AddClipMarker = defineCommand({
  type: "clipMarker.add",
  payload: z.strictObject({
    clip: Id,
    id: Id,
    time: Flicks,
    name: z.string().default(""),
    color: z.enum(MARKER_COLORS).default("accent"),
    note: z.string().default(""),
  }),
  label: () => "Add clip marker",
  apply: (project, { clip: clipId, id, time, name, color, note }) => {
    const { sequence, clip } = locate(project, clipId);
    const t = sourceTimeAt(sequence, clip as Clip, time);
    const markers = (clip.markers ??= []);
    if (markers.some((m) => m.id === id))
      throw new CommandError("rejected", "The clip already has a marker with this id", "id");
    insertSorted(markers, { id, t, name, color, note });
  },
});

/**
 * Changes a clip marker's name, colour or note, or moves it to timeline time `time` (inside the
 * clip); fields left out keep their value.
 */
export const SetClipMarker = defineCommand({
  type: "clipMarker.set",
  payload: z
    .strictObject({
      clip: Id,
      id: Id,
      time: Flicks.optional(),
      name: z.string().optional(),
      color: z.enum(MARKER_COLORS).optional(),
      note: z.string().optional(),
    })
    .refine((p) => Object.keys(p).length > 2, "sets nothing"),
  label: ({ time }) => (time !== undefined ? "Move clip marker" : "Edit clip marker"),
  apply: (project, { clip: clipId, id, time, name, color, note }) => {
    const { sequence, clip } = locate(project, clipId);
    const markers = clip.markers ?? [];
    const marker = markers.find((m) => m.id === id);
    if (!marker) throw new CommandError("not-found", `No marker ${id} on the clip`, "id");
    if (name !== undefined) marker.name = name;
    if (color !== undefined) marker.color = color;
    if (note !== undefined) marker.note = note;
    if (time !== undefined) {
      marker.t = sourceTimeAt(sequence, clip as Clip, time);
      markers.splice(markers.indexOf(marker), 1);
      insertSorted(markers, marker);
    }
  },
});

export const RemoveClipMarkers = defineCommand({
  type: "clipMarker.remove",
  payload: z.strictObject({ clip: Id, ids: z.array(Id).min(1) }),
  label: ({ ids }) => (ids.length > 1 ? `Remove ${ids.length} clip markers` : "Remove clip marker"),
  apply: (project, { clip: clipId, ids }) => {
    const { clip } = locate(project, clipId);
    for (const id of ids)
      if (!clip.markers?.some((m) => m.id === id))
        throw new CommandError("not-found", `No marker ${id} on the clip`, "ids");
    const left = (clip.markers ?? []).filter((m) => !ids.includes(m.id));
    if (left.length > 0) clip.markers = left;
    else delete clip.markers;
  },
});

// --- beats (S8.4, decision 0050) ---

type ClipMarker = NonNullable<Clip["markers"]>[number];

export const beatMarkerId = (t: number) => deriveId(`beat@${t}`);
const beatMarkers = new WeakMap<object, boolean>();

/**
 * Whether beat detection made this marker and nobody moved it since: its id is worked out from
 * its time, so nothing more has to be stored. A beat marker the person moves becomes their own.
 */
export function isBeatMarker(marker: ClipMarker): boolean {
  let is = beatMarkers.get(marker);
  if (is === undefined) beatMarkers.set(marker, (is = marker.id === beatMarkerId(marker.t)));
  return is;
}

/**
 * Puts clips' beat markers at the given source times, in one step: earlier beat markers go,
 * markers the person made or moved stay. An empty list only removes.
 */
export const SetClipBeats = defineCommand({
  type: "clipMarker.setBeats",
  payload: z.strictObject({
    clips: z.array(z.strictObject({ clip: Id, beats: z.array(Flicks).max(50_000) })).min(1),
  }),
  label: ({ clips }) => (clips.some((c) => c.beats.length > 0) ? "Mark beats" : "Remove beats"),
  apply: (project, { clips }) => {
    for (const { clip: id, beats } of clips) {
      const { track, clip } = locate(project, id);
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      const kept = (clip.markers ?? []).filter((m) => m.id !== beatMarkerId(m.t));
      const taken = new Set(kept.map((m) => m.id));
      const markers = [...kept];
      for (const t of new Set(beats)) {
        const marker = beatMarkerId(t);
        // The person moved the marker of this beat: it stays where they put it.
        if (taken.has(marker)) continue;
        markers.push({ id: marker, t, name: "", color: "accent", note: "" });
      }
      markers.sort((a, b) => a.t - b.t);
      if (markers.length > 0) clip.markers = markers;
      else delete clip.markers;
    }
  },
});
