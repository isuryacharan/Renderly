// Ducking in the editor (S8.3, decision 0053): finds when somebody speaks in the voice's files (a
// job for each, its result kept in the analysis cache), puts that on the timeline as the clips
// play it now, and writes the music's volume keyframes with one `audio.duck`. The settings are
// kept in this browser; whose voice it is belongs to the open project and is not kept.

import {
  clipEnd,
  duckingVoices,
  duckProblem,
  FLICKS_PER_SECOND,
  isDucked,
  speechOnTimeline,
  type AudioVoice,
  type Clip,
  type DuckShape,
  type DuckVoice,
  type JobResult,
  type Jobs,
  type MediaItem,
  type ProjectStore,
  type Sequence,
  type Track,
  type ViewStore,
} from "@renderly/core";
import {
  createBeatFinder,
  SPEECH_MODEL,
  type BeatFinder,
  type SpeechAnalysis,
} from "@renderly/audio";
import type { AnalysisCache, AnalysisKey } from "@renderly/storage";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";
import type { Outcome } from "./noise";

const KEY = "renderly:ducking:v1";
const SEC = FLICKS_PER_SECOND;

export const DUCK_DEFAULTS: Readonly<DuckShape> = {
  amount: 12,
  fadeDown: 0.3 * SEC,
  fadeUp: 0.6 * SEC,
  hold: SEC,
};
/** What each setting may be. */
export const DUCK_RANGES: Readonly<Record<keyof DuckShape, readonly [number, number]>> = {
  amount: [1, 40],
  fadeDown: [0, 3 * SEC],
  fadeUp: [0, 5 * SEC],
  hold: [0, 5 * SEC],
};

/** The settings last used in this browser; anything missing or out of range is the default. */
export function readShape(): DuckShape {
  const shape = { ...DUCK_DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
    if (raw?.["version"] !== 1) return shape;
    for (const key of Object.keys(shape) as (keyof DuckShape)[]) {
      const value = raw[key];
      const [min, max] = DUCK_RANGES[key];
      if (typeof value === "number" && value >= min && value <= max)
        shape[key] = key === "amount" ? value : Math.round(value);
    }
  } catch {
    // storage blocked or garbled: the defaults
  }
  return shape;
}

/** Where a media item's speech is kept in the analysis cache. */
export function speechKey(item: Pick<MediaItem, "fingerprint">, stream = 0): AnalysisKey {
  return {
    media: { fingerprint: item.fingerprint, stream },
    kind: "speech-activity",
    model: SPEECH_MODEL,
  };
}

class Ended extends Error {
  constructor(readonly result: Extract<JobResult<never>, { ok: false }>) {
    super(result.reason);
  }
}

export class Ducking {
  shape: DuckShape = readShape();
  voice: DuckVoice = { others: true };
  private finder: Pick<BeatFinder, "findSpeech" | "close"> | null = null;
  private running = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly status: MediaStatus,
    private readonly jobs: Jobs,
    private readonly cache: AnalysisCache,
    private readonly makeFinder: () => Pick<BeatFinder, "findSpeech" | "close"> = createBeatFinder,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Speech is being looked for. */
  get busy(): boolean {
    return this.running > 0;
  }

  setShape(change: Partial<DuckShape>): void {
    this.shape = { ...this.shape, ...change };
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: 1, ...this.shape }));
    } catch {
      // a choice not kept is not a failure
    }
    this.changed();
  }

  setVoice(voice: DuckVoice): void {
    this.voice = voice;
    this.changed();
  }

  private sequence(): Sequence | undefined {
    const id = this.view.get().sequence;
    return this.store.project.sequences.find((s) => s.id === id);
  }

  /** The voice as it can be used now: a track or clips deleted since fall back to the default. */
  currentVoice(): DuckVoice {
    const tracks = this.sequence()?.tracks ?? [];
    const { voice } = this;
    if ("track" in voice)
      return tracks.some((x) => x.id === voice.track) ? voice : { others: true };
    if (!("clips" in voice)) return voice;
    const there = new Set(tracks.flatMap((x) => x.clips.map((c) => c.id)));
    const clips = voice.clips.filter((id) => there.has(id));
    return clips.length > 0 ? { clips } : { others: true };
  }

  /** Selected clips that can sound, with their tracks. */
  private selected(): { clip: Clip; track: Track }[] {
    const chosen = new Set(this.view.get().selection);
    const withSound = new Set(this.store.project.media.filter((m) => m.audio).map((m) => m.id));
    return (this.sequence()?.tracks ?? [])
      .filter((track) => track.kind === "audio" || track.kind === "video")
      .flatMap((track) => track.clips.map((clip) => ({ clip, track })))
      .filter(
        ({ clip }) =>
          chosen.has(clip.id) &&
          (clip.sequence !== undefined || (clip.media !== undefined && withSound.has(clip.media))),
      );
  }

  /** What a ducking now would turn down. */
  targets(): Clip[] {
    return this.selected()
      .filter(({ clip, track }) => duckProblem(clip, track.locked) === null)
      .map(({ clip }) => clip);
  }

  /** Why the selection cannot be ducked, or null when some of it can. */
  problem(): string | null {
    const all = this.selected();
    const first = all[0];
    if (!first) return t("ducking.error.noClips");
    return this.targets().length > 0 ? null : duckProblem(first.clip, first.track.locked);
  }

  /** Selected clips that hold a ducking, on unlocked tracks. */
  duckedSelection(): Clip[] {
    return this.selected()
      .filter(({ clip, track }) => !track.locked && isDucked(clip))
      .map(({ clip }) => clip);
  }

  /** Makes the selected clips the voice; false when none of them sounds. */
  voiceFromSelection(): boolean {
    const clips = this.selected().map(({ clip }) => clip.id);
    if (clips.length === 0) return false;
    this.setVoice({ clips });
    return true;
  }

  /** When somebody speaks in a media item's audio stream, on its source time. */
  private async analyse(media: string, stream: number): Promise<SpeechAnalysis> {
    const item = this.store.project.media.find((m) => m.id === media);
    const state = this.status.get(media);
    if (!item || state?.status !== "online")
      throw new Ended({ ok: false, reason: "failed", message: t("ducking.error.offline") });
    const file = state.file;
    return this.cache.remember(speechKey(item, stream), async () => {
      const { done } = this.jobs.start<SpeechAnalysis>(
        "speech-activity",
        t("ducking.job", { name: item.name }),
        (report) => (this.finder ??= this.makeFinder()).findSpeech(file, stream, report),
      );
      const result = await done;
      if (!result.ok) throw new Ended(result);
      return result.value;
    });
  }

  private voices(music: readonly string[]): AudioVoice[] {
    const sequence = this.sequence();
    if (!sequence) return [];
    return duckingVoices(this.store.project, sequence.id, music, this.currentVoice(), {
      available: (media) => this.status.get(media)?.status === "online",
    });
  }

  /** Ducks the selected clips under the voice, in one undo step. */
  async run(): Promise<Outcome> {
    const problem = this.problem();
    if (problem) return { ok: false, message: problem };
    const music = this.targets().map((c) => c.id);
    this.running++;
    this.changed();
    try {
      const found = new Map<string, SpeechAnalysis>();
      const keyOf = (v: AudioVoice) => `${v.media}/${v.stream}`;
      let voices = this.voices(music);
      if (voices.length === 0) return { ok: false, message: t("ducking.error.noVoice") };
      // The clips as they are when the work is done: an edit meanwhile may bring another file in.
      for (let next; (next = voices.find((v) => !found.has(keyOf(v)))); voices = this.voices(music))
        found.set(keyOf(next), await this.analyse(next.media, next.stream));
      const there = new Set(this.sequence()?.tracks.flatMap((x) => x.clips.map((c) => c.id)));
      const clips = music.filter((id) => there.has(id));
      if (clips.length === 0) return { ok: false, message: t("ducking.error.noClips") };
      const speech = voices.flatMap((v) => speechOnTimeline(v, found.get(keyOf(v))?.spans ?? []));
      if (speech.length === 0) return { ok: false, message: t("ducking.error.noSpeech") };
      const result = this.store.dispatch({
        type: "audio.duck",
        payload: { clips, speech, ...this.shape },
      });
      if (!result.ok) return { ok: false, message: result.error.message };
      return { ok: true, message: t("ducking.done", { count: clips.length }) };
    } catch (error) {
      const ended = error instanceof Ended ? error.result : null;
      if (ended?.reason === "cancelled") return { ok: false, message: "" };
      const reason = ended?.message ?? (error instanceof Error ? error.message : String(error));
      return { ok: false, message: t("ducking.error.failed", { reason }) };
    } finally {
      this.running--;
      this.changed();
    }
  }

  /** Whether any other clip with sound plays while the selected music does. */
  heard(): boolean {
    const music = this.targets();
    const end = Math.max(0, ...music.map(clipEnd));
    return end > 0 && this.voices(music.map((c) => c.id)).length > 0;
  }

  close(): void {
    this.finder?.close();
    this.finder = null;
    this.listeners.clear();
  }
}
