// Generating captions (S4.7): every clip in scope is transcribed, one after another, as one job
// (combined progress, one cancel); only when all of them finished are the words turned into
// caption clips, by one `captions.generate` command (one undo step). A cancel or a failure
// dispatches nothing, so the project and its undo history stay as they were, and the analysis
// cache only keeps transcripts that finished (the speech service's rule).
//
// Which clips and which source ranges: core `captionSources`. A range is answered from the
// cache when the whole file, or that range, was transcribed before by the same model in the
// same language.

import type { TranscribeOptions, TranscribeResult } from "@renderly/ai";
import type { AnalysisCache } from "@renderly/storage";
import {
  createId,
  flicksToSeconds,
  type CaptionSource,
  type Command,
  type JobResult,
  type JobStart,
} from "@renderly/core";

/** A clip to transcribe with its file. */
export interface PlannedSource extends CaptionSource {
  file: Blob;
  fingerprint: TranscribeOptions["fingerprint"];
}

/** What was heard in one clip's range. */
export interface HeardClip {
  source: CaptionSource;
  result: TranscribeResult;
}

export type Transcribe = (options: TranscribeOptions) => JobStart<TranscribeResult>;

/**
 * One job transcribing every source in turn. Progress is in seconds of sound over all of them
 * (`detail` names the clip being heard, "1/3"); a cancel stops the one running and starts no
 * other.
 */
export function transcribeSources(
  sources: readonly PlannedSource[],
  options: {
    language: string;
    model: string;
    cache?: AnalysisCache;
    transcribe: Transcribe;
  },
): JobStart<HeardClip[]> {
  return (report) => {
    const seconds = sources.map((s) => flicksToSeconds(s.range.end - s.range.start));
    const total = seconds.reduce((a, b) => a + b, 0);
    let cancelled = false;
    let stop: (() => void) | null = null;
    const done = (async (): Promise<JobResult<HeardClip[]>> => {
      const heard: HeardClip[] = [];
      let before = 0;
      for (const [i, source] of sources.entries()) {
        if (cancelled) return { ok: false, reason: "cancelled" };
        const own = seconds[i] ?? 0;
        const detail = `${i + 1}/${sources.length}`;
        report({ done: before, total, detail });
        const task = options.transcribe({
          media: source.file,
          fingerprint: source.fingerprint,
          stream: source.stream,
          range: source.range,
          language: options.language,
          model: options.model,
          ...(options.cache ? { cache: options.cache } : {}),
        })((p) => {
          const share = p.total > 0 && p.detail !== "loading" ? Math.min(1, p.done / p.total) : 0;
          report({ done: before + own * share, total, detail });
        });
        stop = task.cancel;
        if (cancelled) task.cancel();
        const result = await task.done;
        stop = null;
        if (!result.ok) return result;
        heard.push({ source, result: result.value });
        before += own;
      }
      if (cancelled) return { ok: false, reason: "cancelled" };
      report({ done: total, total });
      return { ok: true, value: heard };
    })().catch((error: unknown): JobResult<HeardClip[]> => ({
      ok: false,
      reason: "failed",
      message: error instanceof Error ? error.message : String(error),
    }));
    return {
      done,
      cancel: () => {
        cancelled = true;
        stop?.();
      },
    };
  };
}

/**
 * The command that adds what was heard, or null when no words were heard at all. New ids (caption
 * clips, link groups, caption tracks) are made here, so the command itself is deterministic.
 */
export function generateCommand(sequence: string, heard: readonly HeardClip[]): Command | null {
  const clips = heard
    .filter((h) => h.result.words.length > 0)
    .map((h) => ({
      clip: h.source.clip,
      id: createId(),
      group: createId(),
      words: h.result.words.map(({ start, end, text }) => ({ start, end, text })),
      ...(h.result.language && h.result.language.length >= 2
        ? { language: h.result.language }
        : {}),
    }));
  if (clips.length === 0) return null;
  return {
    type: "captions.generate",
    payload: { sequence, clips, tracks: clips.map(() => createId()) },
  };
}
