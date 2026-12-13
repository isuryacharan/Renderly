// Captions (S4.6, schema version 13): a caption clip sits on a caption track (a text track with
// `captions: true`) and holds a `captions` component: the words on screen, each with its own
// timing, and the words as they first arrived (recognised or imported), kept unchanged.
//
// Time. Word times are in the clip's source time, the same time `in` is in: a word at source
// time s shows at timeline time `start + clipOffset(s - in)`. A caption clip made for a picture
// or sound clip copies that clip's `start`, `in` and `speed` and is linked to it (the `link`
// component), so moving, trimming, splitting, retiming and deleting the source clip does the same
// to its captions with no caption-specific code: a trim hides words as it hides footage, and
// trimming back out shows them again. A caption clip of its own (an imported file) has
// `in = start` at creation, so its source time is timeline time.
//
// Pages and lines. `br` on a word starts a new line ("line") or page ("page") before it; the first
// word always starts a page. Pagination (`paginate`, the `captions.repaginate` command) writes the
// breaks from the clip's `paging` settings; an import writes them from the file's cues; the
// editor's split and merge set them by hand. Pages are derived from the words and cached per words
// array, so asking for the page at a time every frame is a binary search.
//
// Styling is not here. A caption clip's look will come from the `text` component (S4.3) and a
// caption style (S4.8, `captionStyle` items bound to the word timing and `emphasis`).

import { z } from "./zod";
import { registerComponent } from "./components";
import type { Clip, Sequence, Track } from "./schema";
import { clipEnd, clipTiming, sourceSpan } from "./timeline";
import { remapOf, remapRange, timingSpans } from "./remap";
import { clipOffset, sourceOffset } from "./timemap";
import { FLICKS_PER_SECOND } from "./time";

/** A word as shown: times in the clip's source time (flicks), `start <= end`. */
export const CaptionWord = z.strictObject({
  start: z.int().min(0),
  end: z.int().min(0),
  /** One word: no white space (words are joined with a space when shown). */
  text: z.string().regex(/^\S+$/u, "must be one word with no spaces"),
  /** Shown with the emphasis style (S4.8); left out when off. */
  emphasis: z.literal(true).optional(),
  /** Starts a new line or page before this word; left out to continue the line. */
  br: z.enum(["line", "page"]).optional(),
});

/** A word as it first arrived: never changed by an edit. */
export const OriginalWord = z.strictObject({
  start: z.int().min(0),
  end: z.int().min(0),
  text: z.string().min(1),
});

/** Default gap between words that starts a new page: 0.6 s. */
export const DEFAULT_PAUSE_GAP = (FLICKS_PER_SECOND * 3) / 5;

export const CaptionPaging = z.strictObject({
  /** Characters per line, spaces included. A longer single word gets a line of its own. */
  maxChars: z.int().min(4).max(200).default(42),
  /** Lines per page. */
  maxLines: z.int().min(1).max(4).default(2),
  /** A silence at least this long (flicks) between two words starts a new page; 0 never does. */
  pauseGap: z.int().min(0).default(DEFAULT_PAUSE_GAP),
  /** A word ending a sentence (. ! ? and their forms in other scripts) ends its page. */
  punctuation: z.boolean().default(true),
});

export type CaptionWordValue = z.infer<typeof CaptionWord>;
export type OriginalWordValue = z.infer<typeof OriginalWord>;
export type CaptionPagingValue = z.infer<typeof CaptionPaging>;

export const DEFAULT_PAGING: CaptionPagingValue = CaptionPaging.parse({});

/** A copy of a word with another break (none when `br` is undefined). */
export function withBreak(
  word: CaptionWordValue,
  br: CaptionWordValue["br"] | undefined,
): CaptionWordValue {
  return {
    start: word.start,
    end: word.end,
    text: word.text,
    ...(word.emphasis ? { emphasis: true as const } : {}),
    ...(br ? { br } : {}),
  };
}

/** Problems with a word list's order: each word inside itself, and none overlapping the next. */
export function wordOrderProblem(
  words: readonly { start: number; end: number }[],
): { index: number; message: string } | null {
  let previous = -Infinity;
  for (const [i, word] of words.entries()) {
    if (word.end < word.start) return { index: i, message: "ends before it starts" };
    if (word.start < previous)
      return { index: i, message: "starts before the word before it ends" };
    previous = word.end;
  }
  return null;
}

/**
 * The words of a caption clip (version 13). See the file comment for times, breaks and styling.
 * - `words`: what shows, in time order, never overlapping.
 * - `original`: the words as recognised or imported; no edit changes them.
 * - `paging`: the settings `captions.repaginate` breaks pages and lines with.
 * - `language`: a BCP 47 tag when known (direction, and the recogniser's language in S4.7).
 */
registerComponent(
  "captions",
  {
    words: z.array(CaptionWord).superRefine((words, ctx) => {
      const problem = wordOrderProblem(words);
      if (problem)
        ctx.addIssue({ code: "custom", path: [problem.index], message: problem.message });
    }),
    original: z.array(OriginalWord).default([]),
    paging: CaptionPaging.default(() => ({ ...DEFAULT_PAGING })),
    language: z.string().min(2).max(35).optional(),
  },
  { still: true },
);

export interface CaptionsComponent {
  type: "captions";
  words: CaptionWordValue[];
  original: OriginalWordValue[];
  paging: CaptionPagingValue;
  language?: string;
}

/** A clip's captions component, when it is a caption clip. */
export function captionsOf(clip: Pick<Clip, "components">): CaptionsComponent | undefined {
  return (clip.components as { type: string }[]).find((c) => c.type === "captions") as
    CaptionsComponent | undefined;
}

/** A track holding caption clips. */
export const isCaptionTrack = (track: Pick<Track, "kind"> & { captions?: boolean | undefined }) =>
  track.kind === "text" && track.captions === true;

// --- pagination ---

/** Sentence ends in Latin, Arabic, Devanagari, CJK and other scripts. */
const SENTENCE_END = /[.!?…؟۔।॥。！？]["'”’»)\]]*$/u;

/**
 * Line and page breaks for `words` under `paging`: one entry per word, undefined to continue the
 * line. Greedy: a word goes on the current line when it fits; otherwise on a new line, or a new
 * page when the page has its lines. A pause or a sentence end also starts a new page.
 */
export function paginate(
  words: readonly { start: number; end: number; text: string }[],
  paging: CaptionPagingValue,
): ("line" | "page" | undefined)[] {
  const out: ("line" | "page" | undefined)[] = [];
  let lineChars = 0;
  let lines = 0;
  for (const [i, word] of words.entries()) {
    const length = [...word.text].length;
    const previous = words[i - 1];
    let br: "line" | "page" | undefined;
    if (!previous) br = "page";
    else if (paging.pauseGap > 0 && word.start - previous.end >= paging.pauseGap) br = "page";
    else if (paging.punctuation && SENTENCE_END.test(previous.text)) br = "page";
    else if (lineChars + 1 + length > paging.maxChars)
      br = lines < paging.maxLines ? "line" : "page";
    if (br === "page") {
      lines = 1;
      lineChars = length;
    } else if (br === "line") {
      lines++;
      lineChars = length;
    } else lineChars += 1 + length;
    out.push(i === 0 ? undefined : br);
  }
  return out;
}

// --- pages ---

export interface CaptionPage {
  /** Its place among the clip's pages. */
  index: number;
  /** Its words: indices [from, to) into `words`. */
  from: number;
  to: number;
  /** The word index each line starts at. */
  lines: number[];
  /** Source time from its first word's start to its last word's end. */
  start: number;
  end: number;
}

const pageCache = new WeakMap<readonly CaptionWordValue[], CaptionPage[]>();

/** The pages of a word list (cached per list: project data is never changed in place). */
export function pagesOf(words: readonly CaptionWordValue[]): CaptionPage[] {
  let pages = pageCache.get(words);
  if (pages) return pages;
  pages = [];
  let page: CaptionPage | undefined;
  for (const [i, word] of words.entries()) {
    if (!page || word.br === "page") {
      page = {
        index: pages.length,
        from: i,
        to: i + 1,
        lines: [i],
        start: word.start,
        end: word.end,
      };
      pages.push(page);
    } else {
      if (word.br === "line") page.lines.push(i);
      page.to = i + 1;
      page.end = Math.max(page.end, word.end);
    }
  }
  pageCache.set(words, pages);
  return pages;
}

/** A page's text: words joined by spaces, lines by "\n". */
export function pageText(words: readonly CaptionWordValue[], page: CaptionPage): string {
  return pageLines(words, page)
    .map((line) => line.join(" "))
    .join("\n");
}

/** A page's lines, each a list of word texts. */
export function pageLines(words: readonly CaptionWordValue[], page: CaptionPage): string[][] {
  const out: string[][] = [];
  for (let l = 0; l < page.lines.length; l++) {
    const from = page.lines[l] ?? page.from;
    const to = page.lines[l + 1] ?? page.to;
    out.push(words.slice(from, to).map((w) => w.text));
  }
  return out;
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

// --- clip time ---

type TimedClip = Pick<Clip, "start" | "duration" | "in" | "speed" | "components">;

/** Source time (the words' time) at timeline time `t` in a caption clip. */
export function captionSourceAt(clip: TimedClip, t: number): number {
  return clip.in + Math.round(sourceOffset(clipTiming(clip), t - clip.start));
}

/** Timeline time of source time `s` in a caption clip (not clamped to the clip). */
export function captionTimeOf(clip: TimedClip, s: number): number {
  return clip.start + Math.round(clipOffset(clipTiming(clip), s - clip.in));
}

/** The source time a clip shows: [in, in + span). */
function windowOf(clip: TimedClip): readonly [number, number] {
  const remap = remapOf(clip);
  if (!remap) return [clip.in, clip.in + sourceSpan(clip)];
  const [low, high] = remapRange(remap, clip.duration);
  return [low, high + 1];
}

/** The clip's pages that show inside it (overlap its source window), in order. */
export function visiblePages(clip: TimedClip): CaptionPage[] {
  const captions = captionsOf(clip);
  if (!captions) return [];
  const pages = pagesOf(captions.words);
  const [from, to] = windowOf(clip);
  // Pages are in time order: binary search the first that ends after `from`.
  let first = lastAtOrBefore(pages, from, (p) => p.start);
  if (first < 0 || (pages[first]?.end ?? from) <= from) first++;
  const out: CaptionPage[] = [];
  for (const page of pages.slice(Math.max(0, first))) {
    if (page.start >= to) break;
    if (page.end > from || (page.start === page.end && page.start >= from)) out.push(page);
  }
  return out;
}

/**
 * When a caption clip shows a page, in timeline time and inside the clip: once, or as often as a
 * remapped clip (S9.6) passes it.
 */
export function captionPageSpans(
  clip: TimedClip,
  page: CaptionPage,
): { start: number; end: number }[] {
  return timingSpans(clipTiming(clip), page.start - clip.in, page.end - clip.in).map(([a, b]) => {
    const start = Math.max(clip.start, clip.start + a);
    return { start, end: Math.max(start, Math.min(clipEnd(clip), clip.start + b)) };
  });
}

/** The page on screen at timeline time `t`: binary search, for every frame. */
export function captionPageAt(clip: TimedClip, t: number): CaptionPage | undefined {
  if (t < clip.start || t >= clipEnd(clip)) return undefined;
  const captions = captionsOf(clip);
  if (!captions) return undefined;
  const pages = pagesOf(captions.words);
  const s = captionSourceAt(clip, t);
  const i = lastAtOrBefore(pages, s, (p) => p.start);
  const page = pages[i];
  return page && s < page.end ? page : undefined;
}

/** The index of the word being spoken at timeline time `t`, if any. */
export function captionWordAt(clip: TimedClip, t: number): number | undefined {
  if (t < clip.start || t >= clipEnd(clip)) return undefined;
  const captions = captionsOf(clip);
  if (!captions) return undefined;
  const s = captionSourceAt(clip, t);
  const i = lastAtOrBefore(captions.words, s, (w) => w.start);
  const word = captions.words[i];
  return word && s < word.end ? i : undefined;
}

/** A page of a sequence's captions, with its place on the timeline (clamped to its clip). */
export interface TimelinePage {
  track: string;
  clip: string;
  page: CaptionPage;
  start: number;
  end: number;
}

/** Every caption page shown on a sequence's caption tracks, in timeline order. */
export function sequenceCaptionPages(
  sequence: Pick<Sequence, "tracks">,
  trackIds?: readonly string[],
): TimelinePage[] {
  const out: TimelinePage[] = [];
  for (const track of sequence.tracks) {
    if (!isCaptionTrack(track) || (trackIds && !trackIds.includes(track.id))) continue;
    for (const clip of track.clips) {
      for (const page of visiblePages(clip)) {
        for (const { start, end } of captionPageSpans(clip, page))
          out.push({ track: track.id, clip: clip.id, page, start, end });
      }
    }
  }
  // Most sequences have one caption track: already in order then.
  if (out.some((p, i) => i > 0 && p.start < (out[i - 1]?.start ?? 0)))
    out.sort((a, b) => a.start - b.start);
  return out;
}

/** The entry of `pages` (from `sequenceCaptionPages`) on screen at `t`, by binary search. */
export function timelinePageAt(pages: readonly TimelinePage[], t: number): number {
  const i = lastAtOrBefore(pages, t, (p) => p.start);
  const page = pages[i];
  return page && t < page.end ? i : -1;
}
