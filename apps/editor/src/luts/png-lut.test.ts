import { parseCube } from "@renderly/engine";
import { describe, expect, it } from "vitest";
import { cubeText, lutFromPixels, sameLut } from "./png-lut";

/** An identity table drawn as a PNG would hold it, by the layout's rules. */
function identityPixels(layout: "hald" | "strip", size: number) {
  const width = layout === "hald" ? Math.round(Math.sqrt(size)) ** 3 : size * size;
  const height = layout === "hald" ? width : size;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const step = (v: number) => Math.round((v / (size - 1)) * 255);
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const pixel = layout === "hald" ? r + g * size + b * size * size : g * width + b * size + r;
        rgba.set([step(r), step(g), step(b), 255], pixel * 4);
      }
  return { rgba, width, height };
}

describe("PNG LUTs", () => {
  it("reads a Hald image row by row, red fastest, then green, then blue", () => {
    // Level 2: 8 × 8 pixels, a table of size 4.
    const { rgba, width, height } = identityPixels("hald", 4);
    const lut = lutFromPixels(rgba, width, height, "hald");
    expect(lut?.size).toBe(4);
    // Entry (r 1, g 2, b 3) is 1/3, 2/3, 1.
    const at = (r: number, g: number, b: number) => (r + g * 4 + b * 16) * 3;
    const i = at(1, 2, 3);
    expect([...(lut?.data.subarray(i, i + 3) ?? [])].map((v) => Math.round(v * 255))).toEqual([
      85, 170, 255,
    ]);
  });

  it("reads a strip: the tile is blue, x in the tile red, y green", () => {
    const { rgba, width, height } = identityPixels("strip", 5);
    expect([width, height]).toEqual([25, 5]);
    const lut = lutFromPixels(rgba, width, height, "strip");
    expect(lut?.size).toBe(5);
    const i = (4 + 1 * 5 + 2 * 25) * 3; // r 4, g 1, b 2
    expect([...(lut?.data.subarray(i, i + 3) ?? [])].map((v) => Math.round(v * 255))).toEqual([
      255, 64, 128,
    ]);
  });

  it("refuses sizes that do not fit the layout", () => {
    const rgba = new Uint8ClampedArray(10 * 10 * 4);
    expect(lutFromPixels(rgba, 10, 10, "hald")).toBeNull();
    expect(lutFromPixels(rgba, 10, 10, "strip")).toBeNull();
    expect(lutFromPixels(new Uint8ClampedArray(4), 8, 8, "hald")).toBeNull();
  });

  it("writes .cube text the engine reads back as the same table", () => {
    const { rgba, width, height } = identityPixels("strip", 6);
    const lut = lutFromPixels(rgba, width, height, "strip");
    if (!lut) throw new Error("no table");
    const text = cubeText(lut, 'A "quoted" name');
    const parsed = parseCube(text);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.title).toBe("A quoted name");
    expect(parsed.lut.size).toBe(6);
    // Six decimals: within 1e-6 of the table, and the same table when read twice.
    for (let i = 0; i < lut.data.length; i++)
      expect(Math.abs((parsed.lut.data[i] ?? 0) - (lut.data[i] ?? 0))).toBeLessThan(1e-6);
    const again = parseCube(cubeText(parsed.lut, "again"));
    if (!again.ok) throw new Error(again.reason);
    expect(sameLut(again.lut, parsed.lut)).toBe(true);
  });

  it("tells tables apart value for value", () => {
    const a = { size: 2, data: new Float32Array(24).fill(0.5) };
    const b = { size: 2, data: new Float32Array(24).fill(0.5) };
    expect(sameLut(a, b)).toBe(true);
    b.data[7] = 0.25;
    expect(sameLut(a, b)).toBe(false);
    expect(sameLut(a, { size: 3, data: new Float32Array(81) })).toBe(false);
  });
});
