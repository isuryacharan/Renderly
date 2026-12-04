// Sticker layers in the edit list (S3.10): nothing to decode, drawn from their item at their own
// time, which is a pure function of the timeline time.

import { describe, expect, it } from "vitest";
import { frameIndexAt, stickerMicros } from "./sticker-runtime";
import { frameDraws, stickerDraws, stickersAt, toTimeline, type Cut } from "./timeline";

const S = 705_600_000;
const STAR = "builtin.stickers/star@1.0.0";
const PULSE = "builtin.stickers/pulse@1.0.0";

const cuts: Cut[] = [
  { source: 0, in: 0, out: 4 * S, start: 0, layer: 0 },
  { source: -1, in: 0, out: 2 * S, start: S, layer: 1, sticker: STAR },
  // Continues the same sticker's time, but another item: never merged.
  { source: -1, in: 2 * S, out: 3 * S, start: 3 * S, layer: 1, sticker: PULSE },
];

describe("sticker runs", () => {
  const timeline = toTimeline(cuts);

  it("go on sticker layers, not decoder runs", () => {
    expect(timeline.runs).toHaveLength(1);
    expect(timeline.stickers).toEqual([
      {
        layer: 1,
        runs: [
          expect.objectContaining({ sticker: STAR }),
          expect.objectContaining({ sticker: PULSE }),
        ],
      },
    ]);
    expect(timeline.duration).toBe(4 * S);
  });

  it("draw their item at the sticker's own time", () => {
    expect(stickerDraws(timeline, 0)).toEqual([]);
    expect(stickerDraws(timeline, 1.5 * S)[0]).toMatchObject({
      layer: 1,
      sticker: { key: STAR, time: 0.5 * S },
      clipTime: 0.5 * S,
    });
    expect(stickerDraws(timeline, 3.25 * S)[0]?.sticker).toEqual({ key: PULSE, time: 2.25 * S });
    const frame = frameDraws(
      timeline,
      [{ layer: 0, transform: stickerDraws(timeline, S)[0]!.transform }],
      1.5 * S,
    );
    expect(frame.map((d) => [d.layer, d.sticker?.key])).toEqual([
      [0, undefined],
      [1, STAR],
    ]);
  });

  it("make the renderer recomposite while one is on screen", () => {
    expect(stickersAt(timeline, 0, 0.5 * S)).toBe(false);
    expect(stickersAt(timeline, 0.5 * S, 1.2 * S)).toBe(true);
  });
});

describe("animated sticker frames", () => {
  // Four frames of 200 ms.
  const ends = [200_000, 400_000, 600_000, 800_000];

  it("show the frame whose span holds the time, looping", () => {
    expect(frameIndexAt(ends, 0, true)).toBe(0);
    expect(frameIndexAt(ends, 199_999, true)).toBe(0);
    expect(frameIndexAt(ends, 200_000, true)).toBe(1);
    expect(frameIndexAt(ends, 799_999, true)).toBe(3);
    expect(frameIndexAt(ends, 800_000, true)).toBe(0);
    expect(frameIndexAt(ends, 1_050_000, true)).toBe(1);
  });

  it("hold the last frame when they do not loop", () => {
    expect(frameIndexAt(ends, 5_000_000, false)).toBe(3);
  });

  it("count time in whole microseconds of flicks", () => {
    expect(stickerMicros(0.25 * S)).toBe(250_000);
    expect(stickerMicros(S / 30)).toBe(33_333);
  });
});
