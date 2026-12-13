// Edges: straight lines as the rasteriser takes them (signed-area coverage, decision 0057), and
// the coverage one edge gives one pixel. The engine's shader works out the same sums.

import type { Polyline } from "./flatten";
import type { Affine } from "./path";

/**
 * Appends a polyline's edges to `out` as x0, y0, x1, y1 in pixels, placed by `m`. An open one is
 * closed by a straight line, as a fill takes it. Edges straight up or down cover nothing and are
 * left out.
 */
export function pushEdges(out: number[], { points }: Polyline, m: Affine): void {
  const n = points.length;
  if (n < 6) return;
  const [a, b, c, d, e, f] = m;
  // As the GPU keeps them, so both sides work with the same numbers.
  const xAt = (i: number) =>
    Math.fround(a * (points[i] as number) + c * (points[i + 1] as number) + e);
  const yAt = (i: number) =>
    Math.fround(b * (points[i] as number) + d * (points[i + 1] as number) + f);
  let x0 = xAt(n - 2);
  let y0 = yAt(n - 2);
  for (let i = 0; i < n; i += 2) {
    const x1 = xAt(i);
    const y1 = yAt(i);
    if (x0 !== x1) out.push(x0, y0, x1, y1);
    x0 = x1;
    y0 = y1;
  }
}

/** The running area under min(max(u, 0), 1). */
const under = (u: number) => (u <= 0 ? 0 : u >= 1 ? u - 0.5 : (u * u) / 2);

/**
 * The signed area of pixel (px, py) that lies below the edge: positive for an edge running right,
 * negative for one running left. Summed over a closed outline's edges it is the winding number
 * times the part of the pixel covered.
 */
export function edgeCoverage(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  px: number,
  py: number,
): number {
  const left = Math.max(px, Math.min(x0, x1));
  const right = Math.min(px + 1, Math.max(x0, x1));
  const width = right - left;
  if (width <= 0) return 0;
  const slope = (y1 - y0) / (x1 - x0);
  // How far down the pixel's bottom is from the line, at both ends.
  const a = py + 1 - (y0 + (left - x0) * slope);
  const b = py + 1 - (y0 + (right - x0) * slope);
  let mean: number;
  if (a >= 1 && b >= 1) mean = 1;
  else if (a <= 0 && b <= 0) mean = 0;
  else if (Math.abs(b - a) < 1e-3) mean = Math.min(1, Math.max(0, (a + b) / 2));
  else mean = (under(b) - under(a)) / (b - a);
  return x1 > x0 ? mean * width : -mean * width;
}

export const FILL_RULES = ["nonzero", "evenodd"] as const;
export type FillRule = (typeof FILL_RULES)[number];

/** The share of a pixel a summed area covers under a fill rule. */
export function ruleCoverage(sum: number, rule: FillRule): number {
  const a = Math.abs(sum);
  if (rule === "nonzero") return Math.min(1, a);
  const m = a % 2;
  return m > 1 ? 2 - m : m;
}
