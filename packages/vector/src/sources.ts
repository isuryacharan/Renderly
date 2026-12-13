// The parametric shapes: rectangle, ellipse, star and polygon, as contours.

import type { Contour, Vertex } from "./path";

/** The handle of a quarter circle of radius 1 as one cubic. */
export const KAPPA = 0.5522847498307936;

/** A rectangle about `position`, its corners rounded by at most half its shorter side. */
export function rectangle(
  position: readonly [number, number],
  size: readonly [number, number],
  radius = 0,
): Contour {
  const [cx, cy] = position;
  const hx = Math.abs(size[0]) / 2;
  const hy = Math.abs(size[1]) / 2;
  const r = Math.max(0, Math.min(radius, hx, hy));
  const [x0, y0, x1, y1] = [cx - hx, cy - hy, cx + hx, cy + hy];
  if (r === 0)
    return {
      closed: true,
      vertices: [
        [x0, y0, 0, 0, 0, 0],
        [x1, y0, 0, 0, 0, 0],
        [x1, y1, 0, 0, 0, 0],
        [x0, y1, 0, 0, 0, 0],
      ],
    };
  const k = r * KAPPA;
  return {
    closed: true,
    vertices: [
      [x0 + r, y0, -k, 0, 0, 0],
      [x1 - r, y0, 0, 0, k, 0],
      [x1, y0 + r, 0, -k, 0, 0],
      [x1, y1 - r, 0, 0, 0, k],
      [x1 - r, y1, k, 0, 0, 0],
      [x0 + r, y1, 0, 0, -k, 0],
      [x0, y1 - r, 0, k, 0, 0],
      [x0, y0 + r, 0, 0, 0, -k],
    ],
  };
}

/** An ellipse about `position`, clockwise from its top. */
export function ellipse(
  position: readonly [number, number],
  size: readonly [number, number],
): Contour {
  const [cx, cy] = position;
  const rx = Math.abs(size[0]) / 2;
  const ry = Math.abs(size[1]) / 2;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return {
    closed: true,
    vertices: [
      [cx, cy - ry, -kx, 0, kx, 0],
      [cx + rx, cy, 0, -ky, 0, ky],
      [cx, cy + ry, kx, 0, -kx, 0],
      [cx - rx, cy, 0, ky, 0, -ky],
    ],
  };
}

export interface Polystar {
  star: boolean;
  position: readonly [number, number];
  /** Points of a star or corners of a polygon; a fraction is dropped. */
  points: number;
  rotation: number;
  outerRadius: number;
  /** Stars only. */
  innerRadius: number;
  /** 0 sharp, 1 round (a polygon of many sides is then nearly a circle). */
  outerRoundness: number;
  innerRoundness: number;
}

/** A star or a regular polygon, its first point straight up before `rotation`. */
export function polystar(p: Polystar): Contour {
  const points = Math.max(2, Math.floor(p.points));
  const count = p.star ? points * 2 : points;
  const vertices: Vertex[] = [];
  for (let i = 0; i < count; i++) {
    const inner = p.star && i % 2 === 1;
    const radius = inner ? p.innerRadius : p.outerRadius;
    const round = inner ? p.innerRoundness : p.outerRoundness;
    const a = ((p.rotation - 90) * Math.PI) / 180 + (i * 2 * Math.PI) / count;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    // At roundness 1 the handles are those of a circle through as many vertices.
    const k = round * radius * (4 / 3) * Math.tan(Math.PI / (2 * count));
    vertices.push([
      p.position[0] + radius * c,
      p.position[1] + radius * s,
      k * s,
      -k * c,
      -k * s,
      k * c,
    ]);
  }
  return { closed: true, vertices };
}
