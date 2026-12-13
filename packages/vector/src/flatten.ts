// Curves to straight lines. The error bound: a cubic cut into n equal parameter steps lies within
// 6 d / (8 n²) of its chords, where d is the larger second difference of its control points.

import { type Contour, type Cubic, cubicsOf, isLine, pointOf } from "./path";

/** A run of straight lines: x, y pairs. A closed one goes back to its first point. */
export interface Polyline {
  closed: boolean;
  points: number[];
}

/** The most lines one curve becomes, whatever its size. */
const MAX_STEPS = 1024;

const angleBetween = (ax: number, ay: number, bx: number, by: number) =>
  (ax === 0 && ay === 0) || (bx === 0 && by === 0)
    ? 0
    : Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));

/**
 * How many equal steps keep a cubic within `tolerance` of its chords, and (with `maxTurn`, in
 * radians) keep neighbouring chords from turning by much more than that: what a stroke needs,
 * since it moves the line out by half its width.
 */
export function stepsFor(c: Cubic, tolerance: number, maxTurn = Infinity): number {
  if (isLine(c)) return 1;
  const d = Math.max(
    Math.hypot(c[0] - 2 * c[2] + c[4], c[1] - 2 * c[3] + c[5]),
    Math.hypot(c[2] - 2 * c[4] + c[6], c[3] - 2 * c[5] + c[7]),
  );
  let n = Math.ceil(Math.sqrt((0.75 * d) / tolerance));
  if (maxTurn < Infinity) {
    const turn =
      angleBetween(c[2] - c[0], c[3] - c[1], c[4] - c[2], c[5] - c[3]) +
      angleBetween(c[4] - c[2], c[5] - c[3], c[6] - c[4], c[7] - c[5]);
    n = Math.max(n, Math.ceil(turn / maxTurn));
  }
  return Number.isFinite(n) ? Math.min(MAX_STEPS, Math.max(1, n)) : 1;
}

/** A contour as straight lines within `tolerance` of it. */
export function flatten(contour: Contour, tolerance: number, maxTurn?: number): Polyline {
  const first = contour.vertices[0];
  const points: number[] = first ? [first[0], first[1]] : [];
  const cubics = cubicsOf(contour);
  cubics.forEach((c, i) => {
    const n = stepsFor(c, tolerance, maxTurn);
    for (let k = 1; k < n; k++) points.push(...pointOf(c, k / n));
    // A closed contour's last point is its first.
    if (!contour.closed || i < cubics.length - 1) points.push(c[6], c[7]);
  });
  return { closed: contour.closed, points };
}
