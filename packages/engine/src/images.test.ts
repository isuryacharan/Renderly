import { describe, expect, it } from "vitest";
import { keptSize, mediaImageKey } from "./image-frames";
import { imageUses, stickerDraws, toTimeline, type Cut } from "./timeline";

const S = 705_600_000;
const PHOTO = mediaImageKey("photo");
const GIF = mediaImageKey("gif");
const cut = (sticker: string, start: number, seconds: number, from = 0): Cut => ({
  source: -1,
  sticker,
  in: from * S,
  out: (from + seconds) * S,
  start: start * S,
  layer: 0,
  muted: true,
});

describe("images as media in the engine (decision 0064)", () => {
  it("keeps a picture as it is up to the limits, and its shape past them", () => {
    expect(keptSize({ width: 4000, height: 3000 })).toEqual({ width: 4000, height: 3000 });
    expect(keptSize({ width: 20_000, height: 1000 })).toEqual({ width: 8192, height: 410 });
    const square = keptSize({ width: 12_000, height: 12_000 });
    expect(square.width).toBe(square.height);
    expect(square.width * square.height).toBeLessThanOrEqual(32_100_000);
    expect(keptSize({ width: 100_000, height: 2 }, 4096)).toEqual({ width: 4096, height: 1 });
  });

  it("names the image and its source time in a draw", () => {
    const timeline = toTimeline([cut(PHOTO, 0, 2), cut(GIF, 2, 3, 1)]);
    expect(timeline.layers).toEqual([]);
    expect(stickerDraws(timeline, S)[0]?.sticker).toEqual({ key: PHOTO, time: S });
    expect(stickerDraws(timeline, 2.5 * S)[0]?.sticker).toEqual({ key: GIF, time: 1.5 * S });
  });

  it("finds the images on screen and the ones coming soon, not pack stickers", () => {
    const timeline = toTimeline([
      cut(PHOTO, 0, 2),
      cut(GIF, 2, 3, 1),
      cut("a.b/c@1.0.0", 5, 1),
      cut(PHOTO, 60, 1),
    ]);
    expect(imageUses(timeline, 0, 3 * S)).toEqual({
      now: [{ key: PHOTO, time: 0 }],
      ahead: [{ key: GIF, time: S }],
    });
    expect(imageUses(timeline, 5.5 * S, 3 * S)).toEqual({ now: [], ahead: [] });
  });
});
