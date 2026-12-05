// Long audio in windows: the model hears at most 30 s at a time, so a long track is recognised
// window by window. A word cut by a window's end would be heard only in part, so the last few
// seconds of every window but the last are not trusted: words that end in that tail are dropped,
// and the next window starts where the last kept word ended, so they are heard again whole and
// with their context. Every word is kept exactly once and windows advance by at least
// WINDOW - TAIL seconds when the speech allows, or by the end of the last kept word otherwise.
// Pure: no model, no audio.

/** Seconds of audio the model hears at once (Whisper's input). */
export const WINDOW_SECONDS = 30;
/** The end of a window whose words are recognised again by the next window. */
export const TAIL_SECONDS = 5;
/** A window never advances by less than this, so a stream of very short words still ends. */
export const MIN_ADVANCE_SECONDS = 1;

/** A word in seconds of media time. */
export interface TimedWord {
  text: string;
  start: number;
  end: number;
  confidence: number;
}

export interface Settled {
  /** Words of this window to keep, in order. */
  kept: TimedWord[];
  /** Where the next window starts, in seconds; equal to `end` for the last window. */
  next: number;
}

/**
 * Which of a window's words to keep and where the next window starts. `words` are the window's
 * words in media time; the window is [start, end), `last` when it reaches the end of the audio.
 */
export function settleWindow(
  words: readonly TimedWord[],
  start: number,
  end: number,
  last: boolean,
): Settled {
  // Words outside the window (a model can place one past the audio's end) are clamped into it.
  const inside = words
    .map((w) => {
      const s = Math.min(Math.max(w.start, start), end);
      return { ...w, start: s, end: Math.min(Math.max(w.end, s), end) };
    })
    .filter((w) => w.text.length > 0);
  if (last) return { kept: inside, next: end };
  const cutoff = end - TAIL_SECONDS;
  const kept: TimedWord[] = [];
  for (const word of inside) {
    if (word.end > cutoff) break;
    kept.push(word);
  }
  const lastEnd = kept.at(-1)?.end;
  // No word before the tail: the window held no speech that ended in time (music, silence, one
  // long run of speech): move on to the tail, whose words the next window hears.
  const next = lastEnd === undefined ? cutoff : Math.max(lastEnd, start + MIN_ADVANCE_SECONDS);
  return { kept, next };
}
