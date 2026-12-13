// Which frame of an animated picture shows at a time (pack stickers and images as media), and the
// names and sizes of images as media (decision 0064). Pure: the page uses it too.

import type { Size } from "./layout";

/** Flicks per microsecond. */
const FLICKS_PER_US = 705.6;

/** The frame of an animated picture shown at `us` microseconds (looping, or held at the end). */
export function frameIndexAt(ends: readonly number[], us: number, loop: boolean): number {
  const total = ends[ends.length - 1] ?? 0;
  if (ends.length <= 1 || total <= 0) return 0;
  const t = loop ? ((us % total) + total) % total : Math.min(Math.max(0, us), total - 1);
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t < (ends[mid] as number)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** A picture's time (flicks) in microseconds, rounded down: the same integer everywhere. */
export const stickerMicros = (time: number) => Math.floor(time / FLICKS_PER_US);

/** An image shown at a time: what a draw's `sticker` holds. */
export interface ImageUse {
  key: string;
  time: number;
}

/** The key a draw names media item `media`'s image by (as `pack/item@version` names a sticker). */
export const mediaImageKey = (media: string) => `media:${media}`;
export const isMediaImageKey = (key: string) => key.startsWith("media:");

/** The longer side and the pixels an image keeps. */
export const MAX_SIDE = 8192;
export const MAX_PIXELS = 32_000_000;

/** The size an image is kept at: as it is, or scaled down to the limits with its shape. */
export function keptSize(size: Size, maxSide = MAX_SIDE, maxPixels = MAX_PIXELS): Size {
  const scale = Math.min(
    1,
    maxSide / Math.max(size.width, size.height),
    Math.sqrt(maxPixels / (size.width * size.height)),
  );
  if (scale === 1) return { width: size.width, height: size.height };
  return {
    width: Math.max(1, Math.min(maxSide, Math.round(size.width * scale))),
    height: Math.max(1, Math.min(maxSide, Math.round(size.height * scale))),
  };
}
