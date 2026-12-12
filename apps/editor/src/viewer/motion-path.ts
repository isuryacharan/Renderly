// The motion path in the viewer (S5.4): for one selected clip whose position is keyed as a pair,
// the path its anchor follows, a dot per frame (close dots are slow, far ones fast), a square at
// each key and, on keys with spatial tangents, a handle at each tangent's end. Dragging a handle
// changes the tangent through `keyframe.set`; the key's other tangent turns with it (keeping its
// own length) unless Alt is held. Positions come from core's `valueAt`, so the drawn path is the
// motion that plays.

import {
  applyMatrix,
  flicksPerFrame,
  invertMatrix,
  valueAt,
  type Clip,
  type Key,
  type Mat3,
  type Sequence,
} from "@renderly/core";
import { followsExpression } from "../links/properties";
import type { colors } from "@renderly/ui/tokens";

type Point = { x: number; y: number };
type Picture = { x: number; y: number; width: number; height: number };
type Palette = { readonly [K in keyof (typeof colors)["dark"]]: string };
export type TangentSide = "pathIn" | "pathOut";

/** A clip's path: its joined position keys (two or more) and where the clip sits. */
export interface MotionPath {
  clip: string;
  start: number;
  duration: number;
  keys: readonly Key[];
  /** Flicks per frame of the sequence. */
  frame: number;
  /**
   * Everything above the clip's own transform at the playhead, its parents and the cameras filming
   * it (core `outerAt`), in pixels of a frame of `size`; null when there is nothing.
   */
  outer: Mat3 | null;
  size: readonly [number, number];
}

export interface TangentHit {
  index: number;
  side: TangentSide;
}

const DOT = 2;
const KEY = 7;
const HANDLE = 4;
/** At most this many line samples (and dots) are drawn for one path. */
const MOST = 4000;

/** The path of `clipId`, or null when its position is not keyed as a moving pair. */
export function motionPathOf(
  sequence: Sequence,
  clipId: string,
  outer: (clip: Clip) => Mat3 | null = () => null,
): MotionPath | null {
  let clip: Clip | undefined;
  for (const track of sequence.tracks) {
    clip = track.clips.find((c) => c.id === clipId);
    if (clip) break;
  }
  if (!clip) return null;
  const transform = clip.components.find((c) => (c as { type: string }).type === "transform") as
    { keys?: Record<string, Key[]>; separated?: string[] } | undefined;
  if (transform?.separated?.includes("position")) return null;
  // A position that follows an expression (S7.6) does not go where its keys say.
  if (followsExpression(clip, "transform", ["position"])) return null;
  const keys = transform?.keys?.["position"];
  if (!keys || keys.length < 2 || !Array.isArray(keys[0]?.v)) return null;
  return {
    clip: clip.id,
    start: clip.start,
    duration: clip.duration,
    keys,
    frame: flicksPerFrame(sequence.fps),
    outer: outer(clip),
    size: [sequence.width, sequence.height],
  };
}

/** A position (shares of the frame from its centre) on screen. */
function screenOf(path: MotionPath, v: readonly number[], p: Picture): Point {
  const { outer, size } = path;
  let [x, y] = [0.5 + (v[0] ?? 0), 0.5 + (v[1] ?? 0)];
  if (outer) {
    const at = applyMatrix(outer, x * size[0], y * size[1]);
    [x, y] = [at[0] / size[0], at[1] / size[1]];
  }
  return { x: p.x + x * p.width, y: p.y + y * p.height };
}

/** The position (as `screenOf` takes it) a screen point stands for. */
function positionFrom(path: MotionPath, point: Point, p: Picture): [number, number] {
  const { outer, size } = path;
  let [x, y] = [(point.x - p.x) / p.width, (point.y - p.y) / p.height];
  const inverse = outer && invertMatrix(outer);
  if (inverse) {
    const at = applyMatrix(inverse, x * size[0], y * size[1]);
    [x, y] = [at[0] / size[0], at[1] / size[1]];
  }
  return [x - 0.5, y - 0.5];
}

const positionAt = (path: MotionPath, t: number) => valueAt(path.keys, t) as number[];

/** Where each key's tangent handles are on screen. */
/** Every tangent handle drawn for a path, with its key, in canvas pixels. */
export function tangentHandles(
  path: MotionPath,
  p: Picture,
): { hit: TangentHit; key: Point; at: Point }[] {
  const out: { hit: TangentHit; key: Point; at: Point }[] = [];
  path.keys.forEach((k, index) => {
    const v = k.v as number[];
    const key = screenOf(path, v, p);
    for (const side of ["pathIn", "pathOut"] as const) {
      const tangent = k[side];
      if (!tangent || (tangent[0] === 0 && tangent[1] === 0)) continue;
      // A tangent only shapes a span that exists.
      if (side === "pathIn" && index === 0) continue;
      if (side === "pathOut" && index === path.keys.length - 1) continue;
      out.push({
        hit: { index, side },
        key,
        at: screenOf(path, [(v[0] ?? 0) + tangent[0], (v[1] ?? 0) + tangent[1]], p),
      });
    }
  });
  return out;
}

/** Draws the path, its frame dots, its keys and their tangent handles. */
export function drawMotionPath(
  ctx: CanvasRenderingContext2D,
  path: MotionPath,
  p: Picture,
  c: Palette,
  playhead: number,
): void {
  const first = Math.max(0, path.keys[0]?.t ?? 0);
  const last = Math.min(path.duration, path.keys[path.keys.length - 1]?.t ?? 0);
  if (last <= first) return;
  ctx.save();
  // The line, sampled finely enough to be smooth between frames.
  const samples = Math.min(MOST, Math.max(64, Math.ceil(((last - first) / path.frame) * 4)));
  ctx.beginPath();
  for (let i = 0; i <= samples; i++) {
    const q = screenOf(path, positionAt(path, first + ((last - first) * i) / samples), p);
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  }
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = c.selectionEdge;
  ctx.stroke();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = c.selection;
  ctx.stroke();
  // A dot on each frame.
  const frames = Math.floor((last - first) / path.frame);
  const stride = Math.max(1, Math.ceil(frames / MOST));
  ctx.fillStyle = c.selection;
  ctx.strokeStyle = c.selectionEdge;
  ctx.lineWidth = 1;
  for (let f = 0; f <= frames; f += stride) {
    const q = screenOf(path, positionAt(path, first + f * path.frame), p);
    ctx.beginPath();
    ctx.arc(q.x, q.y, DOT, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  // Tangents: a line from the key to a round handle.
  for (const { key, at } of tangentHandles(path, p)) {
    ctx.beginPath();
    ctx.moveTo(key.x, key.y);
    ctx.lineTo(at.x, at.y);
    ctx.strokeStyle = c.selectionEdge;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = c.selection;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(at.x, at.y, HANDLE, 0, Math.PI * 2);
    ctx.fillStyle = c.surfaceRaised;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = c.selection;
    ctx.stroke();
  }
  // Keys: squares, filled where the playhead is on one.
  const local = playhead - path.start;
  for (const k of path.keys) {
    if (k.t < 0 || k.t > path.duration) continue;
    const q = screenOf(path, k.v as number[], p);
    ctx.beginPath();
    ctx.rect(q.x - KEY / 2, q.y - KEY / 2, KEY, KEY);
    ctx.fillStyle = k.t === local ? c.selection : c.surfaceRaised;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = c.selection;
    ctx.stroke();
  }
  ctx.restore();
}

/** The tangent handle under `point`, if any. */
export function tangentAt(
  path: MotionPath,
  p: Picture,
  point: Point,
  radius: number,
): TangentHit | null {
  let best: { hit: TangentHit; d: number } | null = null;
  for (const { hit, at } of tangentHandles(path, p)) {
    const d = Math.hypot(at.x - point.x, at.y - point.y);
    if (d <= radius && (!best || d < best.d)) best = { hit, d };
  }
  return best?.hit ?? null;
}

/**
 * The `keyframe.set` payload that puts tangent `hit` at screen `point`. The other tangent of the
 * key turns to stay opposite (keeping its own length) unless `alone`.
 */
export function tangentPayload(
  path: MotionPath,
  hit: TangentHit,
  point: Point,
  p: Picture,
  alone: boolean,
): Record<string, unknown> | null {
  const key = path.keys[hit.index];
  if (!key) return null;
  const v = key.v as number[];
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  const at = positionFrom(path, point, p);
  const tangent: [number, number] = [round(at[0] - (v[0] ?? 0)), round(at[1] - (v[1] ?? 0))];
  const payload: Record<string, unknown> = {
    clip: path.clip,
    component: "transform",
    field: "position",
    time: path.start + key.t,
    [hit.side]: tangent,
  };
  const other: TangentSide = hit.side === "pathIn" ? "pathOut" : "pathIn";
  const opposite = key[other];
  const length = Math.hypot(tangent[0], tangent[1]);
  if (!alone && opposite && length > 0) {
    const reach = Math.hypot(opposite[0], opposite[1]);
    payload[other] = [round((-tangent[0] / length) * reach), round((-tangent[1] / length) * reach)];
  }
  return payload;
}
