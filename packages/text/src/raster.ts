// Glyph rasterisation from outlines: exact area coverage, no hinting, no DOM. Curves are
// flattened to line segments within 1/50 px; each segment adds its signed area and cover to an
// accumulation buffer (the signed-area method described by R. Levien for font-rs), and a running
// sum along each row gives the coverage. Overlapping contours (common in variable fonts) clamp
// at full coverage (non-zero winding).

import type { PathCommand } from "./font";

/** A glyph picture. `left` and `top` place its top-left pixel relative to the glyph origin (y down). */
export interface GlyphBitmap {
  width: number;
  height: number;
  /** Pixels from the glyph origin to the bitmap's left edge. */
  left: number;
  /** Pixels from the glyph origin up to the bitmap's top edge (y up, so the bitmap starts at origin.y - top). */
  top: number;
}

export interface CoverageBitmap extends GlyphBitmap {
  /** Coverage 0..1, row-major, top row first. */
  coverage: Float32Array;
}

const TOLERANCE = 0.02;

/**
 * The outline as closed polylines in bitmap pixels: x right from `left`, y down from `top`.
 * `scale` is pixels per font unit; `dx` a subpixel shift.
 */
export function flatten(
  path: readonly PathCommand[],
  scale: number,
  dx: number,
  left: number,
  top: number,
): Float32Array[] {
  const out: Float32Array[] = [];
  let pts: number[] = [];
  let sx = 0;
  let sy = 0;
  let x = 0;
  let y = 0;
  const X = (v: number) => v * scale + dx - left;
  const Y = (v: number) => top - v * scale;
  const close = () => {
    if (pts.length >= 6) {
      if (pts[pts.length - 2] !== pts[0] || pts[pts.length - 1] !== pts[1])
        pts.push(pts[0] as number, pts[1] as number);
      out.push(Float32Array.from(pts));
    }
    pts = [];
  };
  for (const c of path) {
    const v = c.values;
    switch (c.type) {
      case "M":
        close();
        x = sx = X(v[0] as number);
        y = sy = Y(v[1] as number);
        pts.push(x, y);
        break;
      case "L":
        x = X(v[0] as number);
        y = Y(v[1] as number);
        pts.push(x, y);
        break;
      case "Q": {
        const cx = X(v[0] as number);
        const cy = Y(v[1] as number);
        const ex = X(v[2] as number);
        const ey = Y(v[3] as number);
        const dev = Math.hypot(x - 2 * cx + ex, y - 2 * cy + ey) / 4;
        const n = Math.max(1, Math.ceil(Math.sqrt(dev / TOLERANCE)));
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const mt = 1 - t;
          pts.push(
            mt * mt * x + 2 * mt * t * cx + t * t * ex,
            mt * mt * y + 2 * mt * t * cy + t * t * ey,
          );
        }
        x = ex;
        y = ey;
        break;
      }
      case "C": {
        const c1x = X(v[0] as number);
        const c1y = Y(v[1] as number);
        const c2x = X(v[2] as number);
        const c2y = Y(v[3] as number);
        const ex = X(v[4] as number);
        const ey = Y(v[5] as number);
        const dev =
          (Math.max(
            Math.hypot(x - 2 * c1x + c2x, y - 2 * c1y + c2y),
            Math.hypot(c1x - 2 * c2x + ex, c1y - 2 * c2y + ey),
          ) *
            3) /
          4;
        const n = Math.max(1, Math.ceil(Math.sqrt(dev / TOLERANCE)));
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const mt = 1 - t;
          const a = mt * mt * mt;
          const b = 3 * mt * mt * t;
          const cc = 3 * mt * t * t;
          const d = t * t * t;
          pts.push(a * x + b * c1x + cc * c2x + d * ex, a * y + b * c1y + cc * c2y + d * ey);
        }
        x = ex;
        y = ey;
        break;
      }
      case "Z":
        x = sx;
        y = sy;
        close();
        break;
    }
  }
  close();
  return out;
}

/** Bitmap bounds for a glyph box (font units) at a scale and subpixel shift, with padding. */
export function bitmapBounds(
  box: { x0: number; y0: number; x1: number; y1: number },
  scale: number,
  dx: number,
  pad: number,
): GlyphBitmap {
  const left = Math.floor(box.x0 * scale + dx) - pad;
  const right = Math.ceil(box.x1 * scale + dx) + pad;
  const top = Math.ceil(box.y1 * scale) + pad;
  const bottom = Math.floor(box.y0 * scale) - pad;
  return { left, top, width: right - left, height: top - bottom };
}

/** Exact area coverage of polylines (bitmap pixels) on a width × height grid. */
export function coverage(
  polys: readonly Float32Array[],
  width: number,
  height: number,
): Float32Array {
  // Rows are two cells wider than the bitmap, so an edge on the right border still has the
  // cells it writes to; the running sum returns to zero by the end of each row.
  const stride = width + 2;
  const acc = new Float32Array(stride * height + 2);
  for (const p of polys)
    for (let i = 0; i + 3 < p.length; i += 2)
      line(
        acc,
        stride,
        height,
        p[i] as number,
        p[i + 1] as number,
        p[i + 2] as number,
        p[i + 3] as number,
      );
  const out = new Float32Array(width * height);
  let sum = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < stride; x++) {
      sum += acc[y * stride + x] as number;
      if (x < width) out[y * width + x] = Math.min(1, Math.abs(sum));
    }
  return out;
}

function line(
  acc: Float32Array,
  w: number,
  h: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  if (ay === by) return;
  let dir = 1;
  let x0p = ax;
  let y0p = ay;
  let x1p = bx;
  let y1p = by;
  if (ay > by) {
    dir = -1;
    x0p = bx;
    y0p = by;
    x1p = ax;
    y1p = ay;
  }
  const maxX = w - 2; // the bitmap's right edge (w is the row stride)
  x0p = Math.min(maxX, Math.max(0, x0p));
  x1p = Math.min(maxX, Math.max(0, x1p));
  const dxdy = (x1p - x0p) / (y1p - y0p);
  let x = x0p;
  if (y0p < 0) x -= y0p * dxdy;
  const yStart = Math.max(0, Math.floor(y0p));
  const yEnd = Math.min(h, Math.ceil(y1p));
  for (let yi = yStart; yi < yEnd; yi++) {
    const row = yi * w;
    const dy = Math.min(yi + 1, y1p) - Math.max(yi, y0p);
    const xnext = x + dxdy * dy;
    const d = dy * dir;
    const xa = Math.min(x, xnext);
    const xb = Math.max(x, xnext);
    const x0floor = Math.floor(xa);
    const x0i = x0floor;
    const x1ceil = Math.ceil(xb);
    const x1i = x1ceil;
    if (x1i <= x0i + 1) {
      const xmf = 0.5 * (x + xnext) - x0floor;
      acc[row + x0i] = (acc[row + x0i] as number) + (d - d * xmf);
      acc[row + x0i + 1] = (acc[row + x0i + 1] as number) + d * xmf;
    } else {
      const s = 1 / (xb - xa);
      const x0f = xa - x0floor;
      const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
      const x1f = xb - x1ceil + 1;
      const am = 0.5 * s * x1f * x1f;
      acc[row + x0i] = (acc[row + x0i] as number) + d * a0;
      if (x1i === x0i + 2) acc[row + x0i + 1] = (acc[row + x0i + 1] as number) + d * (1 - a0 - am);
      else {
        const a1 = s * (1.5 - x0f);
        acc[row + x0i + 1] = (acc[row + x0i + 1] as number) + d * (a1 - a0);
        for (let xi = x0i + 2; xi < x1i - 1; xi++)
          acc[row + xi] = (acc[row + xi] as number) + d * s;
        const a2 = a1 + (x1i - x0i - 3) * s;
        acc[row + x1i - 1] = (acc[row + x1i - 1] as number) + d * (1 - a2 - am);
      }
      acc[row + x1i] = (acc[row + x1i] as number) + d * am;
    }
    x = xnext;
  }
}

/**
 * Rasterises an outline at `size` pixels per em (font `upem`), shifted right by `dx` pixels
 * (0 ≤ dx < 1, for subpixel positions). Null for empty glyphs.
 */
export function rasterise(
  path: readonly PathCommand[],
  box: { x0: number; y0: number; x1: number; y1: number } | null,
  upem: number,
  size: number,
  dx = 0,
  pad = 1,
): CoverageBitmap | null {
  if (!box || path.length === 0) return null;
  const scale = size / upem;
  const b = bitmapBounds(box, scale, dx, pad);
  const polys = flatten(path, scale, dx, b.left, b.top);
  return { ...b, coverage: coverage(polys, b.width, b.height) };
}
