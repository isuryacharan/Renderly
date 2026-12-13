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
  type CaptionLookValue,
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
import { timingSpans } from "./remap";
import { sourceOffset, type ClipTiming } from "./timemap";

/** A caption clip as the graph keeps it (`GraphText.caption`). */
export interface GraphCaption {
  words: CaptionWordValue[];
  /** The clip's `in` and timing: source time (the words' time) from clip time. */
  in: number;
  timing: ClipTiming;
  /**
   * The style's item, when the clip names one: its key (pack/item@version) and the pinned content
   * hash of its pack ("" for the app's own packs). The style itself is pack data the renderer is
   * given by key (engine `TextLayouts.item`, like text animations); none, or not given: the
   * default style.
   */
  item?: { key: string; hash: string };
  /** The clip has a `text` component whose style it is drawn with, whatever the caption style. */
  ownStyle?: true;
  /** The clip's own changes over its style (`captionLook`), when it has any. */
  look?: CaptionLookValue;
}

/** A clip's `captionLook`, when it changes anything. */
export function captionLookOf(clip: Pick<Clip, "components">): CaptionLookValue | undefined {
  const found = (clip.components as { type: string }[]).find((c) => c.type === "captionLook") as
    (CaptionLookValue & { type: string }) | undefined;
  if (!found) return undefined;
  const style = found.style ?? {};
  const placement = found.placement ?? {};
  if (Object.keys(style).length === 0 && Object.keys(placement).length === 0) return undefined;
  return { style, placement };
}

/**
 * How a caption style is found from its item's key and pinned hash: its style, or undefined when
 * it is not at hand (the clip then draws in the default style).
 */
export type CaptionStyleResolver = (key: string, hash: string) => CaptionStyleValue | undefined;

/**
 * The graph's caption data and text style for a caption clip, or undefined for others. The text
 * style is the clip's own `text` style when it has one, else the default style's base (the
 * renderer uses its style's base instead: `captionStyleOfGraph`). `packs` are the project's
 * pinned packs, for the item's hash.
 */
export function captionGraphOf(
  clip: Pick<Clip, "in" | "duration" | "speed" | "components">,
  packs: readonly { id: string; version: string; hash: string }[] = [],
): { caption: GraphCaption; style: TextStyleValue } | undefined {
  const captions = captionsOf(clip);
  if (!captions) return undefined;
  const ref = (clip.components as { type: string }[]).find((c) => c.type === "captionStyle") as
    (CaptionStyleRefValue & { type: string }) | undefined;
  const plain = ref ? { pack: ref.pack, item: ref.item, version: ref.version } : undefined;
  const pin = plain
    ? packs.find((p) => p.id === plain.pack && p.version === plain.version)
    : undefined;
  // The clip's own text style, when it has one, wins over the style's base.
  const own = (clip.components as { type: string }[]).find((c) => c.type === "text") as
    TextComponent | undefined;
  const look = captionLookOf(clip);
  return {
    caption: {
      words: captions.words,
      in: clip.in,
      timing: clipTiming(clip),
      ...(plain ? { item: { key: captionStyleKey(plain), hash: pin?.hash ?? "" } } : {}),
      ...(own ? { ownStyle: true as const } : {}),
      ...(look ? { look } : {}),
    },
    style: own ? own.style : captionBaseStyle(DEFAULT_CAPTION_STYLE),
  };
}

/** A caption's style: its item's, found by `resolve`, else the default. */
export function captionStyleOfGraph(
  graph: GraphCaption,
  resolve?: CaptionStyleResolver,
): CaptionStyleValue {
  const item = graph.item;
  return (item ? resolve?.(item.key, item.hash) : undefined) ?? DEFAULT_CAPTION_STYLE;
}

/**
 * The text style a caption draws its words in: the clip's own text style, else its style's base;
 * then the clip's `captionLook` changes over it.
 */
export function captionTextStyle(
  graph: GraphCaption,
  own: TextStyleValue,
  style: CaptionStyleValue,
): TextStyleValue {
  const base = graph.ownStyle ? own : captionBaseStyle(style);
  return graph.look ? mergeStyle(base, graph.look.style) : base;
}

/** Where a caption sits: its style's placement with the clip's own changes over it. */
export function captionPlacementOf(
  graph: Pick<GraphCaption, "look">,
  style: CaptionStyleValue,
): CaptionStyleValue["placement"] {
  if (!graph.look) return style.placement;
  const own = Object.entries(graph.look.placement).filter(([, v]) => v !== undefined);
  return { ...style.placement, ...Object.fromEntries(own) };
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
  style: CaptionStyleValue,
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
  const span = one
    ? [
        (words[active] as CaptionWordValue).start,
        active + 1 < page.to ? (words[active + 1] as CaptionWordValue).start : page.end,
      ]
    : [page.start, page.end];
  // A remapped clip (S9.6) may show the page several times: the one `t` is in.
  const times = timingSpans(
    graph.timing,
    (span[0] as number) - graph.in,
    (span[1] as number) - graph.in,
  );
  const [pageStart, pageEnd] = times.find(([a, b]) => t >= a && t < b) ?? times[0] ?? [t, t + 1];
  const pageLength = Math.max(1, pageEnd - pageStart);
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
      placement: captionPlacementOf(graph, style),
      ...(graph.item ? { item: `${graph.item.key}#${graph.item.hash}` } : {}),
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
    const a = page.start - graph.in;
    for (const [t] of timingSpans(graph.timing, a, Math.max(a + 1, page.end - graph.in)))
      if (t >= 0 && t < duration) out.push(t);
  }
  return out;
}
