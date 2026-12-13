// Keyframes from a sound (S8.5, decision 0054): which clips of a sequence can lead, reading their
// level or their beats (from the analysis cache, else worked out now as a job), and turning that
// into the values `keyframe.bake` writes. The analysis is finished before anything is dispatched.

import {
  fullRange,
  flicksPerFrame,
  levelOnFrames,
  ontoRange,
  pulsesOnFrames,
  reversedFrom,
  smoothFrames,
  type Clip,
  type FrameValues,
  type JobResult,
  type Jobs,
  type JobTask,
  type MediaItem,
  type Project,
  type Sequence,
} from "@renderly/core";
import type { BeatAnalysis } from "@renderly/audio";
import { createProber, PEAKS_PER_SECOND, type Prober } from "@renderly/media";
import { readPeaks, savePeaks, type AnalysisCache } from "@renderly/storage";
import { t } from "../i18n";

const MS = 705_600;

/** A clip whose sound can lead, and which stream of its file that is. */
export interface SoundSource {
  clip: Clip;
  item: MediaItem;
  stream: number;
}

/**
 * The clips of a sequence with a sound of their own that `online` files have, in time order.
 * Muted tracks and turned-off clips count (a silent guide track can lead); a video clip whose
 * sound was detached, and a freeze frame, have none.
 */
export function soundSources(
  project: Project,
  sequence: Sequence,
  online: (media: string) => boolean,
): SoundSource[] {
  const out: SoundSource[] = [];
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      const item = project.media.find((m) => m.id === clip.media);
      if (!item?.audio || clip.speed === 0 || !online(item.id)) continue;
      const sound = clip.components.find((c) => (c as { type: string }).type === "audio") as
        { enabled?: boolean; stream?: number } | undefined;
      if (sound?.enabled === false) continue;
      out.push({ clip, item, stream: Math.min(sound?.stream ?? 0, item.audio.streams - 1) });
    }
  return out.sort((a, b) => a.clip.start - b.clip.start);
}

/** The sound to offer first: the one heard longest over `target`, another clip's before its own. */
export function likelySource(sources: readonly SoundSource[], target: Clip | undefined) {
  const shared = (s: SoundSource) =>
    target
      ? Math.min(s.clip.start + s.clip.duration, target.start + target.duration) -
        Math.max(s.clip.start, target.start)
      : 0;
  const rank = (s: SoundSource) => [shared(s) > 0 && s.clip.id !== target?.id ? 1 : 0, shared(s)];
  return [...sources].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)] as [number[], number[]];
    return (y[0] as number) - (x[0] as number) || (y[1] as number) - (x[1] as number);
  })[0];
}

/** What to follow; `low` and `high` are the property's values, the times milliseconds. */
export type SoundKeysChoice = { low: number; high: number } & (
  { follow: "level"; smoothing: number } | { follow: "beats"; attack: number; decay: number }
);

/** What was heard in a file: its waveform peaks, or its beats. */
export type Heard = { peaks: Uint8Array } | { beats: BeatAnalysis };

/**
 * A property's value on every frame the sound's clip plays and one of `targets` shows, or null
 * when they never meet. The quietest and loudest are those of the whole clip of sound.
 */
export function soundValues(
  project: Project,
  sequence: Sequence,
  clip: Clip,
  targets: readonly Clip[],
  heard: Heard,
  choice: SoundKeysChoice,
): FrameValues | null {
  const frame = flicksPerFrame(sequence.fps);
  const reversed = reversedFrom(project, clip);
  let shares: FrameValues;
  if (choice.follow === "level") {
    const peaks = "peaks" in heard ? heard.peaks : [];
    const level = levelOnFrames(clip, peaks, PEAKS_PER_SECOND, frame, reversed);
    const smooth = smoothFrames(level.values, frame, choice.smoothing * MS);
    shares = { start: level.start, values: fullRange(smooth) };
  } else {
    const beats = "beats" in heard ? heard.beats.beats.map((b) => b.t) : [];
    const shape = { attack: choice.attack * MS, decay: choice.decay * MS };
    shares = pulsesOnFrames(clip, beats, frame, shape, reversed);
  }
  const first = Math.min(...targets.map((c) => c.start));
  const last = Math.max(...targets.map((c) => c.start + c.duration));
  const from = Math.max(0, Math.ceil((first - shares.start) / frame));
  const to = Math.min(shares.values.length, Math.ceil((last - shares.start) / frame));
  if (from >= to) return null;
  return {
    start: shares.start + from * frame,
    values: shares.values.slice(from, to).map((s) => ontoRange(s, choice.low, choice.high)),
  };
}

/** Where a property's two values start from: its own value, and one it would plainly move to. */
export function suggestedRange(
  path: string,
  value: number,
  range: { min?: number; max?: number } | null,
): [number, number] {
  if (/^scale\b/.test(path)) return [value, value * 1.2];
  if (/^(position|anchor)\b/.test(path)) return [value, value + 0.05];
  if (/rotation$/.test(path)) return [value, value + 10];
  if (range?.min !== undefined && range.max !== undefined) {
    const { min, max } = range;
    // High already (a full opacity): dip between; else rise half of what is left.
    return value > (min + max) / 2
      ? [min + (value - min) / 2, value]
      : [value, value + (max - value) / 2];
  }
  return [value, value === 0 ? 1 : value + Math.abs(value) * 0.5];
}

/** Waveform peaks of whole files, for a feature that needs them all before it goes on. */
export class SoundLevels {
  private prober: Prober | null = null;

  constructor(
    private readonly jobs: Jobs,
    private readonly cache: AnalysisCache,
    private readonly makeProber: () => Prober = () => createProber(1),
  ) {}

  /** A file's peaks: the timeline's kept ones, else worked out as a job (and kept). */
  async peaks(item: MediaItem, stream: number, file: File): Promise<JobResult<Uint8Array>> {
    const kept = await readPeaks(this.cache, item.fingerprint, stream, PEAKS_PER_SECOND);
    if (kept) return { ok: true, value: kept };
    const result = await this.jobs.start<Uint8Array>(
      "levels",
      t("soundKeys.job", { name: item.name }),
      (report) => this.compute(item, stream, file, report),
    ).done;
    if (result.ok)
      await savePeaks(this.cache, item.fingerprint, stream, PEAKS_PER_SECOND, result.value);
    return result;
  }

  private compute(
    item: MediaItem,
    stream: number,
    file: File,
    report: (p: { done: number; total: number }) => void,
  ): JobTask<Uint8Array> {
    const length = Math.max(1, Math.ceil((item.duration / 705_600_000) * PEAKS_PER_SECOND));
    const peaks = new Uint8Array(length);
    let filled = 0;
    let cancelled = false;
    this.prober ??= this.makeProber();
    const job = this.prober.peaks(
      file,
      (chunk) => {
        const part = chunk.peaks.subarray(0, Math.max(0, length - chunk.start));
        peaks.set(part, Math.min(chunk.start, length));
        filled = Math.max(filled, chunk.start + part.length);
        report({ done: filled / PEAKS_PER_SECOND, total: length / PEAKS_PER_SECOND });
      },
      stream,
    );
    return {
      done: job.done.then((): JobResult<Uint8Array> =>
        cancelled
          ? { ok: false, reason: "cancelled" }
          : { ok: true, value: peaks.slice(0, Math.min(filled, length)) },
      ),
      cancel: () => {
        cancelled = true;
        job.cancel();
      },
    };
  }

  close(): void {
    this.prober?.close();
    this.prober = null;
  }
}
