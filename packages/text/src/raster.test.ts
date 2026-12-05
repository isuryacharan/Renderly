import { describe, expect, test } from "vitest";
import type { PathCommand } from "./font";
import { coverage, rasterise } from "./raster";
import { distanceField } from "./sdf";

const rect = (x0: number, y0: number, x1: number, y1: number): PathCommand[] => [
  { type: "M", values: [x0, y0] },
  { type: "L", values: [x1, y0] },
  { type: "L", values: [x1, y1] },
  { type: "L", values: [x0, y1] },
  { type: "Z", values: [] },
];
const sum = (a: Float32Array) => a.reduce((s, v) => s + v, 0);

describe("coverage rasteriser", () => {
  test("a pixel-aligned square covers whole pixels exactly", () => {
    const c = coverage([Float32Array.from([1, 1, 3, 1, 3, 3, 1, 3, 1, 1])], 4, 4);
    expect(Array.from(c)).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
  });

  test("half-pixel edges give half coverage", () => {
    const c = coverage([Float32Array.from([0.5, 0, 2.5, 0, 2.5, 1, 0.5, 1, 0.5, 0])], 3, 1);
    expect(Array.from(c).map((v) => +v.toFixed(5))).toEqual([0.5, 1, 0.5]);
  });

  test("a triangle's coverage sums to its area, either winding", () => {
    const tri = [2.3, 1.1, 9.7, 2.4, 4.2, 8.9];
    const area =
      Math.abs(
        (tri[2]! - tri[0]!) * (tri[5]! - tri[1]!) - (tri[4]! - tri[0]!) * (tri[3]! - tri[1]!),
      ) / 2;
    const cw = coverage([Float32Array.from([...tri, tri[0]!, tri[1]!])], 12, 12);
    const ccw = coverage(
      [Float32Array.from([tri[4]!, tri[5]!, tri[2]!, tri[3]!, tri[0]!, tri[1]!, tri[4]!, tri[5]!])],
      12,
      12,
    );
    expect(sum(cw)).toBeCloseTo(area, 3);
    expect(sum(ccw)).toBeCloseTo(area, 3);
  });

  test("overlapping contours clamp at full coverage (non-zero winding)", () => {
    const square = [1, 1, 3, 1, 3, 3, 1, 3, 1, 1];
    const c = coverage([Float32Array.from(square), Float32Array.from(square)], 4, 4);
    expect(Math.max(...c)).toBe(1);
    expect(sum(c)).toBeCloseTo(4, 5);
  });

  test("curves are flattened within tolerance: a circle's area", () => {
    // A circle of radius 400 units from four cubic arcs, at 0.1 px per unit (radius 40 px).
    const k = 0.5523 * 400;
    const path: PathCommand[] = [
      { type: "M", values: [400, 0] },
      { type: "C", values: [400, k, k, 400, 0, 400] },
      { type: "C", values: [-k, 400, -400, k, -400, 0] },
      { type: "C", values: [-400, -k, -k, -400, 0, -400] },
      { type: "C", values: [k, -400, 400, -k, 400, 0] },
      { type: "Z", values: [] },
    ];
    const bm = rasterise(path, { x0: -400, y0: -400, x1: 400, y1: 400 }, 1000, 100)!;
    expect(sum(bm.coverage) / (Math.PI * 40 * 40)).toBeCloseTo(1, 3);
  });

  test("bitmaps are placed by the glyph box and shift by subpixels", () => {
    const path = rect(0, 0, 500, 700);
    const a = rasterise(path, { x0: 0, y0: 0, x1: 500, y1: 700 }, 1000, 10, 0, 1)!;
    expect([a.left, a.top, a.width, a.height]).toEqual([-1, 8, 7, 9]);
    const b = rasterise(path, { x0: 0, y0: 0, x1: 500, y1: 700 }, 1000, 10, 0.5, 1)!;
    expect(sum(b.coverage)).toBeCloseTo(sum(a.coverage), 4);
    expect(b.coverage[b.width + 1]).toBeCloseTo(0.5, 5); // the left edge column is half covered
  });
});

describe("distance fields", () => {
  test("the edge is at 0.5, inside is above, saturating at the spread", () => {
    const f = distanceField(
      rect(0, 0, 1000, 1000),
      { x0: 0, y0: 0, x1: 1000, y1: 1000 },
      1000,
      20,
      4,
    )!;
    const at = (x: number, y: number) => f.data[y * f.width + x]! / 255;
    // The square spans texels [5, 25) both ways (left = -5 with spread 4 + 1).
    expect(f.left).toBe(-5);
    const mid = 15;
    expect(at(mid, mid)).toBe(1); // 10 px inside > spread
    expect(at(0, mid)).toBe(0); // outside
    expect(at(5, mid)).toBeCloseTo(0.5 + 0.5 / 8, 1); // texel centre half a pixel inside
    expect(at(4, mid)).toBeCloseTo(0.5 - 0.5 / 8, 1);
  });
});
