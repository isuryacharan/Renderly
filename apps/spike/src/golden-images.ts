// Golden frames for images as media (decision 0064), used by golden-page.ts. The GPU decodes a PNG
// written here; the reference is given the picture that must appear:
// - a picture with transparency the shape of the frame, placed and turned over a clip;
// - a square one shown whole ("fit") and one taller than the frame covering it ("fill"), both at
//   one picture pixel an output pixel, so the reference is exact;
// - one far past the size limits (12,000 × 3,000), scaled down when it is read: a smooth gradient
//   with stripes one pixel wide over it, which must average out instead of flickering into bands;
// - an animated one at three times, the last past its loop, and the determinism check.

import {
  mediaImageKey,
  toTransform,
  type Image,
  type MediaImageData,
  type ReferenceLayer,
} from "@renderly/engine";
import {
  animatedFrame,
  apng,
  picture,
  png,
  premultiplied,
  rowsPng,
  still,
} from "./golden-stickers";

const S = 705_600_000;

const WIDE = 12_000;
const HIGH = 3_000;
/** The smooth colour of the oversized picture at (u, v), each 0 to 1. */
const smooth = (u: number, v: number) => [60 + 130 * u, 70 + 110 * v, 200 - 120 * u];

/** The oversized PNG: the smooth colour, with every other column lighter and darker by up to 50. */
function oversized(): Promise<Uint8Array> {
  const row = new Uint8Array(WIDE * 3);
  return rowsPng(WIDE, HIGH, (y) => {
    for (let x = 0; x < WIDE; x++) {
      const stripe = (x % 2 === 0 ? 50 : -50) * ((y + 0.5) / HIGH);
      const colour = smooth((x + 0.5) / WIDE, (y + 0.5) / HIGH);
      for (let c = 0; c < 3; c++) row[x * 3 + c] = Math.round((colour[c] as number) + stripe);
    }
    return row;
  });
}

/** `rgba` (its own size) laid into the middle of an output-size picture, cut at its edges. */
function centred(
  rgba: Uint8Array,
  from: { width: number; height: number },
  width: number,
  height: number,
): Image {
  const dx = (width - from.width) / 2;
  const dy = (height - from.height) / 2;
  const out = picture(width, height, (x, y) => {
    const sx = x - dx;
    const sy = y - dy;
    if (sx < 0 || sy < 0 || sx >= from.width || sy >= from.height) return [0, 0, 0, 0];
    return [...rgba.subarray((sy * from.width + sx) * 4, (sy * from.width + sx) * 4 + 4)];
  });
  return premultiplied(out, width, height);
}

export interface ImageGolden {
  images: Record<string, MediaImageData>;
  cases: Record<string, { layers: ReferenceLayer[] }>;
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
}

export async function imageGolden(
  base: Image,
  width: number,
  height: number,
): Promise<ImageGolden> {
  const file = (bytes: Uint8Array, animated = false): MediaImageData => ({
    file: new Blob([bytes as BlobPart], { type: "image/png" }),
    mime: "image/png",
    animated,
  });
  const stillRgba = still(width, height);
  const square = { width: height, height };
  const squareRgba = still(square.width, square.height);
  const tall = { width, height: height + 60 };
  const tallRgba = still(tall.width, tall.height);
  const frames = [0, 1, 2, 3].map((i) => animatedFrame(width, height, i));
  const images: Record<string, MediaImageData> = {
    [mediaImageKey("still")]: file(await png(stillRgba, width, height)),
    [mediaImageKey("square")]: file(await png(squareRgba, square.width, square.height)),
    [mediaImageKey("tall")]: file(await png(tallRgba, tall.width, tall.height)),
    [mediaImageKey("huge")]: file(await oversized()),
    [mediaImageKey("moving")]: file(await apng(frames, width, height, 5), true),
  };

  const clip: ReferenceLayer = { image: base, transform: toTransform({}) };
  const placed = toTransform({ x: -0.1, y: 0.08, scale: 0.8, rotation: -20, opacity: 0.85 });
  const layer = (
    name: string,
    image: Image,
    transform = toTransform({}),
    seconds = 0,
  ): ReferenceLayer => ({
    image,
    transform,
    sticker: { key: mediaImageKey(name), time: Math.round(seconds * S) },
  });
  const moving = (seconds: number, i: number) =>
    layer("moving", premultiplied(frames[i] as Uint8Array, width, height), placed, seconds);

  // The oversized picture fitted: the full width, a quarter of it high.
  const band = width / (WIDE / HIGH);
  const top = (height - band) / 2;
  const huge = picture(width, height, (x, y) =>
    y < top || y >= top + band
      ? [0, 0, 0, 0]
      : [...smooth((x + 0.5) / width, (y + 0.5 - top) / band).map(Math.round), 255],
  );

  return {
    images,
    cases: {
      "image: transparent picture placed and turned over a clip": {
        layers: [clip, layer("still", premultiplied(stillRgba, width, height), placed)],
      },
      "image: square transparent picture shown whole over a clip": {
        layers: [clip, layer("square", centred(squareRgba, square, width, height))],
      },
      "image: picture taller than the frame filling it": {
        layers: [
          clip,
          layer("tall", centred(tallRgba, tall, width, height), toTransform({ fit: "fill" })),
        ],
      },
      "image: oversized picture (12,000 × 3,000) scaled down": {
        layers: [clip, layer("huge", premultiplied(huge, width, height))],
      },
      "image: animated picture at 0.25 s (second frame)": { layers: [clip, moving(0.25, 1)] },
      "image: animated picture at 0.7 s (fourth frame)": { layers: [clip, moving(0.7, 3)] },
      "image: animated picture at 1.05 s (looped to the second frame)": {
        layers: [clip, moving(1.05, 1)],
      },
    },
    determinism: {
      "image: animated picture": (n) => [clip, layer("moving", base, placed, n / 30)],
    },
  };
}
