import type { KeyValues, MaskValues } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { keyMatteReference, maskReference } from "./reference";

const key = (fields: Partial<KeyValues> = {}): KeyValues => ({
  color: "#20c040",
  tolerance: 0.2,
  softness: 0.1,
  spill: 0,
  smoothing: 0,
  ...fields,
});
const opaque = (r: number, g: number, b: number) => [r, g, b, 1];

describe("the chroma key (reference)", () => {
  it("keys out the key colour and keeps colours far from it", () => {
    expect(keyMatteReference(opaque(0x20 / 255, 0xc0 / 255, 0x40 / 255), key())).toBe(0);
    expect(keyMatteReference(opaque(0.9, 0.5, 0.3), key())).toBe(1);
    expect(keyMatteReference(opaque(0.2, 0.3, 0.9), key())).toBe(1);
  });

  it("goes by chroma for a saturated key: a shaded part of the screen (80% as bright) goes too", () => {
    const shaded = [0x20, 0xc0, 0x40].map((c) => (0.8 * c) / 255) as [number, number, number];
    expect(keyMatteReference(opaque(...shaded), key())).toBe(0);
  });

  it("rises across the softness, past the tolerance", () => {
    const values = [0, 0.1, 0.2, 0.3, 0.4, 0.5].map((t) =>
      keyMatteReference(opaque(0.13 + t, 0.75 - t, 0.25), key()),
    );
    for (let i = 1; i < values.length; i++)
      expect(values[i] ?? 0).toBeGreaterThanOrEqual(values[i - 1] ?? 0);
    expect(values[0]).toBe(0);
    expect(values[values.length - 1]).toBe(1);
    expect(values.some((v) => v > 0 && v < 1)).toBe(true);
  });

  it("falls back to luma for a grey key: white and black stay, the grey goes", () => {
    const grey = key({ color: "#808080", tolerance: 0.1 });
    expect(keyMatteReference(opaque(0.5, 0.5, 0.5), grey)).toBe(0);
    expect(keyMatteReference(opaque(0.95, 0.95, 0.95), grey)).toBe(1);
    expect(keyMatteReference(opaque(0.05, 0.05, 0.05), grey)).toBe(1);
  });

  it("treats a transparent sample as black", () => {
    expect(keyMatteReference([0, 0, 0, 0], key())).toBe(1);
  });
});

const mask = (shape: MaskValues["shape"], fields: Partial<MaskValues> = {}): MaskValues => ({
  shape,
  x: 0,
  y: 0,
  width: 0.5,
  height: 0.5,
  rotation: 0,
  feather: 0,
  expand: 0,
  radius: 0,
  invert: false,
  ...fields,
});
const px: [number, number] = [200, 100];

describe("masks (reference)", () => {
  it("keep the inside of a rectangle and an ellipse, and cut the outside", () => {
    for (const shape of ["rectangle", "ellipse"] as const) {
      expect(maskReference(mask(shape), [0.5, 0.5], px)).toBe(1);
      expect(maskReference(mask(shape), [0.95, 0.5], px)).toBe(0);
      expect(maskReference(mask(shape, { invert: true }), [0.95, 0.5], px)).toBe(1);
    }
  });

  it("keep a circle round in pixels on a wide picture, its diameter a share of the shorter side", () => {
    // 200 × 100 px, diameter 0.5 of 100 px: radius 25 px about the centre (100, 50).
    const circle = mask("circle", { width: 0.5, height: 0.9 });
    expect(maskReference(circle, [0.5, 0.5], px)).toBe(1);
    // The edge is 25 px away in every direction, across and down alike.
    expect(maskReference(circle, [125 / 200, 0.5], px)).toBeCloseTo(0.5, 6);
    expect(maskReference(circle, [0.5, 75 / 100], px)).toBeCloseTo(0.5, 6);
    const diagonal = 25 / Math.SQRT2;
    expect(maskReference(circle, [(100 + diagonal) / 200, (50 + diagonal) / 100], px)).toBeCloseTo(
      0.5,
      6,
    );
    expect(maskReference(circle, [127 / 200, 0.5], px)).toBe(0);
    // Turning a circle changes nothing.
    const turned = mask("circle", { width: 0.5, rotation: 37 });
    for (const at of [
      [0.61, 0.52],
      [0.4, 0.7],
      [0.55, 0.3],
    ] as [number, number][])
      expect(maskReference(turned, at, px)).toBeCloseTo(maskReference(circle, at, px), 9);
    // On a tall picture the shorter side is the width.
    expect(maskReference(circle, [0.5, (100 + 26) / 200], [100, 200])).toBe(0);
    expect(maskReference(circle, [0.5, (100 + 24) / 200], [100, 200])).toBe(1);
  });

  it("are half on at the edge, over one pixel when not feathered", () => {
    // The rectangle's right edge is at 0.75 of the width: 150 px.
    expect(maskReference(mask("rectangle"), [150 / 200, 0.5], px)).toBeCloseTo(0.5, 6);
    expect(maskReference(mask("rectangle"), [150.6 / 200, 0.5], px)).toBe(0);
    expect(maskReference(mask("rectangle"), [149.4 / 200, 0.5], px)).toBe(1);
  });

  it("feather over a share of the shorter side, and expand the edge outwards", () => {
    const soft = mask("rectangle", { feather: 0.2 }); // 20 px
    expect(maskReference(soft, [155 / 200, 0.5], px)).toBeGreaterThan(0);
    expect(maskReference(soft, [155 / 200, 0.5], px)).toBeLessThan(0.5);
    expect(maskReference(soft, [161 / 200, 0.5], px)).toBe(0);
    const grown = mask("rectangle", { expand: 0.1 }); // 10 px
    expect(maskReference(grown, [159 / 200, 0.5], px)).toBe(1);
  });

  it("round a rectangle's corners", () => {
    const corner: [number, number] = [149 / 200, 74 / 100];
    expect(maskReference(mask("rectangle"), corner, px)).toBe(1);
    expect(maskReference(mask("rectangle", { radius: 1 }), corner, px)).toBe(0);
  });

  it("turn clockwise in picture pixels", () => {
    // A thin wide bar turned 90° becomes tall: a point above the centre is inside.
    const bar = mask("rectangle", { width: 0.5, height: 0.1, rotation: 90 });
    expect(maskReference(bar, [0.5, 0.2], px)).toBe(1);
    expect(maskReference(bar, [0.7, 0.5], px)).toBe(0);
  });

  it("keep what is below a line, and a band along one", () => {
    expect(maskReference(mask("linear"), [0.5, 0.8], px)).toBe(1);
    expect(maskReference(mask("linear"), [0.5, 0.2], px)).toBe(0);
    // Turned 180°, the line keeps what is above.
    expect(maskReference(mask("linear", { rotation: 180 }), [0.5, 0.2], px)).toBe(1);
    const band = mask("mirror", { height: 0.2 }); // 20 px tall
    expect(maskReference(band, [0.1, 0.55], px)).toBe(1);
    expect(maskReference(band, [0.1, 0.65], px)).toBe(0);
    expect(maskReference(band, [0.1, 0.35], px)).toBe(0);
  });
});
