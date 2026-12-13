// The transcript panel's own arithmetic (S11.5): what is selected, what a sentence is, and which
// runs of removed words show as one chip. Pure, over the words in the order shown.

import { endsSentence, FLICKS_PER_SECOND, type TranscriptWord } from "@renderly/core";

/** A time as minutes and seconds. */
export const clock = (flicks: number) => {
  const total = Math.floor(flicks / FLICKS_PER_SECOND);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** A length in seconds, to a tenth. */
export const seconds = (flicks: number) => (flicks / FLICKS_PER_SECOND).toFixed(1);

/** Words by their index in the order shown, both ends included. */
export interface Span {
  from: number;
  to: number;
}

/** What is selected, by word ids: where it started and where it was taken to. */
export interface Selection {
  anchor: string;
  focus: string;
}

/** The words a selection covers now, or null when one of its ends is gone. */
export function selectedSpan(
  order: ReadonlyMap<string, number>,
  selection: Selection | null,
): Span | null {
  const a = selection && order.get(selection.anchor);
  const b = selection && order.get(selection.focus);
  if (a == null || b == null) return null;
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

/** The sentence around a word, within `bounds` (its paragraph). */
export function sentenceAt(words: readonly TranscriptWord[], at: number, bounds: Span): Span {
  const ends = (i: number) => endsSentence(words[i]?.text ?? "");
  let from = at;
  while (from > bounds.from && !ends(from - 1)) from--;
  let to = at;
  while (to < bounds.to && !ends(to)) to++;
  return { from, to };
}

/** More removed words in a row than this show as one chip. */
export const CHIP_WORDS = 8;

/** The pieces of a paragraph as drawn: a word, or a long run of removed words. */
export function piecesOf(
  words: readonly TranscriptWord[],
  open: ReadonlySet<string>,
): ({ word: number } | { run: Span })[] {
  const out: ({ word: number } | { run: Span })[] = [];
  for (let i = 0; i < words.length; i++) {
    let j = i;
    while (words[i]?.removed && words[j + 1]?.removed) j++;
    const long = j - i + 1 > CHIP_WORDS && !words.slice(i, j + 1).some((w) => open.has(w.id));
    if (long) out.push({ run: { from: i, to: j } });
    else for (let k = i; k <= j; k++) out.push({ word: k });
    i = j;
  }
  return out;
}
