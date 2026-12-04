// Signed distance fields of glyph outlines, computed exactly from the flattened outline: the
// distance of each texel centre to the nearest segment, signed by the non-zero winding number at
// that centre (positive inside). Stored in 8 bits as 0.5 + distance / (2 × spread), so 0.5 is the
// edge and the field saturates `spread` pixels (at the base size) either side of it.

import type { PathCommand } from "./font";
import { bitmapBounds, flatten, type GlyphBitmap } from "./raster";

export interface DistanceField extends GlyphBitmap {
  /** 0..255; 128 ≈ the outline. */
  data: Uint8Array;
  /** Pixels per em the field was made at. */
  size: number;
  /** Pixels (at `size`) from the edge to saturation. */
  spread: number;
}

/** A distance field of an outline at `size` pixels per em, saturating `spread` pixels from the edge. */
export function distanceField(
  path: readonly PathCommand[],
  box: { x0: number; y0: number; x1: number; y1: number } | null,
  upem: number,
  size: number,
  spread: number,
): DistanceField | null {
  if (!box || path.length === 0) return null;
  const scale = size / upem;
  const b = bitmapBounds(box, scale, 0, Math.ceil(spread) + 1);
  const polys = flatten(path, scale, 0, b.left, b.top);
  const { width: w, height: h } = b;
  const dist = new Float32Array(w * h).fill(spread);

  // Unsigned distance: each segment updates the texels within `spread` of its bounding box.
  for (const p of polys)
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i] as number;
      const ay = p[i + 1] as number;
      const bx = p[i + 2] as number;
      const by = p[i + 3] as number;
      const ex = bx - ax;
      const ey = by - ay;
      const len2 = ex * ex + ey * ey;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - spread - 0.5));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + spread - 0.5));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - spread - 0.5));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + spread - 0.5));
      for (let y = y0; y <= y1; y++) {
        const cy = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const cx = x + 0.5;
          let t = len2 > 0 ? ((cx - ax) * ex + (cy - ay) * ey) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = ax + t * ex - cx;
          const dy = ay + t * ey - cy;
          const d = Math.sqrt(dx * dx + dy * dy);
          const k = y * w + x;
          if (d < (dist[k] as number)) dist[k] = d;
        }
      }
    }

  // Sign: non-zero winding along each row of texel centres.
  const data = new Uint8Array(w * h);
  const crossings: number[] = [];
  for (let y = 0; y < h; y++) {
    const cy = y + 0.5;
    crossings.length = 0;
    for (const p of polys)
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ay = p[i + 1] as number;
        const by = p[i + 3] as number;
        if (ay <= cy === by <= cy) continue;
        const ax = p[i] as number;
        const bx = p[i + 2] as number;
        const x = ax + ((cy - ay) / (by - ay)) * (bx - ax);
        crossings.push(x, by > ay ? 1 : -1);
      }
    const pairs: [number, number][] = [];
    for (let i = 0; i < crossings.length; i += 2)
      pairs.push([crossings[i] as number, crossings[i + 1] as number]);
    pairs.sort((a, b) => a[0] - b[0]);
    let winding = 0;
    let next = 0;
    for (let x = 0; x < w; x++) {
      const cx = x + 0.5;
      while (next < pairs.length && (pairs[next] as [number, number])[0] <= cx)
        winding += (pairs[next++] as [number, number])[1];
      const k = y * w + x;
      const signed = winding !== 0 ? (dist[k] as number) : -(dist[k] as number);
      data[k] = Math.round(Math.min(1, Math.max(0, 0.5 + signed / (2 * spread))) * 255);
    }
  }
  return { ...b, data, size, spread };
}
