// Shapes as the rasteriser takes them (S10.1, decision 0057). Pure: no GPU. The GPU
// (shape-runtime.ts) and the CPU reference (reference.ts) draw the same `ShapeScene`, so they
// check each other's drawing, not the geometry (that is @renderly/vector, with its own tests).
//
// A paint is the outline it fills, as straight edges in frame pixels, with a rule and a colour or
// a gradient. Each edge adds, to every pixel of its columns, the signed area of the pixel below
// it; the sum over a closed outline is the winding number times the part of the pixel covered.
// Nothing depends on the size an outline was first drawn at: zooming in makes new edges.

import { type Affine, apply, type FillRule, invertAffine, type Polyline } from "@renderly/vector";
import type { PixelRect } from "./gpu";
import type { Size } from "./layout";
import { gradientRamp, parseColour, RAMP_SIZE } from "./text-scene";

export interface ShapePaint {
  /** The whole pixels of the frame it can touch: x0, y0, x1, y1. */
  rect: PixelRect;
  /** x0, y0, x1, y1 per edge, in pixels from `rect`'s corner, cut to `rect`. */
  edges: Float32Array;
  rule: FillRule;
  /** Premultiplied, without `opacity`; unused with a gradient. */
  color: readonly [number, number, number, number];
  gradient: ShapeGradient | null;
  opacity: number;
}

export interface ShapeGradient {
  /** 1 linear: t is x; 2 radial: t is 0 at (focal, 0) and 1 on the circle of radius 1. */
  kind: 1 | 2;
  /** Frame pixels → the gradient's own space. */
  matrix: Affine;
  focal: number;
  /** Its row of `ShapeScene.ramps`. */
  row: number;
}

export interface ShapeScene {
  /** Bottom first. */
  paints: ShapePaint[];
  /** `rows` rows of RAMP_SIZE premultiplied RGBA. */
  ramps: Float32Array;
  rows: number;
}

/** What to paint an outline with: a colour, or a gradient between two points of its own space. */
export type Ink =
  | { kind: "solid"; color: string }
  | {
      kind: "linear" | "radial";
      stops: readonly { at: number; color: string }[];
      /** A linear gradient's ends; a radial one's centre and a point on its edge. */
      start: readonly [number, number];
      end: readonly [number, number];
      /** Radial: how far its bright point is from the centre (share of the radius, -1..1)... */
      highlight?: number;
      /** ...and which way, in degrees from the line start to end. */
      highlightAngle?: number;
    };

/** The edges of the paint being made, four numbers each, reused from one paint to the next. */
let scratch = new Float32Array(4096);
let used = 0;

/**
 * Room for paints' edges: each takes the next part of it, and a full one is left to the paints
 * that hold it. One buffer for thousands of paints instead of one each: hundreds of small typed
 * arrays a frame made the collector stop playback for longer than a frame.
 */
let pool = new Float32Array(0);
let taken = 0;
const POOL = 1 << 19;

function pooled(edges: Float32Array, length: number): Float32Array {
  if (length > POOL / 4) return edges.slice(0, length);
  if (taken + length > pool.length) [pool, taken] = [new Float32Array(POOL), 0];
  const out = pool.subarray(taken, taken + length);
  out.set(edges.subarray(0, length));
  taken += length;
  return out;
}

/** The points of the paint being made, placed in the frame: x, y pairs, reused as `scratch` is. */
let placed = new Float64Array(4096);

/** Keeps an edge, unless it is straight up or down (it covers nothing). */
function keep(x0: number, y0: number, x1: number, y1: number): void {
  if (used + 4 > scratch.length) {
    const grown = new Float32Array(scratch.length * 2);
    grown.set(scratch);
    scratch = grown;
  }
  scratch[used] = x0;
  scratch[used + 1] = y0;
  scratch[used + 2] = x1;
  scratch[used + 3] = y1;
  // Compared as 32-bit floats, as both renderers see them.
  if (scratch[used] !== scratch[used + 2]) used += 4;
}

/** Keeps the part of an edge inside `w` × `h`: what is above it becomes its top edge. */
function cutEdge(x0: number, y0: number, x1: number, y1: number, w: number, h: number): void {
  if (x0 === x1 || (y0 >= h && y1 >= h)) return;
  const slope = (y1 - y0) / (x1 - x0);
  const cutX = (x: number) => Math.min(w, Math.max(0, x));
  const [ax, bx] = [cutX(x0), cutX(x1)];
  if (ax === bx) return;
  const ay = ax === x0 ? y0 : y0 + (ax - x0) * slope;
  const by = bx === x1 ? y1 : y0 + (bx - x0) * slope;
  // Where it crosses the top and the bottom, in the order it meets them.
  const cuts = [0, 1];
  for (const y of [0, h]) {
    const t = (y - ay) / (by - ay);
    if (t > 0 && t < 1) cuts.push(t);
  }
  cuts.sort((a, b) => a - b);
  let [px, py] = [ax, ay];
  for (let i = 1; i < cuts.length; i++) {
    const t = cuts[i] as number;
    const last = i === cuts.length - 1;
    const x = last ? bx : ax + (bx - ax) * t;
    const y = last ? by : ay + (by - ay) * t;
    const middle = (py + y) / 2;
    if (middle <= 0) keep(px, 0, x, 0);
    else if (middle < h) keep(px, Math.max(0, py), x, Math.max(0, y));
    [px, py] = [x, y];
  }
}

/** The ramps of a scene without gradients: one clear row, only read. */
const NO_RAMPS = new Float32Array(RAMP_SIZE * 4);

/** The premultiplied ramps of a scene's gradients, one row for each list of stops. */
export class Ramps {
  private readonly rows: Float32Array[] = [];

  row(stops: readonly { at: number; color: string }[]): number {
    this.rows.push(gradientRamp(stops));
    return this.rows.length - 1;
  }

  /** At least one row, so there is always a texture to bind. */
  finish(): { ramps: Float32Array; rows: number } {
    const rows = this.rows.length;
    if (rows === 0) return { ramps: NO_RAMPS, rows: 1 };
    const ramps = new Float32Array(rows * RAMP_SIZE * 4);
    this.rows.forEach((row, i) => ramps.set(row, i * RAMP_SIZE * 4));
    return { ramps, rows };
  }
}

function gradientOf(ink: Exclude<Ink, { kind: "solid" }>, m: Affine, ramps: Ramps) {
  const [sx, sy] = ink.start;
  const [dx, dy] = [ink.end[0] - sx, ink.end[1] - sy];
  const turn = ink.kind === "radial" ? ((ink.highlightAngle ?? 0) * Math.PI) / 180 : 0;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  // Its own space → the outline's: (0, 0) is the start, (1, 0) the end (turned by the angle).
  const own: Affine = [c * dx - s * dy, s * dx + c * dy, -s * dx - c * dy, c * dx - s * dy, sx, sy];
  const place: Affine = [
    m[0] * own[0] + m[2] * own[1],
    m[1] * own[0] + m[3] * own[1],
    m[0] * own[2] + m[2] * own[3],
    m[1] * own[2] + m[3] * own[3],
    ...apply(m, sx, sy),
  ];
  const matrix = invertAffine(place);
  const row = ramps.row(ink.stops);
  const radial = ink.kind === "radial";
  // A gradient of no length is its last colour everywhere (as the web platform has it).
  return {
    kind: radial ? 2 : 1,
    matrix: matrix ?? [0, 0, 0, 0, 1, 0],
    focal: radial && matrix ? Math.min(0.99, Math.max(-0.99, ink.highlight ?? 0)) : 0,
    row,
  } satisfies ShapeGradient;
}

/**
 * Outlines placed in the frame by `m` and filled with one ink, or null when nothing of them is in
 * the frame. The ink is placed with the outlines.
 */
export function shapePaint(
  outlines: readonly Polyline[],
  m: Affine,
  rule: FillRule,
  ink: Ink,
  opacity: number,
  size: Size,
  ramps: Ramps,
): ShapePaint | null {
  if (!(opacity > 0)) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let total = 0;
  for (const { points } of outlines) total += points.length;
  if (total > placed.length) placed = new Float64Array(total * 2);
  // Scalars and reused memory: this runs for every point of every shape that changes in a frame.
  const at = placed;
  const [a, b, c, d, e, f] = m;
  let o = 0;
  for (const { points } of outlines) {
    const n = points.length;
    for (let i = 0; i < n; i += 2) {
      const px = points[i] as number;
      const py = points[i + 1] as number;
      const x = a * px + c * py + e;
      const y = b * px + d * py + f;
      at[o++] = x;
      at[o++] = y;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  const rect: PixelRect = [
    Math.max(0, Math.floor(x0)),
    Math.max(0, Math.floor(y0)),
    Math.min(size.width, Math.ceil(x1)),
    Math.min(size.height, Math.ceil(y1)),
  ];
  const [w, h] = [rect[2] - rect[0], rect[3] - rect[1]];
  // Also false for outlines that are not finite.
  if (!(w > 0 && h > 0)) return null;
  used = 0;
  // Nothing to cut when the frame holds all of it.
  const whole = x0 >= 0 && y0 >= 0 && x1 <= size.width && y1 <= size.height;
  // A point makes at most one edge, so there is room for them all.
  if (whole && total * 2 > scratch.length) scratch = new Float32Array(total * 4);
  const [left, top] = rect;
  const edges = scratch;
  let end = 0;
  let count = 0;
  for (const { points } of outlines) {
    const n = points.length;
    const from = end;
    end += n;
    if (n < 6) continue;
    if (!whole) {
      let px = (at[end - 2] as number) - left;
      let py = (at[end - 1] as number) - top;
      for (let i = from; i < end; i += 2) {
        const x = (at[i] as number) - left;
        const y = (at[i + 1] as number) - top;
        cutEdge(px, py, x, y, w, h);
        px = x;
        py = y;
      }
      continue;
    }
    // `keep`, written out: compared as 32-bit floats, as both renderers see them.
    let px = Math.fround((at[end - 2] as number) - left);
    let py = Math.fround((at[end - 1] as number) - top);
    for (let i = from; i < end; i += 2) {
      const x = Math.fround((at[i] as number) - left);
      const y = Math.fround((at[i + 1] as number) - top);
      if (x !== px) {
        edges[count] = px;
        edges[count + 1] = py;
        edges[count + 2] = x;
        edges[count + 3] = y;
        count += 4;
      }
      px = x;
      py = y;
    }
  }
  if (whole) used = count;
  if (used === 0) return null;
  let color: ShapePaint["color"] = [0, 0, 0, 0];
  if (ink.kind === "solid") {
    const [r, g, b, a] = parseColour(ink.color);
    if (a === 0) return null;
    color = [r * a, g * a, b * a, a];
  }
  return {
    rect,
    edges: pooled(scratch, used),
    rule,
    color,
    gradient: ink.kind === "solid" ? null : gradientOf(ink, m, ramps),
    opacity,
  };
}

/** Where a gradient is at a point of the frame: 0 its start, 1 its end (not clamped). */
export function gradientAt(g: ShapeGradient, x: number, y: number): number {
  const [u, v] = apply(g.matrix, x, y);
  if (g.kind === 1) return u;
  const dx = u - g.focal;
  const along = dx * g.focal;
  const room = 1 - g.focal * g.focal;
  return (along + Math.sqrt(along * along + (dx * dx + v * v) * room)) / room;
}

/** The part of the frame a scene's paints can touch, or null. */
export function sceneRect(scene: ShapeScene): PixelRect | null {
  let box: PixelRect | null = null;
  for (const { rect: r } of scene.paints)
    box = box
      ? [
          Math.min(box[0], r[0]),
          Math.min(box[1], r[1]),
          Math.max(box[2], r[2]),
          Math.max(box[3], r[3]),
        ]
      : r;
  return box;
}
