// Transcripts in the project's analysis cache (decision 0049): what a model heard in a media
// file, kept so asking again is instant. The key is the media's fingerprint and stream, the model
// and its content hash (another copy or version never reuses old words), the language asked for
// and the range of media time. Only finished transcripts are kept: a cancelled or failed job
// writes nothing.

import {
  speechMaterial,
  type AnalysisCache,
  type AnalysisKey,
  type KeyMaterial,
} from "@renderly/storage";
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

/** What is known of the speech in one stream, from whatever was heard in it before. */
export interface HeardSpeech {
  transcript: Transcript;
  /** The whole recording was heard; otherwise only the stretches asked for (captions of clips). */
  whole: boolean;
}

/**
 * The best transcript kept for a stream, whatever model and language it was asked with: one of the
 * whole recording before stretches of it, the model named first in `models` (catalogue order)
 * before others. Stretches heard by the same model in the same language are put together.
 */
export async function keptSpeech(
  cache: AnalysisCache,
  fingerprint: MediaFingerprint,
  stream: number,
  models: readonly string[],
): Promise<HeardSpeech | null> {
  const kept = await cache.listJson<Transcript>("speech", { fingerprint, stream });
  return bestSpeech(kept, models);
}

/** `keptSpeech`'s choice among entries (pure). */
export function bestSpeech(
  kept: readonly {
    key: Pick<KeyMaterial, "model" | "params" | "at">;
    value: Transcript;
  }[],
  models: readonly string[],
): HeardSpeech | null {
  const rank = (id: string | undefined) => {
    const i = models.indexOf(id ?? "");
    return i < 0 ? models.length : i;
  };
  const words = (t: Transcript) => t.words.length;
  const whole = kept
    .filter((k) => k.key.at === null)
    .sort(
      (a, b) => rank(a.key.model?.id) - rank(b.key.model?.id) || words(b.value) - words(a.value),
    )[0];
  if (whole && words(whole.value) > 0) return { transcript: whole.value, whole: true };
  const groups = new Map<string, { start: number; end: number; value: Transcript }[]>();
  for (const { key, value } of kept) {
    if (!key.at || !("start" in key.at)) continue;
    const id = `${key.model?.id}:${key.model?.revision}:${String(key.params["language"])}`;
    groups.set(id, [...(groups.get(id) ?? []), { ...key.at, value }]);
  }
  const joined = [...groups.values()].map((parts) => {
    const out: Transcript["words"] = [];
    let heard = 0;
    let end = -Infinity;
    for (const part of parts.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (part.end <= end) continue;
      const from = Math.max(part.start, end);
      out.push(...part.value.words.filter((w) => w.start >= from));
      heard += part.end - from;
      end = part.end;
    }
    return { heard, transcript: { ...(parts[0] as (typeof parts)[0]).value, words: out } };
  });
  const best = joined.sort(
    (a, b) => b.heard - a.heard || rank(a.transcript.model.id) - rank(b.transcript.model.id),
  )[0];
  if (best && best.transcript.words.length > 0)
    return { transcript: best.transcript, whole: false };
  return whole ? { transcript: whole.value, whole: true } : null;
}
