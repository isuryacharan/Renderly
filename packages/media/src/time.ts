// Time at the media boundary. Renderly stores time as integer flicks (1/705,600,000 s); mediabunny
// and WebCodecs use floating-point seconds and microseconds. Conversion happens only here.

export const FLICKS_PER_SECOND = 705_600_000;

/** Integer flicks. Every frame rate in common use is a whole number of flicks per frame. */
export type Flicks = number;

export function secondsToFlicks(seconds: number): Flicks {
  return Math.round(seconds * FLICKS_PER_SECOND);
}

export function flicksToSeconds(flicks: Flicks): number {
  return flicks / FLICKS_PER_SECOND;
}

/**
 * Container timestamps are rational numbers stored as doubles, so a frame that starts exactly at
 * `t` may come back a fraction of a nanosecond late. Lookups ask for "the frame showing at t", so
 * they add this margin. It is far below any real frame interval.
 */
const LOOKUP_MARGIN_SECONDS = 1e-6;

/** Source time in flicks (0 = the first frame) to a container lookup time in seconds. */
export function lookupSeconds(time: Flicks, firstTimestamp: number): number {
  return firstTimestamp + flicksToSeconds(time) + LOOKUP_MARGIN_SECONDS;
}

/** Container timestamp in seconds to source time in flicks (0 = the first frame). */
export function sourceFlicks(timestamp: number, firstTimestamp: number): Flicks {
  return secondsToFlicks(timestamp - firstTimestamp);
}

// --- read backwards (S9.5, decision 0052) ---
//
// Reversed time counts down from `reverse`: `reverse - source time`. A frame shown over source
// [f, f + d) is shown over reversed (reverse - f - d, reverse - f]. A clip's cuts sit exactly on
// frame edges, where rounding decides which frame shows, and many files (WebM, MKV) round frame
// times to a millisecond. So edges have a millisecond of slack towards the frame that is about to
// show.

/** The slack at frame edges read backwards: one millisecond. */
export const REVERSE_MARGIN: Flicks = FLICKS_PER_SECOND / 1000;

/** Reversed time to a container lookup time in seconds; never before the first frame. */
export const reversedLookup = (reverse: Flicks, time: Flicks, firstTimestamp: number): number =>
  lookupSeconds(Math.max(0, reverse - time - REVERSE_MARGIN), firstTimestamp);

/**
 * The reversed interval of a frame at source [at, at + duration): `time` a margin early, and no
 * later than `from` when given (the first frame of a read shows from the read's start); `start` is
 * where it truly starts.
 */
export function reversedInterval(
  at: Flicks,
  duration: Flicks,
  reverse: Flicks,
  from = Infinity,
): { time: Flicks; duration: Flicks; start: Flicks } {
  const start = reverse - at - duration;
  const time = Math.min(start - REVERSE_MARGIN, from);
  return { time, duration: start + duration - time, start };
}
