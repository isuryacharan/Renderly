// Motion paths (S5.4): a pair's keys may carry spatial tangents, so the value moves along a cubic
// in space instead of a straight line. Pure; used by the evaluator (preview and export alike),
// `insertKey` and the viewer's path drawing.
//
// A span from key A to key B with `A.pathOut` or `B.pathIn` is the cubic
//   P0 = A.v, P1 = A.v + A.pathOut, P2 = B.v + B.pathIn, P3 = B.v
// (a missing tangent is [0, 0]). The span's ease still gives a progress p (0..1, overshoot
// allowed); the value is the point at arc length p × L along the cubic. Arc length is measured in
// the value's own units (for position, shares of the frame's width and height), so a key edit
// needs nothing but the keys and a sequence resize does not retime the motion. It comes from a
// table of `PATH_STEPS` equal steps in the curve's parameter, interpolated linearly: fixed, so
// every host computes the same value.
// Spans with no tangents keep the old straight `mix`, bit for bit.

import type { Key, KeyValue } from "./keyframes";

export type Tangent = [number, number];

/**
 * Steps of the arc-length table of one span. The table's error falls with the square of the step:
 * at 1024 an insert on the path moves the motion by under 1e-6 of the frame.
 */
export const PATH_STEPS = 1024;

type Point = [number, number];

const pointOf = (v: KeyValue): Point => (Array.isArray(v) ? [v[0] ?? 0, v[1] ?? 0] : [v, 0]);

/** Whether the span from `a` to `b` follows a cubic in space. */
export const isCurvedSpan = (a: Key | undefined, b: Key | undefined): boolean =>
  !!a && !!b && (tangentNonZero(a.pathOut) || tangentNonZero(b.pathIn));

const tangentNonZero = (t: Tangent | undefined) => !!t && (t[0] !== 0 || t[1] !== 0);

/** Whether any span of `keys` is curved in space. */
export function hasCurvedPath(keys: readonly Key[]): boolean {
  for (let i = 0; i + 1 < keys.length; i++) if (isCurvedSpan(keys[i], keys[i + 1])) return true;
  return false;
}

/** The span's four control points. */
export function spanControls(a: Key, b: Key): [Point, Point, Point, Point] {
  const p0 = pointOf(a.v);
  const p3 = pointOf(b.v);
  const out = a.pathOut ?? [0, 0];
  const into = b.pathIn ?? [0, 0];
  return [p0, [p0[0] + out[0], p0[1] + out[1]], [p3[0] + into[0], p3[1] + into[1]], p3];
}

/** The cubic's point at parameter `u` (any real u: outside 0..1 it extends the polynomial). */
export function bezierPoint(c: readonly Point[], u: number): Point {
  const [p0, p1, p2, p3] = c as [Point, Point, Point, Point];
  const w = 1 - u;
  const b0 = w * w * w;
  const b1 = 3 * w * w * u;
  const b2 = 3 * w * u * u;
  const b3 = u * u * u;
  return [
    b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
    b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
  ];
}

/** The cubic's derivative at `u`. */
export function bezierTangent(c: readonly Point[], u: number): Point {
  const [p0, p1, p2, p3] = c as [Point, Point, Point, Point];
  const w = 1 - u;
  const d = (i: 0 | 1) =>
    3 * w * w * (p1[i] - p0[i]) + 6 * w * u * (p2[i] - p1[i]) + 3 * u * u * (p3[i] - p2[i]);
  return [d(0), d(1)];
}

/** Cumulative lengths at each step of `u` (PATH_STEPS + 1 entries, first 0). */
function lengthTable(c: readonly Point[]): Float64Array {
  const table = new Float64Array(PATH_STEPS + 1);
  let previous = bezierPoint(c, 0);
  let total = 0;
  for (let i = 1; i <= PATH_STEPS; i++) {
    const point = bezierPoint(c, i / PATH_STEPS);
    total += Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    table[i] = total;
    previous = point;
  }
  return table;
}

/** The last tables made, with their controls: layers ask for the same spans frame after frame. */
const recent: { c: readonly Point[]; table: Float64Array }[] = [];
const RECENT = 16;

const sameControls = (a: readonly Point[], b: readonly Point[]) =>
  a.every((p, i) => p[0] === b[i]?.[0] && p[1] === b[i]?.[1]);

/** The span's length table, made once while its controls stay the same. */
function tableOf(c: readonly Point[]): Float64Array {
  for (const entry of recent) if (sameControls(entry.c, c)) return entry.table;
  const table = lengthTable(c);
  recent.unshift({ c: c.map((p) => [p[0], p[1]] as Point), table });
  if (recent.length > RECENT) recent.pop();
  return table;
}

/** The curve parameter at arc-length share `p` of the span, through the table (p clamped to 0..1). */
export function parameterAt(c: readonly Point[], p: number): number {
  const table = tableOf(c);
  const total = table[PATH_STEPS] as number;
  if (!(total > 0)) return Math.min(1, Math.max(0, p));
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const target = p * total;
  let lo = 0;
  let hi = PATH_STEPS;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((table[mid] as number) <= target) lo = mid;
    else hi = mid;
  }
  const a = table[lo] as number;
  const b = table[hi] as number;
  return (lo + (b > a ? (target - a) / (b - a) : 0)) / PATH_STEPS;
}

/** A unit vector along the curve at its start (end = false) or end, or null for a point. */
function endDirection(c: readonly Point[], end: boolean): Point | null {
  const [p0, p1, p2, p3] = c as [Point, Point, Point, Point];
  const candidates: [Point, Point][] = end
    ? [
        [p2, p3],
        [p1, p3],
        [p0, p3],
      ]
    : [
        [p0, p1],
        [p0, p2],
        [p0, p3],
      ];
  for (const [from, to] of candidates) {
    const d: Point = [to[0] - from[0], to[1] - from[1]];
    const length = Math.hypot(d[0], d[1]);
    if (length > 0) return [d[0] / length, d[1] / length];
  }
  return null;
}

/**
 * The point at arc-length share `p` of the span from `a` to `b`. An ease that overshoots (p
 * outside 0..1) carries on in a straight line along the curve's end direction, by the same
 * share of its length.
 */
export function pathPoint(a: Key, b: Key, p: number): Point {
  const c = spanControls(a, b);
  if (p >= 0 && p <= 1) return bezierPoint(c, parameterAt(c, p));
  const end = p > 1;
  const from = end ? c[3] : c[0];
  const direction = endDirection(c, end);
  if (!direction) return [from[0], from[1]];
  const total = tableOf(c)[PATH_STEPS] as number;
  const beyond = (end ? p - 1 : p) * total;
  return [from[0] + direction[0] * beyond, from[1] + direction[1] * beyond];
}

/**
 * Splits the curved span from `left` to `right` at arc-length share `p`, writing the tangents of
 * both new spans onto `left`, `added` and `right` (de Casteljau at the matching parameter), so
 * the path keeps its shape. The added key's value must be the point there.
 */
export function splitPath(left: Key, added: Key, right: Key, p: number): void {
  const c = spanControls(left, right);
  const u = parameterAt(c, p);
  const lerp = (x: Point, y: Point): Point => [x[0] + (y[0] - x[0]) * u, x[1] + (y[1] - x[1]) * u];
  const [p0, p1, p2, p3] = c;
  const ab = lerp(p0, p1);
  const bc = lerp(p1, p2);
  const cd = lerp(p2, p3);
  const abc = lerp(ab, bc);
  const bcd = lerp(bc, cd);
  const m = lerp(abc, bcd);
  const minus = (x: Point, y: Point): Tangent => [x[0] - y[0], x[1] - y[1]];
  left.pathOut = minus(ab, p0);
  added.pathIn = minus(abc, m);
  added.pathOut = minus(bcd, m);
  right.pathIn = minus(cd, p3);
}

/**
 * Catmull-Rom tangents through every key: each key's tangents point along the line from the key
 * before it to the key after it, a third of the way to each neighbour, so the path passes through
 * the keys smoothly. End keys get a tangent towards their one neighbour. Returns new keys.
 */
export function smoothPath(keys: readonly Key[]): Key[] {
  const out = keys.map((k) => ({ ...k }));
  for (let i = 0; i < out.length; i++) {
    const key = out[i] as Key;
    const here = pointOf(key.v);
    const before = out[i - 1] ? pointOf((out[i - 1] as Key).v) : here;
    const after = out[i + 1] ? pointOf((out[i + 1] as Key).v) : here;
    const direction: Point = [(after[0] - before[0]) / 2, (after[1] - before[1]) / 2];
    const third = (neighbour: Point): number =>
      Math.hypot(neighbour[0] - here[0], neighbour[1] - here[1]) / 3;
    const length = Math.hypot(direction[0], direction[1]);
    const scaled = (reach: number): Tangent =>
      length > 0 ? [(direction[0] / length) * reach, (direction[1] / length) * reach] : [0, 0];
    if (out[i + 1]) key.pathOut = scaled(third(after));
    else delete key.pathOut;
    if (out[i - 1]) {
      const back = scaled(third(before));
      key.pathIn = [-back[0], -back[1]];
    } else delete key.pathIn;
  }
  return out;
}

/**
 * The direction the value moves along its path in span `i` at progress `p` (from `progressAt`),
 * in value units and not scaled by speed: an ease that slows to a stop still points along the
 * path. `i` of −1 (before the first key) takes the first span's start; the last key's index (after
 * it) the last span's end. A span whose keys coincide takes the nearest span with a direction.
 * Null when no span has one.
 */
export function pathDirection(keys: readonly Key[], i: number, p: number): Point | null {
  if (keys.length < 2) return null;
  const directionOf = (j: number, at: number): Point | null => {
    const a = keys[j] as Key;
    const b = keys[j + 1] as Key;
    const c = spanControls(a, b);
    let d: Point;
    if (isCurvedSpan(a, b)) {
      d = bezierTangent(c, parameterAt(c, Math.min(1, Math.max(0, at))));
      // At an end whose tangent is zero the curve still leaves towards the far control point.
      if (d[0] === 0 && d[1] === 0)
        d =
          at < 0.5
            ? [c[2][0] - c[0][0], c[2][1] - c[0][1]]
            : [c[3][0] - c[1][0], c[3][1] - c[1][1]];
    } else d = [c[3][0] - c[0][0], c[3][1] - c[0][1]];
    return d[0] === 0 && d[1] === 0 ? null : d;
  };
  const last = keys.length - 2;
  const span = i < 0 ? 0 : Math.min(i, last);
  const at = i < 0 ? 0 : i > last ? 1 : p;
  const here = directionOf(span, at);
  if (here) return here;
  for (let k = 1; k <= last; k++) {
    if (span - k >= 0) {
      const d = directionOf(span - k, 1);
      if (d) return d;
    }
    if (span + k <= last) {
      const d = directionOf(span + k, 0);
      if (d) return d;
    }
  }
  return null;
}
