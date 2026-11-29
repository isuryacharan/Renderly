import {
  FLICKS_PER_SECOND,
  flicksPerFrame,
  IDENTITY_TRANSFORM,
  type EffectUse,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { heldFrame, heldTime, holdOf, shownHold, type Hold } from "./fps-lag";
import { sourceTime, toRuns, withOverride } from "./timeline";

const hold = (fps: number, stutter: number, rate: [number, number] = [30, 1]): Hold => ({
  fps,
  stutter,
  seed: 0x1234abcd,
  rate,
});

describe("FPS lag holds", () => {
  it("holds each frame for 1 / fps seconds without stutter", () => {
    const h = hold(10, 0);
    // 30 fps sequence at 10 fps: frames 0-2 show 0, 3-5 show 3, ...
    expect(Array.from({ length: 9 }, (_, n) => heldFrame(h, n))).toEqual([
      0, 0, 0, 3, 3, 3, 6, 6, 6,
    ]);
  });

  it("starts every hold on a sequence frame, even when fps does not divide the rate", () => {
    for (const rate of [
      [30, 1],
      [24, 1],
      [30000, 1001],
      [60, 1],
    ] as [number, number][])
      for (const fps of [3, 7, 9, 13, 24]) {
        const h = hold(fps, 0, rate);
        let last = 0;
        for (let n = 0; n < 400; n++) {
          const m = heldFrame(h, n);
          expect(m).toBeLessThanOrEqual(n);
          expect(m).toBeGreaterThanOrEqual(last); // never goes back without stutter
          last = m;
          // The held frame is the first frame of its hold.
          if (m > 0) expect(shownHold(h, m - 1)).toBeLessThan(shownHold(h, m));
        }
      }
  });

  it("double holds show the hold before, chosen by the seeded random alone", () => {
    const h = hold(8, 0.5);
    const frames = Array.from({ length: 300 }, (_, n) => heldFrame(h, n));
    const plain = Array.from({ length: 300 }, (_, n) => heldFrame({ ...h, stutter: 0 }, n));
    expect(frames).not.toEqual(plain);
    // Pure: the same answer in any order, any number of times.
    const backwards = Array.from({ length: 300 }, (_, i) => heldFrame(h, 299 - i)).reverse();
    expect(backwards).toEqual(frames);
  });

  it("a run with the effect shows the source frame at the start of each hold", () => {
    const perFrame = flicksPerFrame([30, 1]);
    const use: EffectUse = {
      id: "e".padEnd(16, "0"),
      pack: "builtin.effects",
      item: "fps-lag",
      version: "1.0.0",
      hash: "",
      params: { fps: 10, stutter: 0 },
      seed: 1,
      rate: [30, 1],
    };
    const transform = { ...IDENTITY_TRANSFORM, effects: [use] };
    expect(holdOf(transform)).toMatchObject({ fps: 10, stutter: 0 });
    const [run] = toRuns([
      { source: 0, in: 0, out: FLICKS_PER_SECOND, start: 5 * perFrame, transform },
    ]);
    if (!run) throw new Error("no run");
    expect(sourceTime(run, 5 * perFrame)).toBe(0);
    expect(sourceTime(run, 7 * perFrame + 5)).toBe(0);
    expect(sourceTime(run, 8 * perFrame)).toBe(3 * perFrame);
    expect(heldTime(run.hold as Hold, run.start, 10 * perFrame)).toBe(8 * perFrame);
    // Without the effect, no hold.
    const [plain] = toRuns([{ source: 0, in: 0, out: FLICKS_PER_SECOND, start: 0 }]);
    expect(plain?.hold).toBeUndefined();
  });
});

describe("preview override", () => {
  const use: EffectUse = {
    id: "p".padEnd(16, "0"),
    pack: "builtin.effects",
    item: "noir",
    version: "1.0.0",
    hash: "",
    params: {},
    seed: 7,
    rate: [30, 1],
  };
  const draws = [
    { layer: 0, transform: IDENTITY_TRANSFORM, clipTime: 5 },
    { layer: 1, transform: IDENTITY_TRANSFORM, adjustment: true, clipTime: 5 },
  ];
  const override = { layer: 0, start: 100, end: 200, adjustment: false, use };

  it("adds the effect to the one draw it names, timed from that clip's start", () => {
    const out = withOverride(draws, override, 150);
    expect(out[0]?.transform.effects).toEqual([use]);
    expect(out[0]?.clipTime).toBe(50);
    expect(out[1]).toBe(draws[1]);
    // The draws given are not changed.
    expect(draws[0]?.transform.effects).toEqual([]);
  });

  it("does nothing outside the clip, for another kind of layer, or with none", () => {
    expect(withOverride(draws, override, 200)).toEqual(draws);
    expect(withOverride(draws, { ...override, adjustment: true }, 150)).toEqual(draws);
    expect(withOverride(draws, null, 150)).toEqual(draws);
  });
});
