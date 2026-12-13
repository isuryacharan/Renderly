// Modifiers that make other paths of a path: rounded corners, an offset outline, and the copies
// of a repeater. (Trim paths is in measure.ts.)

import { flatten, type Polyline } from "./flatten";
import { type Affine, type Contour, multiply, placement, type Vertex } from "./path";
import { KAPPA } from "./sources";
import { arcStep, type Join } from "./stroke";

/**
 * Corners between two straight lines turned into arcs of `radius`, taking at most half of each
 * line. Vertices with tangents stay, as do the ends of an open contour.
 */
export function roundCorners(contour: Contour, radius: number): Contour {
  const n = contour.vertices.length;
  if (!(radius > 0) || n < 3) return contour;
  const vertices: Vertex[] = [];
  contour.vertices.forEach((v, i) => {
    const before = contour.vertices[(i + n - 1) % n] as Vertex;
    const after = contour.vertices[(i + 1) % n] as Vertex;
    const end = !contour.closed && (i === 0 || i === n - 1);
    const straight = [v[2], v[3], v[4], v[5], before[4], before[5], after[2], after[3]].every(
      (tangent) => tangent === 0,
    );
    const [ax, ay] = [before[0] - v[0], before[1] - v[1]];
    const [bx, by] = [after[0] - v[0], after[1] - v[1]];
    const [la, lb] = [Math.hypot(ax, ay), Math.hypot(bx, by)];
    if (end || !straight || la === 0 || lb === 0) {
      vertices.push(v);
      return;
    }
    const ra = Math.min(radius, la / 2) / la;
    const rb = Math.min(radius, lb / 2) / lb;
    vertices.push(
      [v[0] + ax * ra, v[1] + ay * ra, 0, 0, -ax * ra * KAPPA, -ay * ra * KAPPA],
      [v[0] + bx * rb, v[1] + by * rb, -bx * rb * KAPPA, -by * rb * KAPPA, 0, 0],
    );
  });
  return { closed: contour.closed, vertices };
}

const areaOf = (p: readonly number[]) => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    sum += (p[i] as number) * (p[j + 1] as number) - (p[j] as number) * (p[i + 1] as number);
  }
  return sum / 2;
};

/**
 * A closed contour moved out (`amount` above 0) or in by a distance, as straight lines within
 * `tolerance`. Null when moving in leaves nothing. Open contours come back as they are. Where a
 * dent is tighter than the distance, the outline crosses itself (removing such loops needs path
 * booleans, which come later).
 */
export function offsetContour(
  contour: Contour,
  amount: number,
  style: { join: Join; miterLimit: number },
  tolerance: number,
): Polyline | null {
  const line = flatten(contour, tolerance, arcStep(Math.abs(amount), tolerance));
  if (!contour.closed || amount === 0) return line;
  const p: number[] = [];
  for (let i = 0; i < line.points.length; i += 2) {
    const [x, y] = [line.points[i] as number, line.points[i + 1] as number];
    if (p.length === 0 || p[p.length - 2] !== x || p[p.length - 1] !== y) p.push(x, y);
  }
  while (p.length > 2 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1]) p.length -= 2;
  const n = p.length / 2;
  if (n < 3) return line;
  const area = areaOf(p);
  // Out is to the left of a contour that runs clockwise on screen (a positive area, y down).
  const h = area >= 0 ? amount : -amount;
  const direction = (i: number) => {
    const a = (i + n) % n;
    const b = (a + 1) % n;
    const dx = (p[2 * b] as number) - (p[2 * a] as number);
    const dy = (p[2 * b + 1] as number) - (p[2 * a + 1] as number);
    const l = Math.hypot(dx, dy);
    return [dx / l, dy / l, l] as const;
  };
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x, y] = [p[2 * i] as number, p[2 * i + 1] as number];
    const [ax, ay, la] = direction(i - 1);
    const [bx, by, lb] = direction(i);
    const cross = ax * by - ay * bx;
    const dot = ax * bx + ay * by;
    const [n1x, n1y, n2x, n2y] = [h * ay, -h * ax, h * by, -h * bx];
    const outer = cross * h > 0;
    const reach = Math.abs(h) * Math.sqrt(Math.max(0, (1 - dot) / (1 + dot)));
    const meets = outer
      ? dot > 0.985 || (style.join === "miter" && 2 / (1 + dot) <= style.miterLimit ** 2)
      : reach <= Math.max(la, lb);
    if (dot > -0.999 && meets) {
      out.push(x + (n1x + n2x) / (1 + dot), y + (n1y + n2y) / (1 + dot));
      continue;
    }
    out.push(x + n1x, y + n1y);
    if (outer && style.join === "round") {
      const sweep = Math.atan2(cross, dot);
      const from = Math.atan2(n1y, n1x);
      const steps = Math.ceil(Math.abs(sweep) / arcStep(Math.abs(h), tolerance));
      for (let s = 1; s < steps; s++) {
        const a = from + (sweep * s) / steps;
        out.push(x + Math.abs(h) * Math.cos(a), y + Math.abs(h) * Math.sin(a));
      }
    }
    out.push(x + n2x, y + n2y);
  }
  // Moved in past its middle, an outline turns inside out: nothing is left. A symmetrical one
  // keeps its turning sense, so its sides are checked too.
  const flipped = (() => {
    if (amount > 0) return false;
    const width = (q: readonly number[], axis: 0 | 1) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = axis; i < q.length; i += 2) {
        lo = Math.min(lo, q[i] as number);
        hi = Math.max(hi, q[i] as number);
      }
      return hi - lo;
    };
    // Inside, every side of the box comes in by the distance.
    return width(p, 0) + 2 * amount <= 0 || width(p, 1) + 2 * amount <= 0;
  })();
  return areaOf(out) * area > 0 && !flipped ? { closed: true, points: out } : null;
}

export interface Repeater {
  copies: number;
  /** Which copy is the first, in steps of the transform. */
  offset: number;
  anchor: readonly [number, number];
  position: readonly [number, number];
  /** Per axis, 1 for no change; each copy multiplies it again. */
  scale: readonly [number, number];
  rotation: number;
  startOpacity: number;
  endOpacity: number;
}

/** The most copies one repeater makes. */
export const MAX_COPIES = 1024;

/**
 * A repeater's copies, first one first: copy `i` is moved and turned `i + offset` times as much
 * and scaled by that power. A fraction of a copy fades its last one in.
 */
export function repeaterCopies(r: Repeater): { matrix: Affine; opacity: number }[] {
  const count = Math.min(MAX_COPIES, Math.ceil(Math.max(0, r.copies)));
  const out: { matrix: Affine; opacity: number }[] = [];
  for (let i = 0; i < count; i++) {
    const k = i + r.offset;
    const power = (v: number) => (v < 0 && Math.round(k) % 2 !== 0 ? -1 : 1) * Math.abs(v) ** k;
    const matrix = multiply(
      [1, 0, 0, 1, r.position[0] * k, r.position[1] * k],
      placement({
        position: r.anchor,
        anchor: r.anchor,
        rotation: r.rotation * k,
        scale: [power(r.scale[0]), power(r.scale[1])],
        skew: 0,
        skewAxis: 0,
      }),
    );
    const share = count > 1 ? i / (count - 1) : 0;
    out.push({
      matrix,
      opacity:
        (r.startOpacity + (r.endOpacity - r.startOpacity) * share) * Math.min(1, r.copies - i),
    });
  }
  return out;
}
