import { describe, expect, it } from "vitest";
import { WHEEL_FINE, clampToDisc, moveWheel, wheelReading } from "./wheel";

describe("colour wheel", () => {
  it("keeps the point inside the disc", () => {
    expect(clampToDisc(0.3, 0.4)).toEqual([0.3, 0.4]);
    expect(clampToDisc(3, 4)).toEqual([0.6, 0.8]);
  });

  it("moves by the pointer's movement, y up", () => {
    expect(moveWheel([0, 0], 10, -20, 50, false)).toEqual([0.2, 0.4]);
  });

  it("follows a tenth of the movement with the fine-adjust modifier", () => {
    const coarse = moveWheel([0.1, 0.1], 25, 0, 50, false);
    const fine = moveWheel([0.1, 0.1], 25, 0, 50, true);
    expect(coarse[0] - 0.1).toBeCloseTo(0.5, 6);
    expect(fine[0] - 0.1).toBeCloseTo(0.5 * WHEEL_FINE, 6);
  });

  it("reads red at the top and hues clockwise", () => {
    expect(wheelReading([0, 1])).toEqual({ hue: 0, amount: 1 });
    expect(wheelReading([1, 0]).hue).toBe(90);
    expect(wheelReading([0, -0.5])).toEqual({ hue: 180, amount: 0.5 });
    expect(wheelReading([-1, 0]).hue).toBe(270);
    expect(wheelReading([0, 0])).toEqual({ hue: 0, amount: 0 });
  });
});
