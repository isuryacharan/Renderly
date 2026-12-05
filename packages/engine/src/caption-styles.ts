// Caption style items (S4.8) as the core draws them: a `captionStyle` pack item (seconds, as pack
// authors write them) becomes core's `CaptionStyleValue` (integer flicks). The renderer is given
// the items by key like other text items (`TextLayouts.setItem`) and converts them here when a
// caption draws (`TextLayouts.captionStyle`); the editor converts here for the fonts it needs.

import { CaptionStyle, FLICKS_PER_SECOND, type CaptionStyleValue } from "@renderly/core";

/** The fields of a `captionStyle` item that draw (its library fields are left out). */
export interface CaptionStyleItemData {
  base?: unknown;
  emphasis?: unknown;
  words?: ({ duration?: number } & Record<string, unknown>)[];
  pageIn?: { duration: number; animators: unknown[] };
  pageOut?: { duration: number; animators: unknown[] };
  placement?: unknown;
  show?: "page" | "word";
}

const flicks = (seconds: number) => Math.max(1, Math.round(seconds * FLICKS_PER_SECOND));

/** A validated item's style; throws when it does not fit core's schema (a bug in one of them). */
export function captionStyleFromItem(item: CaptionStyleItemData): CaptionStyleValue {
  const page = (p: CaptionStyleItemData["pageIn"]) =>
    p ? { duration: flicks(p.duration), animators: p.animators } : undefined;
  return CaptionStyle.parse({
    ...(item.base !== undefined ? { base: item.base } : {}),
    ...(item.emphasis !== undefined ? { emphasis: item.emphasis } : {}),
    words: (item.words ?? []).map(({ duration, ...rest }) => ({
      ...rest,
      ...(duration !== undefined ? { duration: flicks(duration) } : {}),
    })),
    ...(item.pageIn ? { pageIn: page(item.pageIn) } : {}),
    ...(item.pageOut ? { pageOut: page(item.pageOut) } : {}),
    ...(item.placement !== undefined ? { placement: item.placement } : {}),
    ...(item.show ? { show: item.show } : {}),
  });
}
