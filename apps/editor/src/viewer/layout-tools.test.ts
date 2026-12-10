import { describe, expect, it } from "vitest";
import { boxPoints, rulerSteps, snapOffset, SNAP } from "./layout-tools";

describe("viewer snapping", () => {
  const picture = { width: 960, height: 540 };

  it("brings the nearest edge or centre to a target within the distance", () => {
    const moving = boxPoints({ left: 0.102, right: 0.402, top: 0.3, bottom: 0.6 });
    const snap = snapOffset(moving, { x: [0, 0.5, 1, 0.1], y: [0, 0.5, 1] }, picture);
    expect(snap.x).toBe(0.1);
    expect(snap.dx).toBeCloseTo(-0.002, 12);
    // 0.45 (centre) is 0.05 × 540 = 27 px from 0.5: too far.
    expect(snap.y).toBeNull();
    expect(snap.dy).toBe(0);
  });

  it("measures the distance in screen pixels, so it holds at every zoom", () => {
    const moving = { x: [0.51], y: [] };
    const targets = { x: [0.5], y: [] };
    // 0.01 of the frame: 4.8 px at 480 px wide (snaps), 9.6 px at 960 (does not), 19.2 at 1920.
    expect(snapOffset(moving, targets, { width: 480, height: 1 }).x).toBe(0.5);
    expect(snapOffset(moving, targets, { width: 960, height: 1 }).x).toBeNull();
    expect(snapOffset(moving, targets, { width: 1920, height: 1 }, 20).x).toBe(0.5);
    // Exactly at the distance still snaps (1/128 of the frame is exact in binary).
    const edge = { x: [0.5 + 1 / 128], y: [] };
    expect(snapOffset(edge, targets, { width: SNAP * 128, height: 1 }).x).toBe(0.5);
  });

  it("picks the closest of several candidates", () => {
    const snap = snapOffset({ x: [0.2, 0.3], y: [] }, { x: [0.205, 0.301], y: [] }, picture);
    expect(snap.x).toBe(0.301);
    expect(snap.dx).toBeCloseTo(0.001, 12);
  });
});

describe("ruler steps", () => {
  it("labels steps at least 64 px apart from 1, 2 and 5 times a power of ten", () => {
    for (const scale of [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 32]) {
      const { major, minor } = rulerSteps(scale);
      expect(major * scale).toBeGreaterThanOrEqual(64);
      const leading = major / 10 ** Math.floor(Math.log10(major));
      expect([1, 2, 5]).toContain(Math.round(leading));
      // The next smaller step would be too close.
      expect((major / 2.5) * scale).toBeLessThan(64);
      expect(major % minor).toBe(0);
      expect(minor * scale).toBeGreaterThanOrEqual(6);
    }
  });

  it("gives whole-pixel minor ticks", () => {
    expect(rulerSteps(0.5)).toEqual({ major: 200, minor: 40 });
    expect(rulerSteps(1)).toEqual({ major: 100, minor: 20 });
    expect(rulerSteps(32)).toEqual({ major: 2, minor: 1 });
  });
});
