// What was heard in the recordings of the open sequence (S11.5): the transcripts the project's
// analysis cache already holds, whatever asked for them (the transcription window, generated
// captions). Nothing is transcribed here. Looked up again when a transcription ends.

import { keptSpeech, modelSize, SPEECH_MODELS, type HeardSpeech } from "@renderly/ai";
import {
  speechClips,
  speechKey,
  type MediaItem,
  type Project,
  type Sequence,
  type Speech,
  type SpeechSkip,
} from "@renderly/core";
import type { AnalysisCache } from "@renderly/storage";
import { useEffect, useMemo, useState } from "react";
import { speech } from "../ai/speech";

/** The largest model first: what it heard is the most right. */
const MODELS = [...SPEECH_MODELS].sort((a, b) => modelSize(b) - modelSize(a)).map((m) => m.id);

export interface Recording {
  key: string;
  item: MediaItem;
  stream: number;
  /** undefined while it is looked up; null when nothing is known. */
  heard: HeardSpeech | null | undefined;
}

export function useSequenceSpeech(
  project: Project,
  sequence: Sequence | undefined,
  cache: AnalysisCache,
  visible: boolean,
): {
  recordings: Recording[];
  words: ReadonlyMap<string, Speech>;
  skipped: { clip: string; reason: SpeechSkip }[];
} {
  const { streams, skipped } = useMemo(() => {
    const found = sequence ? speechClips(project, sequence) : { clips: [], skipped: [] };
    const streams = new Map<string, { item: MediaItem; stream: number }>();
    for (const c of found.clips) {
      const item = project.media.find((m) => m.id === c.media);
      if (item) streams.set(speechKey(c.media, c.stream), { item, stream: c.stream });
    }
    return { streams, skipped: found.skipped };
  }, [project, sequence]);
  const [heard, setHeard] = useState<ReadonlyMap<string, HeardSpeech | null>>(new Map());

  // A transcription that ended may have left new words.
  const [ended, setEnded] = useState(0);
  useEffect(() => {
    const running = () => speech.models().reduce((n, m) => n + m.inUse, 0);
    let before = running();
    return speech.subscribe(() => {
      const now = running();
      if (now < before) setEnded((n) => n + 1);
      before = now;
    });
  }, []);

  const wanted = [...streams.keys()].sort().join(" ");
  useEffect(() => {
    if (!visible) return;
    let stale = false;
    void Promise.all(
      [...streams].map(async ([key, { item, stream }]) => {
        const found = await keptSpeech(cache, item.fingerprint, stream, MODELS).catch(() => null);
        return [key, found] as const;
      }),
    ).then((found) => {
      if (!stale) setHeard(new Map(found));
    });
    return () => {
      stale = true;
    };
    // `wanted` stands for `streams`, which is made again on every edit.
  }, [wanted, cache, visible, ended]);

  const words = useMemo(() => {
    const out = new Map<string, Speech>();
    for (const [key, { item, stream }] of streams) {
      const found = heard.get(key);
      if (found)
        out.set(key, {
          media: item.id,
          stream,
          language: found.transcript.language,
          words: found.transcript.words,
        });
    }
    return out;
  }, [wanted, heard]);

  return {
    recordings: [...streams].map(([key, s]) => ({ key, ...s, heard: heard.get(key) })),
    words,
    skipped,
  };
}
