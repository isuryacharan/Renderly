import { describe, expect, it } from "vitest";
import { boxPoints, rulerSteps, snapOffset, snapScale, SNAP } from "./layout-tools";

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

describe("snapping a scale", () => {
  const picture = { width: 1000, height: 500 };
  // A box from 0.4 to 0.6 across and 0.4 to 0.6 down, scaled about its centre.
  const box = { left: 0.4, right: 0.6, top: 0.4, bottom: 0.6 };
  const centre = { x: 0.5, y: 0.5 };

  it("finds the factor that puts the dragged side on a target", () => {
    // 1.48 puts the right side at 0.648, 2 px short of a guide at 0.65 (factor 1.5).
    const snap = snapScale(
      box,
      centre,
      { x: "right", y: null },
      { x: 1.48, y: 1 },
      { x: [0.65], y: [] },
      picture,
    );
    expect(snap.x?.factor).toBeCloseTo(1.5, 12);
    expect(snap.x?.target).toBe(0.65);
    expect(snap.y).toBeNull();
    // 7 px away: no snap.
    expect(
      snapScale(
        box,
        centre,
        { x: "right", y: null },
        { x: 1.43, y: 1 },
        { x: [0.65], y: [] },
        picture,
      ).x,
    ).toBeNull();
  });

  it("scales about the anchor, not the centre", () => {
    // Anchored on the left side: the right side moves twice as far for the same factor.
    const snap = snapScale(
      box,
      { x: 0.4, y: 0.5 },
      { x: "right", y: null },
      { x: 2.49, y: 1 },
      { x: [0.9], y: [] },
      picture,
    );
    expect(snap.x?.factor).toBeCloseTo(2.5, 12);
    // The left side on the anchor never snaps.
    expect(
      snapScale(
        box,
        { x: 0.4, y: 0.5 },
        { x: "left", y: null },
        { x: 2, y: 1 },
        { x: [0.4], y: [] },
        picture,
      ).x,
    ).toBeNull();
  });

  it("measures in screen pixels, and never mirrors the clip", () => {
    const targets = { x: [], y: [0.1] };
    // The top side at 0.5 - 0.1 × f; at f 3.98 it is 0.102: 1 px from 0.1 at 500 px high.
    expect(
      snapScale(box, centre, { x: null, y: "top" }, { x: 1, y: 3.98 }, targets, picture).y?.factor,
    ).toBeCloseTo(4, 12);
    // At 5,000 px high the same is 10 px: no snap.
    expect(
      snapScale(box, centre, { x: null, y: "top" }, { x: 1, y: 3.98 }, targets, {
        width: 1,
        height: 5000,
      }).y,
    ).toBeNull();
    // A target past the anchor would need a negative factor.
    expect(
      snapScale(
        box,
        centre,
        { x: "right", y: null },
        { x: 0.01, y: 1 },
        { x: [0.499], y: [] },
        picture,
      ).x,
    ).toBeNull();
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
