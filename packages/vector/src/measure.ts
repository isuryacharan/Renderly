// Arc length: how long curves are, where a distance along them falls, and cutting them there.

import {
  type Contour,
  contourOf,
  type Cubic,
  cubicsOf,
  derivativeOf,
  isLine,
  pointOf,
  subCubic,
} from "./path";

/** Gauss-Legendre nodes and weights on -1..1, 8 points. */
const NODES = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const WEIGHTS = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

const speedAt = (c: Cubic, t: number) => {
  const [dx, dy] = derivativeOf(c, t);
  return Math.hypot(dx, dy);
};

function quadrature(c: Cubic, a: number, b: number): number {
  const half = (b - a) / 2;
  const mid = (a + b) / 2;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const x = half * (NODES[i] as number);
    sum += (WEIGHTS[i] as number) * (speedAt(c, mid - x) + speedAt(c, mid + x));
  }
  return sum * half;
}

/** The length of a cubic from parameter `a` to `b`, halved until halving changes nothing. */
export function cubicLength(c: Cubic, a = 0, b = 1): number {
  const refine = (from: number, to: number, whole: number, depth: number): number => {
    const mid = (from + to) / 2;
    const left = quadrature(c, from, mid);
    const right = quadrature(c, mid, to);
    if (depth === 0 || Math.abs(left + right - whole) <= 1e-8 * (1 + whole)) return left + right;
    return refine(from, mid, left, depth - 1) + refine(mid, to, right, depth - 1);
  };
  return refine(a, b, quadrature(c, a, b), 14);
}

/** The parameter `distance` along a cubic `length` long. */
export function parameterAt(c: Cubic, distance: number, length = cubicLength(c)): number {
  if (distance <= 0 || length === 0) return 0;
  if (distance >= length) return 1;
  let lo = 0;
  let hi = 1;
  let t = distance / length;
  for (let i = 0; i < 50; i++) {
    const error = cubicLength(c, 0, t) - distance;
    if (Math.abs(error) <= 1e-8 * length) break;
    if (error > 0) hi = t;
    else lo = t;
    const next = t - error / speedAt(c, t);
    t = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return t;
}

export interface Measured {
  closed: boolean;
  cubics: Cubic[];
  lengths: number[];
  length: number;
}

export function measure(contour: Contour): Measured {
  const cubics = cubicsOf(contour);
  const lengths = cubics.map((c) => cubicLength(c));
  return { closed: contour.closed, cubics, lengths, length: lengths.reduce((a, b) => a + b, 0) };
}

/** The curve and parameter at a distance (held at the ends). */
function locate(m: Measured, distance: number): { index: number; t: number } {
  let left = distance;
  for (let i = 0; i < m.cubics.length; i++) {
    const length = m.lengths[i] as number;
    if (left <= length || i === m.cubics.length - 1)
      return { index: i, t: parameterAt(m.cubics[i] as Cubic, left, length) };
    left -= length;
  }
  return { index: 0, t: 0 };
}

/**
 * The point `distance` along a contour and the way it runs there, in radians clockwise from
 * left to right. A closed contour goes round; an open one is held at its ends. Null when empty.
 */
export function pointAlong(
  m: Measured,
  distance: number,
): { x: number; y: number; angle: number } | null {
  if (m.cubics.length === 0) return null;
  const d = m.closed && m.length > 0 ? ((distance % m.length) + m.length) % m.length : distance;
  const { index, t } = locate(m, d);
  const c = m.cubics[index] as Cubic;
  const [x, y] = pointOf(c, t);
  let [dx, dy] = derivativeOf(c, t);
  if (Math.hypot(dx, dy) < 1e-9 * (1 + (m.lengths[index] as number))) {
    // A handle of no length stops the curve there: look a little further in.
    const ahead = t < 0.5 ? 1 : -1;
    const near = pointOf(c, t + ahead * 1e-4);
    [dx, dy] = [ahead * (near[0] - x), ahead * (near[1] - y)];
  }
  return { x, y, angle: Math.atan2(dy, dx) };
}

/** The curves from distance `a` to `b` (0 ≤ a ≤ b ≤ length) along a measured contour. */
function between(m: Measured, a: number, b: number): Cubic[] {
  const from = locate(m, a);
  const to = locate(m, b);
  const out: Cubic[] = [];
  for (let i = from.index; i <= to.index; i++) {
    const s = i === from.index ? from.t : 0;
    const e = i === to.index ? to.t : 1;
    if (e <= s) continue;
    const c = m.cubics[i] as Cubic;
    if (s === 0 && e === 1) out.push(c);
    else if (isLine(c)) {
      const [x0, y0] = pointOf(c, s);
      const [x1, y1] = pointOf(c, e);
      out.push([x0, y0, x0, y0, x1, y1, x1, y1]);
    } else out.push(subCubic(c, s, e));
  }
  return out;
}

/**
 * Trim paths: keeps the share from `start` to `end` of the contours' length (either order),
 * shifted by `offset` (1 is once round). `together` takes the contours as one long line, one
 * after another; otherwise each is trimmed alone. Whole contours are kept as they are.
 */
export function trim(
  contours: readonly Contour[],
  start: number,
  end: number,
  offset = 0,
  together = false,
): Contour[] {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const a = Math.min(clamp(start), clamp(end));
  const b = Math.max(clamp(start), clamp(end));
  if (b - a >= 1) return [...contours];
  if (a === b) return [];
  const from = (((a + offset) % 1) + 1) % 1;
  const to = from + (b - a);
  // The kept spans of 0..1: one, or two when it runs over the end.
  const spans: (readonly [number, number])[] = [[from, Math.min(1, to)]];
  if (to > 1) spans.push([0, to - 1]);
  const all = contours.map(measure);
  const total = all.reduce((n, m) => n + m.length, 0);
  const out: Contour[] = [];
  let before = 0;
  all.forEach((m, i) => {
    const pieces: (readonly [number, number])[] = [];
    for (const [s, e] of spans) {
      const lo = together ? Math.max(0, s * total - before) : s * m.length;
      const hi = together ? Math.min(m.length, e * total - before) : e * m.length;
      if (hi > lo) pieces.push([lo, hi]);
    }
    before += m.length;
    const [first, second] = pieces;
    if (!first || m.length === 0) return;
    if (pieces.some(([lo, hi]) => lo <= 0 && hi >= m.length)) {
      out.push(contours[i] as Contour);
      return;
    }
    // A closed contour kept over its start is one line through it.
    if (m.closed && second && second[0] === 0 && first[1] >= m.length) {
      out.push(contourOf([...between(m, ...first), ...between(m, ...second)]));
      return;
    }
    for (const piece of pieces) {
      const cubics = between(m, ...piece);
      if (cubics.length > 0) out.push(contourOf(cubics));
    }
  });
  return out;
}
