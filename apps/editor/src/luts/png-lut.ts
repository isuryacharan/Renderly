// LUTs a pack's filter item ships as a PNG (S3.1 `lutLayout`), turned into the 3D table the engine
// reads, and any table written back out as `.cube` text: a filter applied to a clip is stored in
// the project as a `.cube` file like an imported one (S2.6), so the project needs nothing else to
// play. Pure: the pixels come in decoded (8-bit RGBA, rows top first).
//
// Layouts (docs/packs/format.md):
// - "hald": a square of level³ pixels on a side holding a table of size level², read row by row
//   with red fastest, then green, then blue.
// - "strip": `size` tiles of size × size in a row; the tile is blue, x in the tile red, y green.

import type { LutData } from "@renderly/engine";

export type PngLutLayout = "hald" | "strip";

/** The table a PNG LUT holds, or null when its size does not fit the layout. */
export function lutFromPixels(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  layout: PngLutLayout,
): LutData | null {
  if (rgba.length < width * height * 4) return null;
  let size: number;
  let pixelOf: (r: number, g: number, b: number) => number;
  if (layout === "hald") {
    const level = Math.round(Math.cbrt(width));
    if (width !== height || level ** 3 !== width || level < 2) return null;
    size = level * level;
    pixelOf = (r, g, b) => r + g * size + b * size * size;
  } else {
    size = height;
    if (size < 2 || width !== size * size) return null;
    pixelOf = (r, g, b) => g * width + b * size + r;
  }
  const data = new Float32Array(size ** 3 * 3);
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const from = pixelOf(r, g, b) * 4;
        const to = (r + g * size + b * size * size) * 3;
        for (let c = 0; c < 3; c++) data[to + c] = (rgba[from + c] ?? 0) / 255;
      }
  return { size, data };
}

/** A table as `.cube` text (red fastest, six decimals: finer than any 16-bit source). */
export function cubeText(lut: LutData, title: string): string {
  const lines = [`TITLE "${title.replace(/["\r\n]/g, "")}"`, `LUT_3D_SIZE ${lut.size}`];
  const n = lut.size ** 3;
  for (let i = 0; i < n; i++) {
    const v = (c: number) => (lut.data[i * 3 + c] ?? 0).toFixed(6);
    lines.push(`${v(0)} ${v(1)} ${v(2)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Whether two tables are the same, value for value. */
export function sameLut(a: LutData, b: LutData): boolean {
  if (a.size !== b.size || a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}
