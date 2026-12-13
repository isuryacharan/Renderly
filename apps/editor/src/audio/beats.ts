// Beats in the editor (S8.4, decision 0050): finding the beats of a media item's sound as a job,
// kept in the analysis cache, and marking them on the selected clips as clip markers, so they
// follow the clip and snap like any marker. `analyse` is the result other features read (audio to
// keyframes, S8.5): the beats with their strength, the tempo and how clear the pulse is.

import {
  clipTiming,
  isReversed,
  remapOf,
  remapRange,
  type Clip,
  type JobResult,
  type Jobs,
  type MediaItem,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import { BEATS_MODEL, createBeatFinder, type BeatAnalysis, type BeatFinder } from "@renderly/audio";
import type { AnalysisCache, AnalysisKey } from "@renderly/storage";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";

/** Where a media item's beats are kept in the analysis cache. */
export function beatsKey(item: Pick<MediaItem, "fingerprint">, stream = 0): AnalysisKey {
  return { media: { fingerprint: item.fingerprint, stream }, kind: "beats", model: BEATS_MODEL };
}

/**
 * The beats inside the stretch of source a clip plays, in the clip's source time. A clip played
 * backwards (S9.5) counts that from the end of its file: `reversed` is the file's length.
 */
export function beatsInClip(
  clip: Pick<Clip, "in" | "duration" | "speed" | "components">,
  analysis: BeatAnalysis,
  reversed?: number,
): number[] {
  const remap = remapOf(clip);
  if (remap) {
    // Remapped (S9.6): everything between the first and the last moment it shows.
    const [from, to] = remapRange(remap, clip.duration);
    return analysis.beats.map((b) => b.t).filter((time) => time >= from && time <= to);
  }
  const end = clip.in + clipTiming(clip).span;
  const times = analysis.beats.map((b) => (reversed === undefined ? b.t : reversed - b.t));
  if (reversed !== undefined) times.reverse();
  return times.filter((time) => time >= clip.in && time < end);
}

/** How it went, for a toast; nothing to say after a cancel. */
export type BeatsOutcome = { ok: boolean; message: string };

interface Target {
  clip: Clip;
  item: MediaItem;
  stream: number;
}

class Ended extends Error {
  constructor(readonly result: Extract<JobResult<never>, { ok: false }>) {
    super(result.reason);
  }
}

export class Beats {
  private finder: BeatFinder | null = null;
  private running = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly status: MediaStatus,
    private readonly jobs: Jobs,
    private readonly cache: AnalysisCache,
    private readonly makeFinder: () => BeatFinder = createBeatFinder,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** Beats are being looked for. */
  get busy(): boolean {
    return this.running > 0;
  }

  /**
   * The beats of a media item's audio stream, on its source time: from the cache, else found now
   * as a job in the jobs list (and then kept).
   */
  async analyse(media: string, stream = 0): Promise<JobResult<BeatAnalysis>> {
    const item = this.store.project.media.find((m) => m.id === media);
    const state = this.status.get(media);
    if (!item?.audio || state?.status !== "online")
      return { ok: false, reason: "failed", message: t("beats.error.offline") };
    const file = state.file;
    try {
      const value = await this.cache.remember(beatsKey(item, stream), async () => {
        const { done } = this.jobs.start<BeatAnalysis>(
          "beats",
          t("beats.job", { name: item.name }),
          (report) => (this.finder ??= this.makeFinder()).find(file, stream, report),
        );
        const result = await done;
        if (!result.ok) throw new Ended(result);
        return result.value;
      });
      return { ok: true, value };
    } catch (error) {
      if (error instanceof Ended) return error.result;
      return {
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private sequence(): Sequence | undefined {
    const id = this.view.get().sequence;
    return this.store.project.sequences.find((s) => s.id === id);
  }

  /** Selected clips on unlocked tracks, with sound that can be read. */
  targets(): Target[] {
    const selected = new Set(this.view.get().selection);
    const media = this.store.project.media;
    const out: Target[] = [];
    for (const track of this.sequence()?.tracks ?? []) {
      if (track.locked) continue;
      for (const clip of track.clips) {
        if (!selected.has(clip.id) || clip.speed === 0) continue;
        const item = media.find((m) => m.id === clip.media);
        if (!item?.audio || this.status.get(item.id)?.status !== "online") continue;
        const sound = clip.components.find((c) => (c as { type: string }).type === "audio") as
          { stream?: number } | undefined;
        out.push({ clip, item, stream: Math.min(sound?.stream ?? 0, item.audio.streams - 1) });
      }
    }
    return out;
  }

  /** Finds the beats of the selected clips' sound and marks them all in one undo step. */
  async mark(): Promise<BeatsOutcome> {
    const targets = this.targets();
    if (targets.length === 0) return { ok: false, message: t("beats.error.noClips") };
    this.running++;
    this.changed();
    try {
      const found = new Map<string, BeatAnalysis>();
      for (const { item, stream } of targets) {
        const key = `${item.id}/${stream}`;
        if (found.has(key)) continue;
        const result = await this.analyse(item.id, stream);
        if (!result.ok)
          return {
            ok: false,
            message:
              result.reason === "cancelled"
                ? ""
                : t("beats.error.failed", { reason: result.message }),
          };
        found.set(key, result.value);
      }
      // The clips as they are now: they may have been trimmed or deleted meanwhile.
      const now = new Map(
        (this.sequence()?.tracks ?? []).flatMap((track) =>
          track.locked ? [] : track.clips.map((clip) => [clip.id, clip] as const),
        ),
      );
      const clips = targets.flatMap(({ clip: { id }, item, stream }) => {
        const clip = now.get(id);
        const analysis = found.get(`${item.id}/${stream}`);
        if (!clip || clip.media !== item.id || !analysis) return [];
        const beats = beatsInClip(clip, analysis, isReversed(clip) ? item.duration : undefined);
        return beats.length > 0 ? [{ clip: id, beats }] : [];
      });
      if (clips.length === 0) return { ok: false, message: t("beats.none") };
      const result = this.store.dispatch({ type: "clipMarker.setBeats", payload: { clips } });
      if (!result.ok) return { ok: false, message: result.error.message };
      const count = clips.reduce((n, c) => n + c.beats.length, 0);
      const tempi = [...found.values()].filter((a) => a.tempo > 0).map((a) => a.tempo);
      return {
        ok: true,
        message:
          tempi.length === 1
            ? t("beats.done.tempo", { count, tempo: Math.round(tempi[0] as number) })
            : t("beats.done", { count }),
      };
    } finally {
      this.running--;
      this.changed();
    }
  }

  close(): void {
    this.finder?.close();
    this.finder = null;
    this.listeners.clear();
  }
}
