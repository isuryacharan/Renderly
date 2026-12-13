import { describe, expect, it } from "vitest";
import { smoothMask } from "./person-smoothing";

const of = (...v: number[]) => Uint8Array.from(v);

describe("smoothMask", () => {
  it("keeps a still mask as it is", () => {
    const m = of(0, 40, 128, 255);
    expect(smoothMask(m, m, m)).toEqual(m);
  });
  it("repairs a one-frame flicker", () => {
    expect(smoothMask(of(250, 4), of(10, 240), of(254, 0))).toEqual(of(252, 2));
  });
  it("leaves no trail where the person moved", () => {
    // Arrived this frame and stays; left this frame and stays away.
    expect(smoothMask(of(0, 255), of(255, 0), of(255, 0))).toEqual(of(255, 0));
  });
  it("evens out shimmer", () => {
    const [v] = smoothMask(of(120), of(130), of(120));
    expect(v).toBeGreaterThan(122);
    expect(v).toBeLessThan(130);
  });
  it("uses only the neighbours there are", () => {
    expect(smoothMask(null, of(7, 200), null)).toEqual(of(7, 200));
    expect(smoothMask(null, of(200), of(0))).toEqual(of(200));
  });
});
