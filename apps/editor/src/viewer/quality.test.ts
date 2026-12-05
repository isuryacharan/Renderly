import type { RenderStats } from "@renderly/engine";
import { describe, expect, it } from "vitest";
import { AutoQuality } from "./quality";

/** A stats report: totals since the play started, as the engine sends them. */
const report = (dropped: number, late = 0, playing = true, fps = 60): RenderStats =>
  ({ playing, dropped, late, fps }) as RenderStats;

/** Feeds reports whose dropped totals grow by `perSecond`; returns the scales it chose. */
function feed(auto: AutoQuality, seconds: number, perSecond: number, total = { dropped: 0 }) {
  const changes: number[] = [];
  for (let i = 0; i < seconds; i++) {
    total.dropped += perSecond;
    const next = auto.update(report(total.dropped, 0, true, perSecond > 0 ? 50 : 60), 60);
    if (next !== null) changes.push(next);
  }
  return changes;
}

describe("automatic preview quality", () => {
  it("drops a step after two struggling seconds, not one", () => {
    const auto = new AutoQuality();
    const total = { dropped: 0 };
    expect(feed(auto, 1, 10, total)).toEqual([]);
    expect(feed(auto, 1, 10, total)).toEqual([0.5]);
    // The report after a change is ignored, then two more bad ones drop again.
    expect(feed(auto, 3, 10, total)).toEqual([0.25]);
    // It never goes below a quarter.
    expect(feed(auto, 10, 10, total)).toEqual([]);
    expect(auto.scale).toBe(0.25);
  });

  it("ignores a single bad second and paused time", () => {
    const auto = new AutoQuality();
    const total = { dropped: 0 };
    for (let i = 0; i < 10; i++) {
      feed(auto, 1, 10, total);
      feed(auto, 1, 0, total);
    }
    expect(auto.scale).toBe(1);
    // Paused reports reset the count: bad, paused, bad is not two in a row.
    feed(auto, 1, 10, total);
    auto.update(report(total.dropped, 0, false), 60);
    feed(auto, 1, 10, total);
    expect(auto.scale).toBe(1);
  });

  it("comes back up after smooth playback, and waits longer after a failed try", () => {
    const auto = new AutoQuality();
    const total = { dropped: 0 };
    feed(auto, 2, 10, total);
    expect(auto.scale).toBe(0.5);
    // The skipped report plus 8 smooth seconds go back to full size.
    expect(feed(auto, 8, 0, total)).toEqual([]);
    expect(feed(auto, 1, 0, total)).toEqual([1]);
    // It struggles again at once: down, and the next try needs 16 s.
    expect(feed(auto, 3, 10, total)).toEqual([0.5]);
    expect(feed(auto, 9, 0, total)).toEqual([]);
    expect(feed(auto, 8, 0, total)).toEqual([1]);
  });

  it("counts late refreshes and a low frame rate as struggling", () => {
    const late = new AutoQuality();
    late.update(report(0, 5), 60);
    expect(late.update(report(0, 10), 60)).toBe(0.5);
    const slow = new AutoQuality();
    slow.update(report(0, 0, true, 40), 60);
    expect(slow.update(report(0, 0, true, 40), 60)).toBe(0.5);
  });

  it("starts over when the totals restart with a new play", () => {
    const auto = new AutoQuality();
    auto.update(report(100), 60);
    // A new play: totals back to 1, which is 1 dropped, not -99.
    expect(auto.update(report(1), 60)).toBeNull();
    expect(auto.scale).toBe(1);
  });
});

describe("automatic preview quality on a low-spec device", () => {
  it("starts at the device's size and still goes up to full when playback is smooth", () => {
    const auto = new AutoQuality(0.5);
    expect(auto.scale).toBe(0.5);
    expect(feed(auto, 9, 0)).toEqual([1]);
    // A reset starts at the device's size again, or at a new one.
    auto.reset();
    expect(auto.scale).toBe(0.5);
    auto.reset(0.25);
    expect(auto.scale).toBe(0.25);
  });
});
