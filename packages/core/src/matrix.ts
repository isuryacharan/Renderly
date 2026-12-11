/**
 * 3 × 3 matrices for placing layers (decision 0033). A `Mat3` is nine numbers, row-major:
 * [a, b, c, d, e, f, g, h, i] maps (x, y) to ((a x + b y + c) / w, (d x + e y + f) / w) with
 * w = g x + h y + i. Layers are placed by affine matrices (g = h = 0, i = 1) today; the third row
 * is there for projective maps (corner pin, 2.5D) later.
 */

import type { LayerTransform } from "./evaluate";

export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const IDENTITY_MATRIX: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** `m · n`: n applied first, then m. */
export function multiplyMatrices(m: Mat3, n: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const [A, B, C, D, E, F, G, H, I] = n;
  return [
    a * A + b * D + c * G,
    a * B + b * E + c * H,
    a * C + b * F + c * I,
    d * A + e * D + f * G,
    d * B + e * E + f * H,
    d * C + e * F + f * I,
    g * A + h * D + i * G,
    g * B + h * E + i * H,
    g * C + h * F + i * I,
  ];
}

/** The product of the matrices, the last applied first (`composeMatrices(a, b, c)` = a · b · c). */
export const composeMatrices = (...ms: Mat3[]): Mat3 =>
  ms.reduce(multiplyMatrices, IDENTITY_MATRIX);

export const translationMatrix = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1];

export const scalingMatrix = (x: number, y: number): Mat3 => [x, 0, 0, 0, y, 0, 0, 0, 1];

/** A clockwise turn by `degrees` on screen (y down). */
export function rotationMatrix(degrees: number): Mat3 {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Where `m` takes the point (x, y). */
export function applyMatrix(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** The determinant. */
export const matrixDeterminant = (m: Mat3) =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) -
  m[1] * (m[3] * m[8] - m[5] * m[6]) +
  m[2] * (m[3] * m[7] - m[4] * m[6]);

/** The inverse, or null when `m` flattens the plane (a scale of 0). */
export function invertMatrix(m: Mat3): Mat3 | null {
  const det = matrixDeterminant(m);
  if (det === 0 || !Number.isFinite(det)) return null;
  const k = 1 / det;
  return [
    (m[4] * m[8] - m[5] * m[7]) * k,
    (m[2] * m[7] - m[1] * m[8]) * k,
    (m[1] * m[5] - m[2] * m[4]) * k,
    (m[5] * m[6] - m[3] * m[8]) * k,
    (m[0] * m[8] - m[2] * m[6]) * k,
    (m[2] * m[3] - m[0] * m[5]) * k,
    (m[3] * m[7] - m[4] * m[6]) * k,
    (m[1] * m[6] - m[0] * m[7]) * k,
    (m[0] * m[4] - m[1] * m[3]) * k,
  ];
}

/** How much `m` enlarges lengths, on average: the square root of its area scale (affine part). */
export const matrixScale = (m: Mat3) => Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));

/**
 * Where a layer sits in a frame of `width` × `height` pixels: layer pixels, from the layer's centre,
 * to frame pixels, from the frame's top-left, y down. The layer is frame-sized, then mirrored,
 * moved so its anchor is at the origin, scaled per axis, turned clockwise and put with its anchor
 * at `position` (a fraction of the frame from its centre). Every drawing path places a layer
 * through this matrix (decision 0033).
 */
export function layerMatrix(
  t: Pick<
    LayerTransform,
    | "x"
    | "y"
    | "scaleX"
    | "scaleY"
    | "rotation"
    | "anchorX"
    | "anchorY"
    | "flipX"
    | "flipY"
    | "parents"
  >,
  width: number,
  height: number,
): Mat3 {
  const own = composeMatrices(
    translationMatrix((0.5 + t.x) * width, (0.5 + t.y) * height),
    rotationMatrix(t.rotation),
    scalingMatrix(t.scaleX, t.scaleY),
    translationMatrix(-t.anchorX * width, -t.anchorY * height),
    scalingMatrix(t.flipX ? -1 : 1, t.flipY ? -1 : 1),
  );
  return t.parents ? withOuter(own, t.parents, width, height) : own;
}

/**
 * The outer links of a layer's placement chain (decision 0042; a compound's outer placement,
 * decision 0041, and a camera, 0043, are further links): each parent, nearest first, places the
 * frame its child is placed in, as a frame-sized layer would be. So a parent at rest changes
 * nothing, and a child follows its parent's move, scale, turn and flips.
 */
export function withOuter(
  own: Mat3,
  parents: readonly Parameters<typeof layerMatrix>[0][],
  width: number,
  height: number,
): Mat3 {
  let m = own;
  const centre = translationMatrix(-width / 2, -height / 2);
  for (const parent of parents) m = composeMatrices(layerMatrix(parent, width, height), centre, m);
  return m;
}

/** The placement (position, scale, rotation) that, with `anchor` and flips kept, gives `m`. */
export interface DecomposedPlacement {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

/**
 * Inverts `layerMatrix` for a layer whose anchor and flips are given: the position, scale and
 * rotation that place it by `m` (affine). A flip is toggled on the x axis when `m` mirrors where
 * the flips given do not. Null when `m` needs a skew (its columns are not at right angles, within
 * `tolerance`) or flattens the plane.
 */
export function decomposePlacement(
  m: Mat3,
  anchor: readonly [number, number],
  flips: { flipX: boolean; flipY: boolean },
  width: number,
  height: number,
  tolerance = 1e-9,
): DecomposedPlacement | null {
  let { flipX } = flips;
  const { flipY } = flips;
  const rest = (fx: boolean) =>
    composeMatrices(
      m,
      scalingMatrix(fx ? -1 : 1, flipY ? -1 : 1),
      translationMatrix(anchor[0] * width, anchor[1] * height),
    );
  let a = rest(flipX);
  if (a[0] * a[4] - a[1] * a[3] < 0) {
    flipX = !flipX;
    a = rest(flipX);
  }
  const sx = Math.hypot(a[0], a[3]);
  const sy = Math.hypot(a[1], a[4]);
  if (!(sx > 0) || !(sy > 0) || !Number.isFinite(sx) || !Number.isFinite(sy)) return null;
  if (Math.abs(a[0] * a[1] + a[3] * a[4]) / (sx * sy) > tolerance) return null;
  return {
    x: a[2] / width - 0.5,
    y: a[5] / height - 0.5,
    scaleX: sx,
    scaleY: sy,
    rotation: (Math.atan2(a[3], a[0]) * 180) / Math.PI,
    flipX,
    flipY,
  };
}
