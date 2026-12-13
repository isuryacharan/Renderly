// Generator layers in the edit list (S12.1): nothing to decode, made by their item at their own
// time, which is a pure function of the timeline's frame.

import { describe, expect, it } from "vitest";
import type { EffectUse } from "@renderly/core";
import { generatorHostValues } from "./effect-program";
import { frameDraws, stickerDraws, stickersAt, toTimeline, type Cut } from "./timeline";

const S = 705_600_000;
const FRAME = S / 30;
const use: EffectUse = {
  id: "g",
  pack: "builtin.generators",
  item: "noise",
  version: "1.0.0",
  hash: "",
  params: { scale: 2 },
  keys: {
    scale: [
      { t: 0, v: 2, ease: "linear" },
      { t: 2 * S, v: 4, ease: "linear" },
    ],
  },
  seed: 7,
  rate: [30, 1],
};
const cut: Cut = { source: -1, in: S, out: 3 * S, start: S, layer: 1, generator: use };

describe("generator runs", () => {
  it("need no decoder, and a split's halves stay runs of their own", () => {
    const timeline = toTimeline([
      { ...cut, out: 2 * S },
      { ...cut, in: 2 * S, start: 2 * S },
    ]);
    expect(timeline.runs).toEqual([]);
    expect(timeline.stickers[0]?.runs).toHaveLength(2);
    expect(timeline.duration).toBe(3 * S);
    expect(stickersAt(timeline, 0, 1.5 * S)).toBe(true);
  });

  it("draw at their own time with their parameters at the clip's time, per whole frame", () => {
    const timeline = toTimeline([cut]);
    expect(stickerDraws(timeline, 0)).toEqual([]);
    const at = (t: number) => frameDraws(timeline, [], t)[0]?.generator;
    expect(at(2 * S)).toMatchObject({ time: 2 * S, use: { seed: 7, params: { scale: 3 } } });
    expect(at(2 * S)?.use.keys).toBeUndefined();
    // Between two frames the preview shows the earlier one, as export renders it.
    expect(at(2 * S + FRAME * 0.9)).toEqual(at(2 * S));
    expect(at(2 * S + FRAME)).not.toEqual(at(2 * S));
  });

  it("move evenly at another speed, and hold still in a freeze", () => {
    const slow = toTimeline([{ ...cut, in: 0, out: S, timing: { duration: 2 * S, span: S } }]);
    const time = (n: number) => stickerDraws(slow, S + n * FRAME)[0]?.generator?.time;
    expect([0, 1, 2, 3].map(time)).toEqual([0, FRAME / 2, FRAME, 1.5 * FRAME]);
    const held = toTimeline([{ ...cut, freeze: true }]);
    expect(stickerDraws(held, 2 * S)[0]?.generator?.time).toBe(S);
  });

  it("give the shader the clip's seed and its own seconds and frames", () => {
    expect(generatorHostValues(use, 1.5 * S, 640, 360)).toEqual({
      frame: 45,
      time: 1.5,
      width: 640,
      height: 360,
      seed: 7,
    });
  });
});
