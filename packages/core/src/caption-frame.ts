// A caption clip at a time (S4.8): its page on screen as a text the text path draws. Pure: the
// same clip, style and time always give the same text, so a frame rendered cold equals the frame
// reached by playing (AGENTS rule 4).
//
// The page's words become the content (words joined by spaces, lines by line breaks, as `br`
// says), styled by the base style with the emphasis style over emphasised words. The style's page
// animations run over the page's own time (as a text clip's in and out run over the clip's), and
// its word animators get the words' times and the source time now (text-animation.ts).

import { captionsOf, pagesOf, type CaptionWordValue } from "./captions";
import {
  captionBaseStyle,
  captionStyleKey,
  DEFAULT_CAPTION_STYLE,
  type CaptionStyleRefValue,
  type CaptionStyleValue,
} from "./caption-style";
import type { Clip } from "./schema";
import { mergeStyle, type TextComponent, type TextSpan } from "./text";
import {
  activeTextAnimations,
  type ActiveTextAnimation,
  type FrameCaption,
  type FrameCaptionWord,
  type TextAnimationSlots,
} from "./text-animation";
import type { TextStyleValue } from "./text-schema";
import { clipTiming } from "./timeline";
import { clipOffset, sourceOffset, type ClipTiming } from "./timemap";

/** A caption clip as the graph keeps it (`GraphText.caption`). */
export interface GraphCaption {
  words: CaptionWordValue[];
  /** The clip's `in` and timing: source time (the words' time) from clip time. */
  in: number;
  timing: ClipTiming;
  style: CaptionStyleValue;
  /** The style's item (pack/item@version) when it came from one; none: the default style. */
  key?: string;
  /** The clip has a `text` component whose style it is drawn with, whatever the caption style. */
  ownStyle?: true;
}

/**
 * How a caption clip's style is found: its item's style, or undefined when it is not at hand
 * (the clip then draws in the default style).
 */
export type CaptionStyleResolver = (ref: CaptionStyleRefValue) => CaptionStyleValue | undefined;

/** The graph's caption data and base text style for a caption clip, or undefined for others. */
export function captionGraphOf(
  clip: Pick<Clip, "in" | "duration" | "speed" | "components">,
  resolve?: CaptionStyleResolver,
): { caption: GraphCaption; style: TextStyleValue } | undefined {
  const captions = captionsOf(clip);
  if (!captions) return undefined;
  const ref = (clip.components as { type: string }[]).find((c) => c.type === "captionStyle") as
    (CaptionStyleRefValue & { type: string }) | undefined;
  const plain = ref ? { pack: ref.pack, item: ref.item, version: ref.version } : undefined;
  const found = plain ? resolve?.(plain) : undefined;
  const style = found ?? DEFAULT_CAPTION_STYLE;
  // The clip's own text style, when it has one, wins over the style's base.
  const own = (clip.components as { type: string }[]).find((c) => c.type === "text") as
    TextComponent | undefined;
  return {
    caption: {
      words: captions.words,
      in: clip.in,
      timing: clipTiming(clip),
      style,
      ...(found && plain ? { key: captionStyleKey(plain) } : {}),
      ...(own ? { ownStyle: true as const } : {}),
    },
    style: own ? own.style : captionBaseStyle(style),
  };
}

/** The last index in a sorted list whose key is <= t, or -1. */
function lastAtOrBefore<T>(list: readonly T[], t: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const item = list[mid];
    if (item !== undefined && key(item) <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** What a caption shows at a time: content, spans, the page's animations and the words. */
export interface CaptionFrame {
  content: string;
  spans: TextSpan[];
  animations: ActiveTextAnimation[];
  caption: FrameCaption;
}

/**
 * A caption clip's page at clip time `t` with `base` as its text style, or null between pages.
 * With `show: "word"` only the active word shows, and its page animations run over that word's
 * turn (until the next word starts).
 */
export function captionFrameAt(
  graph: GraphCaption,
  base: TextStyleValue,
  t: number,
): CaptionFrame | null {
  const s = graph.in + Math.round(sourceOffset(graph.timing, t));
  const words = graph.words;
  const pages = pagesOf(words);
  const page = pages[lastAtOrBefore(pages, s, (p) => p.start)];
  if (!page || s >= page.end) return null;
  let active = page.from;
  while (active + 1 < page.to && (words[active + 1] as CaptionWordValue).start <= s) active++;
  const style = graph.style;
  const one = style.show === "word";
  const from = one ? active : page.from;
  const to = one ? active + 1 : page.to;

  // Content and each word's range in it.
  let content = "";
  const shown: FrameCaptionWord[] = [];
  for (let i = from; i < to; i++) {
    const word = words[i] as CaptionWordValue;
    if (i > from) content += page.lines.includes(i) ? "\n" : " ";
    shown.push({
      start: content.length,
      end: content.length + word.text.length,
      from: word.start,
      to: word.end,
      emphasis: word.emphasis === true,
    });
    content += word.text;
  }

  // Spans: the base style, the emphasis style over emphasised words.
  const spans: TextSpan[] = [];
  const emphasised = style.emphasis ? mergeStyle(base, style.emphasis) : base;
  let at = 0;
  for (const word of shown) {
    if (!word.emphasis || !style.emphasis) continue;
    if (word.start > at) spans.push({ start: at, end: word.start, style: base });
    spans.push({ start: word.start, end: word.end, style: emphasised });
    at = word.end;
  }
  if (at < content.length) spans.push({ start: at, end: content.length, style: base });

  // The page's in and out animations over its own time on the clip.
  const clipTime = (source: number) => Math.round(clipOffset(graph.timing, source - graph.in));
  const span = one
    ? [
        (words[active] as CaptionWordValue).start,
        active + 1 < page.to ? (words[active + 1] as CaptionWordValue).start : page.end,
      ]
    : [page.start, page.end];
  const pageStart = clipTime(span[0] as number);
  const pageLength = Math.max(1, clipTime(span[1] as number) - pageStart);
  const slots: TextAnimationSlots = {};
  if (style.pageIn)
    slots.in = { duration: style.pageIn.duration, animators: style.pageIn.animators };
  if (style.pageOut)
    slots.out = { duration: style.pageOut.duration, animators: style.pageOut.animators };
  const animations = activeTextAnimations(
    slots,
    Math.min(pageLength - 1, Math.max(0, t - pageStart)),
    pageLength,
  );
  return {
    content,
    spans,
    animations,
    caption: {
      words: shown,
      time: style.words.length > 0 ? s : 0,
      active: style.words.length > 0 ? active - from : 0,
      animators: style.words,
      placement: style.placement,
    },
  };
}

/**
 * Clip times at which a caption clip shows each of its pages (their starts, within the clip of
 * `duration`): an export or the golden page makes sure each page's fonts are loaded first.
 */
export function captionPageTimes(graph: GraphCaption, duration: number): number[] {
  const out: number[] = [];
  for (const page of pagesOf(graph.words)) {
    const t = Math.round(clipOffset(graph.timing, page.start - graph.in));
    if (t >= 0 && t < duration) out.push(t);
  }
  return out;
}
