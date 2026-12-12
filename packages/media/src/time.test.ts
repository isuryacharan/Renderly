import { describe, expect, it } from "vitest";
import {
  FLICKS_PER_SECOND,
  lookupSeconds,
  REVERSE_MARGIN,
  reversedInterval,
  reversedLookup,
  secondsToFlicks,
  sourceFlicks,
} from "./time";

describe("flicks", () => {
  it("represents common frame intervals as whole numbers", () => {
    // [numerator, denominator] of each rate in frames per second
    const rates = [
      [24, 1],
      [25, 1],
      [30, 1],
      [48, 1],
      [50, 1],
      [60, 1],
      [120, 1],
      [24000, 1001],
      [30000, 1001],
      [60000, 1001],
    ] as const;
    for (const [num, den] of rates) expect((FLICKS_PER_SECOND * den) % num).toBe(0);
  });

  it("round-trips container timestamps of every frame in an hour at 60 fps", () => {
    const first = 0.033; // a non-zero start, as edit lists produce
    for (let n = 0; n < 60 * 3600; n += 997) {
      const timestamp = first + (n * 256) / 15360; // a 15360 Hz MP4 timescale
      expect(sourceFlicks(timestamp, first)).toBe(n * (FLICKS_PER_SECOND / 60));
    }
  });

  it("looks up a frame that starts exactly at the requested time, not the one before", () => {
    const first = 0.033;
    for (let n = 1; n < 60 * 3600; n += 997) {
      const timestamp = first + (n * 256) / 15360;
      const lookup = lookupSeconds(n * (FLICKS_PER_SECOND / 60), first);
      expect(lookup).toBeGreaterThanOrEqual(timestamp);
      expect(lookup).toBeLessThan(timestamp + 1 / 60);
    }
  });

  it("rounds seconds to whole flicks", () => {
    expect(Number.isInteger(secondsToFlicks(1 / 3))).toBe(true);
  });
});

describe("reversed time (S9.5)", () => {
  const F = FLICKS_PER_SECOND;
  const D = 10 * F;

  it("turns a frame's interval round, starting a millisecond early", () => {
    const got = reversedInterval(2 * F, F / 50, D);
    expect(got.start).toBe(8 * F - F / 50);
    expect(got.time).toBe(got.start - REVERSE_MARGIN);
    expect(got.time + got.duration).toBe(8 * F);
  });

  it("starts the first frame of a read no later than the read", () => {
    const got = reversedInterval(2 * F, F / 50, D, 7 * F);
    expect(got.time).toBe(7 * F);
    expect(got.time + got.duration).toBe(8 * F);
  });

  it("looks up the same frame backwards as forwards, at every rate and on millisecond times", () => {
    for (const [fps, rounded] of [
      [24, false],
      [30, true],
      [60, true],
      [60, false],
    ] as const) {
      const at = (n: number) => (rounded ? Math.round((n * 1000) / fps) / 1000 : n / fps);
      const first = 0.042;
      for (let n = 0; n < fps * 10 - 1; n++) {
        // On the edge between frames n and n + 1, reversed playback is about to show frame n.
        const time = D - Math.round(((n + 1) * F) / fps);
        const lookup = reversedLookup(D, time, first) - first;
        expect(lookup).toBeGreaterThan(at(n));
        expect(lookup).toBeLessThan(at(n + 1));
      }
    }
  });

  it("never looks before the first frame", () => {
    expect(reversedLookup(D, D + F, 3)).toBe(lookupSeconds(0, 3));
  });
});
