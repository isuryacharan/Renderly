import { describe, expect, it } from "vitest";
import { cssZoom, localPoint, windowPoint } from "./zoom";

/** An element at (100, 50) in the window whose own pixels are `zoom` window pixels each. */
function element(zoom: unknown): Element {
  return {
    currentCSSZoom: zoom,
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
  } as unknown as Element;
}

describe("css zoom helpers", () => {
  it("reads the element's zoom, 1 where it is not reported or not usable", () => {
    expect(cssZoom(element(1.5))).toBe(1.5);
    expect(cssZoom(element(undefined))).toBe(1);
    expect(cssZoom(element(0))).toBe(1);
    expect(cssZoom(element(NaN))).toBe(1);
    expect(cssZoom(null)).toBe(1);
  });

  it("maps window points to the element's own pixels and back", () => {
    for (const zoom of [0.9, 1, 1.1, 1.25, 1.5]) {
      const el = element(zoom);
      const local = localPoint(el, { clientX: 100 + 75 * zoom, clientY: 50 + 20 * zoom });
      expect(local.x).toBeCloseTo(75, 9);
      expect(local.y).toBeCloseTo(20, 9);
      const back = windowPoint(el, local.x, local.y);
      expect(back.x).toBeCloseTo(100 + 75 * zoom, 9);
      expect(back.y).toBeCloseTo(50 + 20 * zoom, 9);
    }
  });
});
