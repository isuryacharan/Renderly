import { describe, expect, it } from "vitest";
import { DEFAULT_SCALE, parseScale, SCALES, scaleLabel, serializeScale } from "./scale";

describe("interface scale setting", () => {
  it("offers 90 % to 150 % in order, with 100 % the default", () => {
    expect(SCALES).toEqual([0.9, 1, 1.1, 1.25, 1.5]);
    expect(DEFAULT_SCALE).toBe(1);
    expect(SCALES.map(scaleLabel)).toEqual(["90%", "100%", "110%", "125%", "150%"]);
  });

  it("round-trips every scale through its stored text", () => {
    for (const scale of SCALES) {
      const text = serializeScale(scale);
      expect(JSON.parse(text)).toEqual({ version: 1, scale });
      expect(parseScale(text)).toBe(scale);
    }
  });

  it("reads nothing, broken text and other shapes as 100 %", () => {
    for (const text of [null, undefined, "", "{", "null", "1.25", "[]", '"1.5"', "{}"]) {
      expect(parseScale(text)).toBe(1);
    }
  });

  it("refuses other versions", () => {
    expect(parseScale(JSON.stringify({ version: 2, scale: 1.25 }))).toBe(1);
    expect(parseScale(JSON.stringify({ version: "1", scale: 1.25 }))).toBe(1);
    expect(parseScale(JSON.stringify({ scale: 1.25 }))).toBe(1);
  });

  it("refuses scales out of bounds or between the steps", () => {
    for (const scale of [0, -1, 0.5, 0.89, 1.2, 1.51, 2, 3, NaN, "1.25", null, true]) {
      expect(parseScale(JSON.stringify({ version: 1, scale }))).toBe(1);
    }
  });
});
