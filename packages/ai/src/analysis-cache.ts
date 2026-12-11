// Transcripts in the project's analysis cache (decision 0047): what a model heard in a media
// file, kept so asking again is instant. The key is the media's fingerprint and stream, the model
// and its content hash (another copy or version never reuses old words), the language asked for
// and the range of media time. Only finished transcripts are kept: a cancelled or failed job
// writes nothing.

import { speechMaterial, type AnalysisCache, type AnalysisKey } from "@renderly/storage";
import type { Transcript } from "./transcript";

export interface MediaFingerprint {
  size: number;
  modified: number;
  head: string;
}

export interface TranscriptKey {
  fingerprint: MediaFingerprint;
  stream: number;
  model: { id: string; hash: string };
  /** What was asked for: a language code, or "auto". */
  language: string;
  /** Media time in flicks; null for the whole file. */
  range: { start: number; end: number } | null;
}

/** The analysis cache key a transcript is kept under. */
export function transcriptKey(key: TranscriptKey): AnalysisKey {
  return {
    media: { fingerprint: key.fingerprint, stream: key.stream },
    ...speechMaterial(key.model, key.language, key.range),
  };
}

/**
 * The kept transcript for `key`, or null. A range is also answered from a transcript of the
 * whole file, by the words that start inside it.
 */
export async function readTranscript(
  cache: AnalysisCache,
  key: TranscriptKey,
): Promise<Transcript | null> {
  const exact = await cache.getJson<Transcript>(transcriptKey(key));
  if (exact || !key.range) return exact;
  const whole = await cache.getJson<Transcript>(transcriptKey({ ...key, range: null }));
  if (!whole) return null;
  const { start, end } = key.range;
  return { ...whole, words: whole.words.filter((w) => w.start >= start && w.start < end) };
}

/** Keeps a finished transcript (in the writer tab; false elsewhere). */
export function writeTranscript(
  cache: AnalysisCache,
  key: TranscriptKey,
  transcript: Transcript,
): Promise<boolean> {
  return cache.putJson(transcriptKey(key), transcript);
}
