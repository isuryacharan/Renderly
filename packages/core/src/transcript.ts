// The transcript of a sequence (S11.5, decision 0060): the words its clips play, in timeline
// order, and the words of the same recordings that were cut out. Derived, never stored: the words
// belong to the media (the recogniser's, kept in the analysis cache), the clips say which of them
// play and when, and a word of a recording in the sequence that no clip plays is a removed one.
//
// A word belongs to the clip that plays its middle. Clips are heard as captions hear them
// (caption-generate.ts), except that a locked or captioned clip is still shown.
//
// Also here: turning chosen words into the stretches of time `words.remove` takes out, cut at the
// quietest moment around the words; and finding filler words and silences to review.

import { captionWordsFrom } from "./caption-generate";
import { isRemapped } from "./remap";
import { isReversed } from "./reverse";
import type { Clip, Project, Sequence } from "./schema";
import { FLICKS_PER_SECOND, flicksPerFrame } from "./time";
import { clipEnd, clipTiming, sourceSpan } from "./timeline";
import { clipOffset, sourceOffset } from "./timemap";

/** What was heard in one audio stream of a media item, in media time. */
export interface Speech {
  media: string;
  stream: number;
  language?: string;
  words: readonly { start: number; end: number; text: string }[];
}

export const speechKey = (media: string, stream: number) => `${media}:${stream}`;

/** A clip whose sound the transcript reads. */
export interface SpeechClip {
  clip: string;
  track: string;
  media: string;
  stream: number;
  /** The media time it plays. */
  range: { start: number; end: number };
}

/** A word of a recording, whichever clip plays it (the id of a removed one). */
export const wordKey = (w: Pick<TranscriptWord, "media" | "stream" | "index">) =>
  `${speechKey(w.media, w.stream)}:${w.index}`;

export interface TranscriptWord {
  /** `<clip>:<index>`, or `<media>:<stream>:<index>` for a removed word: unique in a transcript. */
  id: string;
  text: string;
  /** The clip that plays it; for a removed word the clip beside the cut. */
  clip: string;
  track: string;
  media: string;
  stream: number;
  /** Its place among the stream's words. */
  index: number;
  /** Media time. */
  source: { start: number; end: number };
  /** Timeline time, inside the clip; for a removed word both are where it would go. */
  start: number;
  end: number;
  removed?: { side: "after" | "before"; from: number; to: number };
}

/** Words of one track that belong together: up to a pause, a clip of other footage, or a length. */
export interface TranscriptParagraph {
  id: string;
  track: string;
  start: number;
  words: TranscriptWord[];
}

export type SpeechSkip = "reversed" | "remapped" | "compound";

export interface SequenceTranscript {
  paragraphs: TranscriptParagraph[];
  /** Every word in the order shown, removed ones included. */
  words: TranscriptWord[];
  /** The words that play, by start time: for following playback. */
  spoken: TranscriptWord[];
}

type AnyComponent = { type: string } & Record<string, unknown>;
const componentOf = (clip: Pick<Clip, "components">, type: string) =>
  (clip.components as AnyComponent[]).find((c) => c.type === type);

/** The clips of a sequence whose speech is read, and those that could speak but are left out. */
export function speechClips(
  project: Project,
  sequence: Sequence,
): { clips: SpeechClip[]; skipped: { clip: string; reason: SpeechSkip }[] } {
  const clips: SpeechClip[] = [];
  const skipped: { clip: string; reason: SpeechSkip }[] = [];
  for (const track of sequence.tracks) {
    if ((track.kind !== "video" && track.kind !== "audio") || track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.enabled || clip.speed === 0) continue;
      if (clip.sequence !== undefined) {
        skipped.push({ clip: clip.id, reason: "compound" });
        continue;
      }
      const media = project.media.find((m) => m.id === clip.media);
      const sound = componentOf(clip, "audio");
      if (!media?.audio || sound?.["enabled"] === false) continue;
      if (isReversed(clip)) {
        skipped.push({ clip: clip.id, reason: "reversed" });
        continue;
      }
      if (isRemapped(clip)) {
        skipped.push({ clip: clip.id, reason: "remapped" });
        continue;
      }
      clips.push({
        clip: clip.id,
        track: track.id,
        media: media.id,
        stream: Math.min(Number(sound?.["stream"] ?? 0), (media.audio.streams ?? 1) - 1),
        range: { start: clip.in, end: clip.in + sourceSpan(clip) },
      });
    }
  }
  return { clips, skipped };
}

const middle = (w: { start: number; end: number }) => (w.start + w.end) / 2;
/** A pause this long starts a new paragraph. */
const PARAGRAPH_PAUSE = FLICKS_PER_SECOND;
/** After this many words a sentence end starts a new one. */
const PARAGRAPH_WORDS = 50;
const SENTENCE_END = /[.!?…؟۔।॥。！？]["'”’»)\]]*$/u;
export const endsSentence = (text: string) => SENTENCE_END.test(text);

const cleaned = new WeakMap<Speech["words"], ReturnType<typeof captionWordsFrom>>();
/** One word each, in order, never overlapping (cached per list). */
function wordsOf(speech: Speech) {
  let words = cleaned.get(speech.words);
  if (!words) cleaned.set(speech.words, (words = captionWordsFrom(speech.words)));
  return words;
}

/** The first index of a sorted list whose value is at least `t`. */
function lowerBound<T>(list: readonly T[], t: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid] as T) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The transcript of a sequence from what was heard in its media (by `speechKey`). */
export function transcriptOf(
  project: Project,
  sequenceId: string,
  speech: ReadonlyMap<string, Speech>,
): SequenceTranscript {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) return { paragraphs: [], words: [], spoken: [] };
  const byId = new Map(sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const heard = speechClips(project, sequence).clips;
  /** Removed words by clip and side. */
  const beside = new Map<string, TranscriptWord[]>();
  const streams = new Map<string, SpeechClip[]>();
  for (const c of heard) {
    const key = speechKey(c.media, c.stream);
    streams.set(key, [...(streams.get(key) ?? []), c]);
  }
  for (const [key, clips] of streams) {
    const found = speech.get(key);
    if (!found) continue;
    const words = wordsOf(found);
    // The stretches of the recording no clip plays, each beside the clip it was cut from: the
    // one that ends where it starts, else the one that starts where it ends.
    const sorted = [...clips].sort((a, b) => a.range.start - b.range.start);
    const gaps: { from: number; to: number; clip: SpeechClip; side: "after" | "before" }[] = [];
    const duration = project.media.find((m) => m.id === found.media)?.duration ?? 0;
    let at = 0;
    let last: SpeechClip | undefined;
    for (const clip of sorted) {
      if (clip.range.start > at)
        gaps.push({
          from: at,
          to: clip.range.start,
          ...(last ? { clip: last, side: "after" } : { clip, side: "before" }),
        });
      if (clip.range.end > at || !last) {
        at = Math.max(at, clip.range.end);
        last = clip;
      }
    }
    if (last && at < duration) gaps.push({ from: at, to: duration, clip: last, side: "after" });
    for (const gap of gaps) {
      const clip = byId.get(gap.clip.clip) as Clip;
      const t = gap.side === "after" ? clipEnd(clip) : clip.start;
      const list: TranscriptWord[] = [];
      for (
        let i = lowerBound(words, gap.from, middle);
        i < words.length && middle(words[i] as { start: number; end: number }) < gap.to;
        i++
      ) {
        const word = words[i] as (typeof words)[number];
        list.push({
          id: `${key}:${i}`,
          text: word.text,
          clip: clip.id,
          track: gap.clip.track,
          media: found.media,
          stream: found.stream,
          index: i,
          source: { start: word.start, end: word.end },
          start: t,
          end: t,
          removed: { side: gap.side, from: gap.from, to: gap.to },
        });
      }
      if (list.length > 0) beside.set(`${clip.id}:${gap.side}`, list);
    }
  }

  const paragraphs: TranscriptParagraph[] = [];
  for (const track of sequence.tracks) {
    let open: TranscriptParagraph | undefined;
    let previous: TranscriptWord | undefined;
    const add = (word: TranscriptWord) => {
      const breaks =
        !open ||
        !previous ||
        word.media !== previous.media ||
        (!word.removed && !previous.removed && word.start - previous.end >= PARAGRAPH_PAUSE) ||
        (open.words.length >= PARAGRAPH_WORDS && SENTENCE_END.test(previous.text));
      if (breaks || !open) {
        open = { id: word.id, track: track.id, start: word.start, words: [] };
        paragraphs.push(open);
      }
      open.words.push(word);
      previous = word;
    };
    for (const entry of heard.filter((c) => c.track === track.id)) {
      const found = speech.get(speechKey(entry.media, entry.stream));
      if (!found) continue;
      const clip = byId.get(entry.clip) as Clip;
      const words = wordsOf(found);
      const timing = clipTiming(clip);
      const time = (s: number) =>
        clip.start +
        Math.min(clip.duration, Math.max(0, Math.round(clipOffset(timing, s - clip.in))));
      beside.get(`${clip.id}:before`)?.forEach(add);
      for (
        let i = lowerBound(words, entry.range.start, middle);
        i < words.length && middle(words[i] as { start: number; end: number }) < entry.range.end;
        i++
      ) {
        const word = words[i] as (typeof words)[number];
        add({
          id: `${clip.id}:${i}`,
          text: word.text,
          clip: clip.id,
          track: track.id,
          media: found.media,
          stream: found.stream,
          index: i,
          source: { start: word.start, end: word.end },
          start: time(word.start),
          end: time(word.end),
        });
      }
      beside.get(`${clip.id}:after`)?.forEach(add);
    }
  }
  paragraphs.sort((a, b) => a.start - b.start);
  const words = paragraphs.flatMap((p) => p.words);
  const spoken = words.filter((w) => !w.removed).sort((a, b) => a.start - b.start);
  return { paragraphs, words, spoken };
}

/** The word being spoken at `t`, or the last one before it; undefined before the first. */
export function spokenAt(
  transcript: Pick<SequenceTranscript, "spoken">,
  t: number,
): TranscriptWord | undefined {
  return transcript.spoken[lowerBound(transcript.spoken, t + 1, (w) => w.start) - 1];
}

// --- cut points ---

/**
 * How loud a stretch of a media stream is (0 to 1, media flicks), or null when it is not known
 * yet: the waveform's peaks.
 */
export type LevelOf = (media: string, stream: number, from: number, to: number) => number | null;

const MS = FLICKS_PER_SECOND / 1000;
/** Recognised times are this far off at most, as a rule: the cut is looked for this far around. */
const SLACK = 80 * MS;
/** Sound under this share of the speech's own level counts as quiet. */
const QUIET = 0.12;
/** Of a long pause beside deleted words, this much at most goes or stays with them. */
const BREATH = 200 * MS;
/** A wordless end of a clip no longer than this goes with the words beside it. */
const EDGE = 500 * MS;
/** How much sound around a frame edge says how quiet a cut there is. */
const LISTEN = 10 * MS;

interface CutContext {
  clip: Clip;
  stream: number;
  media: string;
  frame: number;
  level: LevelOf | undefined;
}

/**
 * The frame edge in [lo, hi] (media time) with the least sound around it, the one nearest `ideal`
 * among equals; timeline time. Without a frame edge inside, the nearest one.
 */
function quietest(c: CutContext, lo: number, hi: number, ideal: number): number {
  const timing = clipTiming(c.clip);
  const time = (s: number) => c.clip.start + clipOffset(timing, s - c.clip.in);
  const source = (t: number) => c.clip.in + sourceOffset(timing, t - c.clip.start);
  const clamp = (t: number) => Math.min(clipEnd(c.clip), Math.max(c.clip.start, t));
  const target = time(ideal);
  let best = clamp(Math.round(target / c.frame) * c.frame);
  let bestLevel = Infinity;
  let bestDistance = Infinity;
  const first = Math.ceil(time(lo) / c.frame) * c.frame;
  for (let t = first; t <= time(hi); t += c.frame) {
    const s = source(t);
    const level = c.level?.(c.media, c.stream, s - LISTEN, s + LISTEN) ?? 0;
    const distance = Math.abs(t - target);
    if (level < bestLevel || (level === bestLevel && distance < bestDistance)) {
      best = clamp(t);
      bestLevel = level;
      bestDistance = distance;
    }
  }
  return best;
}

/** How far under a word's own peak its ends may fall and still be the word, not the pause. */
const FAINT = 0.06;
/** What is kept of the quiet around a word: soft sounds at its ends. */
const TAIL = 30 * MS;
/** Quiet this long inside a word is no part of one: longer than any stop in speech. */
const GAP = 200 * MS;

/**
 * The same words without the pauses in them. Recognisers stretch a word over the pause beside it,
 * up to the next word and often into its first sound, which would hide the pause and put cuts in
 * the wrong place. A word keeps the longest stretch it sounds in; what sounds beyond the pause
 * goes to the word it touches there. Words whose sound is not known stay as they are.
 */
export function soundingSpeech(speech: Speech, level: LevelOf): Speech {
  const at = (from: number, to: number) => level(speech.media, speech.stream, from, to);
  const words = speech.words.map((w) => ({ ...w }));
  words.forEach((word, i) => {
    const peak = at(word.start, word.end);
    if (!peak) return;
    const parts: { start: number; end: number }[] = [];
    for (let s = word.start; s < word.end; s += LISTEN) {
      const end = Math.min(word.end, s + LISTEN);
      if ((at(s, end) ?? 1) <= peak * FAINT) continue;
      const last = parts.at(-1);
      if (last && s - last.end < GAP) last.end = end;
      else parts.push({ start: s, end });
    }
    const length = (p: { start: number; end: number }) => p.end - p.start;
    const own = parts.reduce<(typeof parts)[number] | undefined>(
      (a, b) => (a && length(a) >= length(b) ? a : b),
      undefined,
    );
    if (!own) return;
    const [first, last] = [parts[0], parts.at(-1)];
    const [before, next] = [words[i - 1], words[i + 1]];
    if (first && first !== own && before && word.start - before.end < SLACK)
      before.end = Math.max(before.end, first.end);
    if (last && last !== own && next && next.start - word.end < SLACK)
      next.start = Math.min(next.start, last.start);
    word.start = Math.max(word.start, own.start - TAIL);
    word.end = Math.min(word.end, own.end + TAIL);
  });
  return { ...speech, words };
}

export interface WordCuts {
  clips: string[];
  ranges: { from: number; to: number }[];
  /** Unlinked sound with no speech in the transcript: it plays on through the cuts. */
  keep: string[];
  words: number;
  /** Words someone else says at the same time, which go too. */
  also: TranscriptWord[];
}

/**
 * The `words.remove` payload (but the sequence) that deletes the chosen words. Runs of words that
 * follow each other go as one stretch, the pauses between them included. At the ends of a run:
 * the pause before it stays and the pause after it goes, but for a breath, and both cuts are at
 * the quietest frame there.
 */
export function cutsForWords(
  project: Project,
  sequenceId: string,
  transcript: SequenceTranscript,
  chosen: ReadonlySet<string>,
  level?: LevelOf,
): WordCuts {
  const sequence = project.sequences.find((s) => s.id === sequenceId) as Sequence;
  const frame = flicksPerFrame(sequence.fps);
  const byId = new Map(sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const ranges: { from: number; to: number }[] = [];
  const clips = new Set<string>();
  let count = 0;
  const perTrack = wordsByTrack(transcript);
  for (const words of perTrack.values()) {
    for (let i = 0; i < words.length; i++) {
      if (!chosen.has((words[i] as TranscriptWord).id)) continue;
      let j = i;
      while (
        j + 1 < words.length &&
        chosen.has((words[j + 1] as TranscriptWord).id) &&
        follows(byId, words[j] as TranscriptWord, words[j + 1] as TranscriptWord)
      )
        j++;
      const run = words.slice(i, j + 1);
      const a = run[0] as TranscriptWord;
      const b = run[run.length - 1] as TranscriptWord;
      const before = words[i - 1];
      const next = words[j + 1];
      const context = (w: TranscriptWord): CutContext => ({
        clip: byId.get(w.clip) as Clip,
        media: w.media,
        stream: w.stream,
        frame,
        level,
      });
      ranges.push({
        from: leadingCut(context(a), a, before?.clip === a.clip ? before : undefined),
        to: trailingCut(context(b), b, next?.clip === b.clip ? next : undefined),
      });
      for (const w of run) clips.add(w.clip);
      count += run.length;
      i = j;
    }
  }
  const merged = mergeRanges(ranges);
  const inside = (w: TranscriptWord) =>
    merged.some((r) => (w.start + w.end) / 2 >= r.from && (w.start + w.end) / 2 < r.to);
  return {
    clips: [...clips],
    ranges: merged,
    keep: bedsIn(sequence, transcript),
    words: count,
    also: transcript.spoken.filter((w) => !chosen.has(w.id) && inside(w)),
  };
}

function wordsByTrack(transcript: SequenceTranscript): Map<string, TranscriptWord[]> {
  const out = new Map<string, TranscriptWord[]>();
  for (const word of transcript.spoken) {
    const list = out.get(word.track);
    if (list) list.push(word);
    else out.set(word.track, [word]);
  }
  return out;
}

const half = (w: TranscriptWord) => (w.source.end - w.source.start) / 2;

function leadingCut(
  c: CutContext,
  word: TranscriptWord,
  before: TranscriptWord | undefined,
): number {
  const s = word.source.start;
  const start = c.clip.in;
  if (!before && s - start <= EDGE) return c.clip.start;
  const floor = before ? before.source.end : start;
  // Words that touch are looked between a little into both.
  const lo = Math.max(
    start,
    s - floor < SLACK ? floor - Math.min(SLACK, before ? half(before) : 0) : s - BREATH,
    floor - SLACK,
  );
  return quietest(c, lo, s + Math.min(SLACK, half(word)), (Math.max(floor, s - BREATH) + s) / 2);
}

function trailingCut(
  c: CutContext,
  word: TranscriptWord,
  next: TranscriptWord | undefined,
): number {
  const e = word.source.end;
  const end = c.clip.in + sourceSpan(c.clip);
  if (!next) {
    if (end - e <= EDGE) return clipEnd(c.clip);
    return quietest(c, e - Math.min(SLACK, half(word)), e + BREATH, e + BREATH / 2);
  }
  const s = next.source.start;
  const lo = s - e < SLACK ? e - Math.min(SLACK, half(word)) : Math.max(e, s - BREATH);
  return quietest(
    c,
    lo,
    Math.min(end, s + (s - e < SLACK ? Math.min(SLACK, half(next)) : 0)),
    (Math.max(e, s - BREATH) + s) / 2,
  );
}

/** Whether nothing but a pause or a cut lies between two words of a track. */
function follows(byId: ReadonlyMap<string, Clip>, a: TranscriptWord, b: TranscriptWord): boolean {
  if (a.clip === b.clip) return true;
  const [left, right] = [byId.get(a.clip), byId.get(b.clip)];
  return left !== undefined && right !== undefined && clipEnd(left) === right.start;
}

function mergeRanges(ranges: readonly { from: number; to: number }[]) {
  const out: { from: number; to: number }[] = [];
  for (const r of [...ranges].sort((a, b) => a.from - b.from)) {
    if (r.from >= r.to) continue;
    const last = out.at(-1);
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** Unlinked clips on sound tracks that say nothing in the transcript: music and room tone. */
function bedsIn(sequence: Sequence, transcript: SequenceTranscript): string[] {
  const speaks = new Set(transcript.spoken.map((w) => w.clip));
  return sequence.tracks
    .filter((t) => t.kind === "audio")
    .flatMap((t) => t.clips)
    .filter((c) => !speaks.has(c.id) && componentOf(c, "link") === undefined)
    .map((c) => c.id);
}

/**
 * The `words.restore` payload (but the sequence) that brings the chosen removed words back, each
 * run with the pause around it up to a breath; a run that reaches the end of its cut brings all of
 * it, so the cut closes exactly.
 */
export function restoresForWords(
  project: Project,
  sequenceId: string,
  transcript: SequenceTranscript,
  chosen: ReadonlySet<string>,
  level?: LevelOf,
): {
  restore: { clip: string; side: "after" | "before"; from: number; to: number }[];
  words: number;
} {
  const sequence = project.sequences.find((s) => s.id === sequenceId) as Sequence;
  const frame = flicksPerFrame(sequence.fps);
  const byId = new Map(sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const restore: { clip: string; side: "after" | "before"; from: number; to: number }[] = [];
  const removed = transcript.words.filter((w) => w.removed);
  const sameCut = (a: TranscriptWord | undefined, b: TranscriptWord) =>
    a !== undefined &&
    a.clip === b.clip &&
    a.removed?.side === b.removed?.side &&
    a.index + 1 === b.index;
  let words = 0;
  for (let i = 0; i < removed.length; i++) {
    const a = removed[i] as TranscriptWord;
    if (!chosen.has(a.id) || !a.removed) continue;
    let j = i;
    while (
      removed[j + 1] &&
      chosen.has((removed[j + 1] as TranscriptWord).id) &&
      sameCut(removed[j], removed[j + 1] as TranscriptWord)
    )
      j++;
    const b = removed[j] as TranscriptWord;
    const before = sameCut(removed[i - 1], a) ? removed[i - 1] : undefined;
    const next = removed[j + 1];
    const after = next && sameCut(b, next) ? next : undefined;
    const clip = byId.get(a.clip) as Clip;
    const context = { clip, media: a.media, stream: a.stream, frame, level };
    const gap = a.removed;
    words += j - i + 1;
    i = j;
    // With no removed word before or after them inside the cut, the words take its whole end,
    // unless that is the rest of the recording: then a breath.
    const media = project.media.find((m) => m.id === a.media);
    const from =
      before !== undefined
        ? between(context, before, a)
        : gap.from === 0
          ? Math.max(0, a.source.start - BREATH)
          : gap.from;
    const to =
      after !== undefined
        ? between(context, b, after)
        : gap.to === media?.duration
          ? Math.min(gap.to, b.source.end + BREATH)
          : gap.to;
    restore.push({
      clip: a.clip,
      side: gap.side,
      from: Math.max(gap.from, Math.round(from)),
      to: Math.min(gap.to, Math.round(to)),
    });
  }
  return { restore, words };
}

/** The quietest place between two removed words, media time (their clip does not play there). */
function between(c: CutContext, a: TranscriptWord, b: TranscriptWord): number {
  const lo = a.source.end - Math.min(SLACK, half(a));
  const hi = b.source.start + Math.min(SLACK, half(b));
  const ideal = (a.source.end + b.source.start) / 2;
  let best = ideal;
  let bestLevel = Infinity;
  for (let s = lo; s <= hi; s += LISTEN) {
    const level = c.level?.(c.media, c.stream, s - LISTEN, s + LISTEN) ?? 0;
    if (
      level < bestLevel ||
      (level === bestLevel && Math.abs(s - ideal) < Math.abs(best - ideal))
    ) {
      best = s;
      bestLevel = level;
    }
  }
  return best;
}

// --- review: filler words and silences ---

/** Hesitation sounds, which are never meant: any language, then some languages' own. */
const SOUNDS = /^(u+h*m+|u+h+|e+r+m*|e+h+m+|a+h+m*|h+m+|m{2,}|mhm|ä+h*m*|e+u+h+|ö+h*m*)$/u;
/** Words that fill as often as they mean something: found, but not ticked. */
const PHRASES: Record<string, readonly string[]> = {
  en: ["you know", "i mean", "sort of", "kind of", "like", "basically", "actually", "literally"],
  de: ["sozusagen", "halt", "quasi"],
  fr: ["du coup", "en fait", "genre", "tu vois"],
  es: ["o sea", "es decir", "este"],
};

export type ReviewItem =
  | {
      id: string;
      /** The word it is at, whatever clip plays it: what was decided about it outlives cuts. */
      at: string;
      kind: "filler";
      text: string;
      words: TranscriptWord[];
      start: number;
      end: number;
      /** Ticked when the list opens. */
      sure: boolean;
    }
  | {
      id: string;
      /** The word it follows, whatever clip plays it. */
      at: string;
      kind: "silence";
      clip: string;
      start: number;
      end: number;
      /** What to take out: the silence but for the pause that stays. */
      cut: { from: number; to: number };
      sure: boolean;
    };

const plain = (text: string) =>
  text.toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

export interface ReviewOptions {
  /** Shortest silence listed, in flicks. */
  minSilence: number;
  /** How much of a silence stays, in flicks. */
  keepSilence: number;
  level?: LevelOf;
  /** The language heard in a stream (`speechKey`), for its filler phrases. */
  language?: (key: string) => string | undefined;
}

export const DEFAULT_REVIEW = {
  minSilence: 0.7 * FLICKS_PER_SECOND,
  keepSilence: 0.25 * FLICKS_PER_SECOND,
};

/**
 * Filler words and silences in the words that play, in timeline order. Where other speech sounds
 * during a silence it is none. With levels known, a silence is the longest quiet stretch between
 * two words, against how loud the words are; a pause that is not quiet is not listed.
 */
export function reviewOf(
  project: Project,
  sequenceId: string,
  transcript: SequenceTranscript,
  options: ReviewOptions,
): ReviewItem[] {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) return [];
  const frame = flicksPerFrame(sequence.fps);
  const byId = new Map(sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const items: ReviewItem[] = [];
  const perTrack = wordsByTrack(transcript);
  const loud = new Map<string, number>();
  const speechLevel = (word: TranscriptWord): number => {
    const key = speechKey(word.media, word.stream);
    let value = loud.get(key);
    if (value === undefined) {
      const levels = transcript.spoken
        .filter((w) => speechKey(w.media, w.stream) === key)
        .slice(0, 400)
        .map((w) => options.level?.(w.media, w.stream, w.source.start, w.source.end) ?? 0)
        .sort((a, b) => a - b);
      loud.set(key, (value = levels[levels.length >> 1] ?? 0));
    }
    return value;
  };
  for (const words of perTrack.values()) {
    for (let i = 0; i < words.length; i++) {
      const word = words[i] as TranscriptWord;
      const text = plain(word.text);
      const filler = (n: number, sure: boolean) => {
        const run = words.slice(i, i + n);
        items.push({
          id: word.id,
          at: wordKey(word),
          kind: "filler",
          text: run.map((w) => w.text).join(" "),
          words: run,
          start: word.start,
          end: (run.at(-1) as TranscriptWord).end,
          sure,
        });
      };
      if (SOUNDS.test(text)) filler(1, true);
      else {
        const language = options.language?.(speechKey(word.media, word.stream)) ?? "";
        const phrase = (PHRASES[language] ?? [])
          .map((p) => p.split(" "))
          .sort((a, b) => b.length - a.length)
          .find((p) => p.every((x, k) => plain(words[i + k]?.text ?? "") === x));
        if (phrase) {
          filler(phrase.length, false);
          i += phrase.length - 1;
        }
        // A word said twice by mistake: the first goes.
        else if (text && text === plain(words[i + 1]?.text ?? "") && !endsSentence(word.text))
          filler(1, false);
      }
    }
    for (let i = 0; i + 1 < words.length; i++) {
      const a = words[i] as TranscriptWord;
      const b = words[i + 1] as TranscriptWord;
      if (a.clip !== b.clip) continue;
      const clip = byId.get(a.clip) as Clip;
      const quiet = quietStretch(a, b, speechLevel(a), options.level);
      if (!quiet) continue;
      const timing = clipTiming(clip);
      const time = (s: number) => clip.start + clipOffset(timing, s - clip.in);
      const [start, end] = [Math.round(time(quiet.from)), Math.round(time(quiet.to))];
      if (end - start < options.minSilence) continue;
      if (transcript.spoken.some((w) => w.track !== a.track && w.start < end && w.end > start))
        continue;
      const pad = options.keepSilence / 2;
      const from = Math.ceil((start + pad) / frame) * frame;
      const to = Math.floor((end - pad) / frame) * frame;
      if (to - from < frame) continue;
      items.push({
        id: `silence:${a.id}`,
        at: `silence:${wordKey(a)}`,
        kind: "silence",
        clip: a.clip,
        start,
        end,
        cut: { from, to },
        sure: true,
      });
    }
  }
  return items.sort((a, b) => a.start - b.start);
}

/**
 * The longest quiet stretch between two words, media time; the whole pause without levels.
 */
function quietStretch(
  a: TranscriptWord,
  b: TranscriptWord,
  loud: number,
  level: LevelOf | undefined,
): { from: number; to: number } | null {
  const [from, to] = [a.source.end, b.source.start];
  if (to <= from) return null;
  if (!level || level(a.media, a.stream, from, to) === null) return { from, to };
  let best: { from: number; to: number } | null = null;
  let open: number | null = null;
  for (let s = from; s < to; s += LISTEN) {
    const end = Math.min(to, s + LISTEN);
    const quiet = (level(a.media, a.stream, s, end) ?? 0) <= loud * QUIET;
    if (quiet) open ??= s;
    if ((!quiet || end === to) && open !== null) {
      const stop = quiet ? end : s;
      if (!best || stop - open > best.to - best.from) best = { from: open, to: stop };
      open = null;
    }
  }
  return best;
}

/** The `words.remove` payload (but the sequence) for the reviewed items chosen, as one step. */
export function cutsForReview(
  project: Project,
  sequenceId: string,
  transcript: SequenceTranscript,
  items: readonly ReviewItem[],
  level?: LevelOf,
): WordCuts {
  const words = new Set(
    items.flatMap((i) => (i.kind === "filler" ? i.words.map((w) => w.id) : [])),
  );
  const cuts = cutsForWords(project, sequenceId, transcript, words, level);
  const silences = items.filter((i) => i.kind === "silence");
  return {
    ...cuts,
    clips: [...new Set([...cuts.clips, ...silences.map((i) => i.clip)])],
    ranges: mergeRanges([...cuts.ranges, ...silences.map((i) => i.cut)]),
  };
}
