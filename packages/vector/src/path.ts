// Path data: a contour is a list of vertices with tangents, the form the pen tool edits, path keys
// interpolate and the Lottie format stores. Between two vertices the path is a cubic Bézier from
// the first through its `out` tangent and the second's `in` tangent; both zero makes a line.
// Coordinates have y down. Everything here is pure.

/** [x, y, in x, in y, out x, out y]: the tangents are offsets from the point. */
export type Vertex = readonly [number, number, number, number, number, number];

export interface Contour {
  closed: boolean;
  vertices: readonly Vertex[];
}

/** [a, b, c, d, e, f]: (x, y) goes to (a x + c y + e, b x + d y + f), as a canvas takes it. */
export type Affine = readonly [number, number, number, number, number, number];

/** A cubic as its four points: x0, y0, x1, y1, x2, y2, x3, y3. */
export type Cubic = readonly [number, number, number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m · n`: n first, then m. */
export const multiply = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export const apply = (m: Affine, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/** The inverse, or null when `m` flattens the plane. */
export function invertAffine(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(1 / det)) return null;
  const [a, b, c, d] = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/** The largest factor `m` stretches a length by (its larger singular value). */
export function maxScale(m: Affine): number {
  const [a, b, c, d] = m;
  const s = a * a + b * b + c * c + d * d;
  const det = a * d - b * c;
  return Math.sqrt((s + Math.sqrt(Math.max(0, s * s - 4 * det * det))) / 2);
}

/**
 * A group's placement: the point `anchor` goes to `position`, scaled, skewed and turned about it
 * (degrees clockwise; `skew` along the axis `skewAxis`).
 */
export function placement(p: {
  position?: readonly [number, number];
  anchor?: readonly [number, number];
  scale?: readonly [number, number];
  rotation?: number;
  skew?: number;
  skewAxis?: number;
}): Affine {
  const turn = (degrees: number): Affine => {
    const a = (degrees * Math.PI) / 180;
    return [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
  };
  let m: Affine = [1, 0, 0, 1, p.position?.[0] ?? 0, p.position?.[1] ?? 0];
  if (p.rotation) m = multiply(m, turn(p.rotation));
  if (p.skew) {
    const axis = p.skewAxis ?? 0;
    m = multiply(m, turn(axis));
    m = multiply(m, [1, 0, Math.tan((-p.skew * Math.PI) / 180), 1, 0, 0]);
    m = multiply(m, turn(-axis));
  }
  if (p.scale) m = multiply(m, [p.scale[0], 0, 0, p.scale[1], 0, 0]);
  return multiply(m, [1, 0, 0, 1, -(p.anchor?.[0] ?? 0), -(p.anchor?.[1] ?? 0)]);
}

export const transformContour = (contour: Contour, m: Affine): Contour => ({
  closed: contour.closed,
  vertices: contour.vertices.map((v) => {
    const [x, y] = apply(m, v[0], v[1]);
    return [
      x,
      y,
      m[0] * v[2] + m[2] * v[3],
      m[1] * v[2] + m[3] * v[3],
      m[0] * v[4] + m[2] * v[5],
      m[1] * v[4] + m[3] * v[5],
    ];
  }),
});

/** The contour walked the other way. */
export const reverseContour = (contour: Contour): Contour => ({
  closed: contour.closed,
  vertices: [...contour.vertices].reverse().map(([x, y, a, b, c, d]) => [x, y, c, d, a, b]),
});

/** The contour's curves in order (a closed one ends with the curve back to its start). */
export function cubicsOf({ closed, vertices }: Contour): Cubic[] {
  const n = vertices.length;
  const out: Cubic[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = vertices[i] as Vertex;
    const b = vertices[(i + 1) % n] as Vertex;
    if (n === 1) break;
    out.push([a[0], a[1], a[0] + a[4], a[1] + a[5], b[0] + b[2], b[1] + b[3], b[0], b[1]]);
  }
  return out;
}

export const isLine = (c: Cubic) =>
  c[2] === c[0] && c[3] === c[1] && c[4] === c[6] && c[5] === c[7];

/** The point of a cubic at parameter `t`. */
export function pointOf(c: Cubic, t: number): [number, number] {
  const u = 1 - t;
  const [a, b, d, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [a * c[0] + b * c[2] + d * c[4] + e * c[6], a * c[1] + b * c[3] + d * c[5] + e * c[7]];
}

/** A cubic's direction and speed at `t` (its derivative). */
export function derivativeOf(c: Cubic, t: number): [number, number] {
  const u = 1 - t;
  const [a, b, d] = [3 * u * u, 6 * u * t, 3 * t * t];
  return [
    a * (c[2] - c[0]) + b * (c[4] - c[2]) + d * (c[6] - c[4]),
    a * (c[3] - c[1]) + b * (c[5] - c[3]) + d * (c[7] - c[5]),
  ];
}

/** The part of a cubic from parameter `a` to `b` (de Casteljau, by blossoming). */
export function subCubic(c: Cubic, a: number, b: number): Cubic {
  const blossom = (k: 0 | 1, r: number, s: number, t: number) => {
    const mix = (p: number, q: number, w: number) => p + (q - p) * w;
    const [p0, p1, p2, p3] = [c[k], c[2 + k], c[4 + k], c[6 + k]] as number[] as [
      number,
      number,
      number,
      number,
    ];
    const [q0, q1, q2] = [mix(p0, p1, r), mix(p1, p2, r), mix(p2, p3, r)];
    return mix(mix(q0, q1, s), mix(q1, q2, s), t);
  };
  const at = (r: number, s: number, t: number) => [blossom(0, r, s, t), blossom(1, r, s, t)];
  const points = [at(a, a, a), at(a, a, b), at(a, b, b), at(b, b, b)].flat();
  return points as unknown as Cubic;
}

/** Curves that follow one another, as one open contour. */
export function contourOf(cubics: readonly Cubic[]): Contour {
  const vertices: Vertex[] = [];
  cubics.forEach((c, i) => {
    const before = cubics[i - 1];
    vertices.push([
      c[0],
      c[1],
      before ? before[4] - before[6] : 0,
      before ? before[5] - before[7] : 0,
      c[2] - c[0],
      c[3] - c[1],
    ]);
  });
  const last = cubics[cubics.length - 1];
  if (last) vertices.push([last[6], last[7], last[4] - last[6], last[5] - last[7], 0, 0]);
  return { closed: false, vertices };
}

/** Where a cubic turns back along one axis (k 0 for x, 1 for y): parameters inside 0..1. */
function turns(c: Cubic, k: 0 | 1): number[] {
  const [p0, p1, p2, p3] = [c[k], c[2 + k], c[4 + k], c[6 + k]] as [number, number, number, number];
  const a = p3 - 3 * p2 + 3 * p1 - p0;
  const b = 2 * (p2 - 2 * p1 + p0);
  const d = p1 - p0;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12 * (Math.abs(b) + Math.abs(d))) {
    if (b !== 0) roots.push(-d / b);
  } else {
    const q = b * b - 4 * a * d;
    if (q >= 0) {
      const s = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(q));
      roots.push(s / a);
      if (s !== 0) roots.push(d / s);
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
}

export type Bounds = [number, number, number, number];

/** The exact box of contours' curves, [x0, y0, x1, y1]; null for none. */
export function boundsOf(contours: readonly Contour[]): Bounds | null {
  let box: Bounds | null = null;
  const add = (x: number, y: number) => {
    if (!box) box = [x, y, x, y];
    else box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
  };
  for (const contour of contours) {
    for (const v of contour.vertices) add(v[0], v[1]);
    for (const c of cubicsOf(contour))
      if (!isLine(c)) for (const t of [...turns(c, 0), ...turns(c, 1)]) add(...pointOf(c, t));
  }
  return box;
}
