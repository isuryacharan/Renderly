import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyMatrix,
  composeMatrices,
  IDENTITY_MATRIX,
  invertMatrix,
  layerMatrix,
  matrixScale,
  rotationMatrix,
  scalingMatrix,
  translationMatrix,
} from "./matrix";

/**
 * The mapping every drawing path wrote out by hand before decision 0033, run forwards: a layer
 * point (pixels from its centre) mirrored, less the anchor, scaled, turned clockwise (y down) and
 * put at the position. `layerMatrix` must give exactly this.
 */
function handWritten(
  t: {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    anchorX: number;
    anchorY: number;
    flipX: boolean;
    flipY: boolean;
  },
  width: number,
  height: number,
  lx: number,
  ly: number,
): [number, number] {
  const qx = ((t.flipX ? -lx : lx) - t.anchorX * width) * t.scaleX;
  const qy = ((t.flipY ? -ly : ly) - t.anchorY * height) * t.scaleY;
  const a = (t.rotation * Math.PI) / 180;
  return [
    Math.cos(a) * qx - Math.sin(a) * qy + (0.5 + t.x) * width,
    Math.sin(a) * qx + Math.cos(a) * qy + (0.5 + t.y) * height,
  ];
}

const transform = fc.record({
  x: fc.double({ min: -2, max: 2, noNaN: true }),
  y: fc.double({ min: -2, max: 2, noNaN: true }),
  scaleX: fc.double({ min: 0.01, max: 10, noNaN: true }),
  scaleY: fc.double({ min: 0.01, max: 10, noNaN: true }),
  rotation: fc.double({ min: -720, max: 720, noNaN: true }),
  anchorX: fc.double({ min: -1, max: 1, noNaN: true }),
  anchorY: fc.double({ min: -1, max: 1, noNaN: true }),
  flipX: fc.boolean(),
  flipY: fc.boolean(),
});
const point = fc.double({ min: -4000, max: 4000, noNaN: true });

describe("matrices", () => {
  it("compose in order: the last is applied first", () => {
    const m = composeMatrices(translationMatrix(10, 0), scalingMatrix(2, 2));
    expect(applyMatrix(m, 1, 1)).toEqual([12, 2]);
  });

  it("turn clockwise on screen (y down)", () => {
    const [x, y] = applyMatrix(rotationMatrix(90), 1, 0);
    expect(x).toBeCloseTo(0, 12);
    expect(y).toBeCloseTo(1, 12);
  });

  it("invert, and refuse a flat matrix", () => {
    const m = composeMatrices(translationMatrix(3, -4), rotationMatrix(30), scalingMatrix(2, 0.5));
    const back = composeMatrices(invertMatrix(m)!, m);
    back.forEach((v, i) => expect(v).toBeCloseTo(IDENTITY_MATRIX[i]!, 12));
    expect(invertMatrix(scalingMatrix(0, 1))).toBeNull();
  });

  it("measure the area scale", () => {
    expect(matrixScale(composeMatrices(rotationMatrix(33), scalingMatrix(4, 9)))).toBeCloseTo(
      6,
      12,
    );
  });
});

describe("layerMatrix", () => {
  it("is the identity placement for the identity transform", () => {
    const t = {
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      anchorX: 0,
      anchorY: 0,
      flipX: false,
      flipY: false,
    };
    expect(layerMatrix(t, 1920, 1080)).toEqual([1, 0, 960, 0, 1, 540, 0, 0, 1]);
  });

  it("equals the hand-written mapping it replaces, and inverts back", () => {
    fc.assert(
      fc.property(transform, point, point, (t, lx, ly) => {
        const m = layerMatrix(t, 1920, 1080);
        const [x, y] = applyMatrix(m, lx, ly);
        const [ex, ey] = handWritten(t, 1920, 1080, lx, ly);
        expect(Math.abs(x - ex)).toBeLessThan(1e-7);
        expect(Math.abs(y - ey)).toBeLessThan(1e-7);
        const [bx, by] = applyMatrix(invertMatrix(m)!, x, y);
        expect(Math.abs(bx - lx)).toBeLessThan(1e-6);
        expect(Math.abs(by - ly)).toBeLessThan(1e-6);
      }),
      { numRuns: 5000 },
    );
  });

  it("gives the same picture at another size (a lower preview resolution)", () => {
    fc.assert(
      fc.property(transform, point, point, (t, lx, ly) => {
        const [x, y] = applyMatrix(layerMatrix(t, 1920, 1080), lx, ly);
        const [hx, hy] = applyMatrix(layerMatrix(t, 960, 540), lx / 2, ly / 2);
        expect(Math.abs(hx * 2 - x)).toBeLessThan(1e-7);
        expect(Math.abs(hy * 2 - y)).toBeLessThan(1e-7);
      }),
      { numRuns: 2000 },
    );
  });
});
