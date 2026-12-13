// Parallel export (S9.4, decision 0051), the pure half of the planning: how many workers an export
// is worth, and how the timeline is cut into chunks. A chunk starts on a new keyframe, so chunks
// begin at the timeline's own cuts where they can: the encoder would spend a whole new picture
// there anyway, and the seam is invisible. Where no cut is near, a chunk begins where a single
// pass has a keyframe as well (every `KEYFRAME_SECONDS`).

import { FLICKS_PER_SECOND } from "@renderly/media";

/** Seconds between keyframes, in both a single pass and chunks. */
export const KEYFRAME_SECONDS = 2;

/** Output frames [from, to) of the export, encoded on their own from a keyframe. */
export interface Chunk {
  from: number;
  to: number;
}

/** The shortest and longest chunk worth making, in seconds. */
const MIN_CHUNK_SECONDS = 2;
const MAX_CHUNK_SECONDS = 20;
/** Encoded bytes one chunk may hold in memory while it waits for its turn in the file. */
const MAX_CHUNK_BYTES = 24 * 1024 * 1024;
/** Chunks per worker, so workers that finish early find more to do. */
const CHUNKS_PER_WORKER = 2;

export interface ChunkPlanOptions {
  /** Output frames in all. */
  total: number;
  /** Output frames per second, as an exact pair. */
  rate: readonly [number, number];
  /** Timeline time (flicks) of output frame 0. */
  from: number;
  /** Timeline times where the picture cuts, in any order (clip starts). */
  cuts: readonly number[];
  workers: number;
  /** The video's bits per second (or an estimate): bounds what a chunk holds. */
  bitrate: number;
}

/** Splits an export into chunks covering [0, total) in order. */
export function planChunks(options: ChunkPlanOptions): Chunk[] {
  const { total, rate, from, cuts, workers, bitrate } = options;
  if (total <= 0) return [];
  const fps = rate[0] / rate[1];
  const perFrame = (FLICKS_PER_SECOND * rate[1]) / rate[0];
  const longest = Math.max(
    MIN_CHUNK_SECONDS,
    Math.min(MAX_CHUNK_SECONDS, (MAX_CHUNK_BYTES * 8) / Math.max(1, bitrate)),
  );
  const seconds = total / fps / Math.max(1, workers * CHUNKS_PER_WORKER);
  const target = Math.max(
    1,
    Math.round(fps * Math.max(MIN_CHUNK_SECONDS, Math.min(longest, seconds))),
  );
  // The first output frame at or after each cut: the first one that shows the new picture.
  const starts = [...new Set(cuts.map((t) => Math.ceil((t - from) / perFrame)))]
    .filter((k) => k > 0 && k < total)
    .sort((a, b) => a - b);
  const chunks: Chunk[] = [];
  let at = 0;
  while (at < total) {
    // The rest goes in one piece when splitting it would leave a scrap.
    if (total - at <= target * 1.5) {
      chunks.push({ from: at, to: total });
      break;
    }
    const want = at + target;
    const near = starts.filter((k) => k >= at + target * 0.5 && k <= at + target * 1.5);
    let next = near.reduce<number | null>(
      (best, k) => (best === null || Math.abs(k - want) < Math.abs(best - want) ? k : best),
      null,
    );
    if (next === null) {
      // No cut near: the single pass's own keyframe nearest the target, if it is past `at`.
      const keyframe = Math.ceil(
        Math.round(want / fps / KEYFRAME_SECONDS) * KEYFRAME_SECONDS * fps,
      );
      next = keyframe > at && keyframe < total ? keyframe : want;
    }
    chunks.push({ from: at, to: next });
    at = next;
  }
  return chunks;
}

/** The video's bits per second, or for a quality target a generous estimate. */
export function videoBitrate(settings: {
  width: number;
  height: number;
  fps: number;
  frameRate?: readonly [number, number];
  quality?: unknown;
  videoBitrate: number;
}): number {
  const [num, den] = settings.frameRate ?? [settings.fps, 1];
  return settings.quality
    ? settings.width * settings.height * (num / den) * 0.2
    : settings.videoBitrate;
}

/** What decides whether an export runs on several workers. */
export interface ExportLoad {
  /** The machine's budget (`Budgets.exportWorkers`). */
  budget: number;
  /** The CPU encodes the video in a codec that is slow there (VP9, AV1; H.264 is not). */
  slowEncoder: boolean;
  /** Output frames. */
  frames: number;
  /** Moving texts on screen at once, on average: each is laid out again for every frame. */
  movingTexts: number;
  /**
   * Footage plays backwards (S9.5). Each such stream holds up to 256 MB of decoded frames outside
   * the GPU budget; several workers of them could hold gigabytes, and a smaller share each would
   * decode the same stretch again for every few frames. So these exports stay one pass.
   */
  reversed?: boolean;
}

/** Fewer output frames than this are done before helpers have started. */
export const MIN_PARALLEL_FRAMES = 180;

/** This many moving texts take longer than anything else in a frame; fewer are not worth a split. */
export const MANY_MOVING_TEXTS = 40;

/**
 * Workers for an export: 1 is a single pass. With a hardware encoder one worker already keeps the
 * encoder or the browser's GPU process busy and more only share it, and a software encoder is
 * itself several threads, so four cores are full with one (measured, decision 0051). What gains is
 * a slow software encoder on a machine with cores to spare, and, over two workers, a timeline full
 * of moving texts.
 */
export function exportWorkers(load: ExportLoad): number {
  if (load.budget < 2 || load.frames < MIN_PARALLEL_FRAMES || load.reversed) return 1;
  if (load.slowEncoder && load.budget > 2) return load.budget;
  return load.movingTexts >= MANY_MOVING_TEXTS ? 2 : 1;
}

/** Decoders every export has: up to three layers on screen plus the run coming up. */
export const BASE_DECODERS = 4;

/**
 * Decoders for an export: one per run on screen at the same moment within [from, to), and one for
 * the run coming up, up to `most`. Past that the exporter's layers take turns on them
 * (exporter.ts, `makeRoom`), which is exact but decodes from a keyframe at every turn.
 */
export function exportDecoders(
  runs: readonly { start: number; end: number }[],
  from: number,
  to: number,
  most: number,
): number {
  const shown = runs.filter((run) => run.start < to && run.end > from);
  // The most runs at once is reached where one of them starts.
  const peak = shown.reduce(
    (max, { start }) =>
      Math.max(max, shown.filter((r) => r.start <= start && r.end > start).length),
    0,
  );
  return Math.max(BASE_DECODERS, Math.min(most, peak + 1));
}

/**
 * Decoded frames each of `decoders` may have out: six, fewer when there are many, so that their
 * memory stays bounded. Three is the least a retimed layer draws from.
 */
export const framesEach = (decoders: number): number =>
  Math.max(3, Math.min(6, Math.floor(24 / Math.max(1, decoders))));

/** The parts of a decoder configuration that must be the same in every chunk of one track. */
export function sameDecoderConfig(
  a: VideoDecoderConfig | undefined,
  b: VideoDecoderConfig | undefined,
): boolean {
  if (!a || !b) return a === b;
  const bytes = (config: VideoDecoderConfig) => {
    const d = config.description;
    if (!d) return new Uint8Array(0);
    return ArrayBuffer.isView(d)
      ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
      : new Uint8Array(d);
  };
  const [x, y] = [bytes(a), bytes(b)];
  const [p, q] = [a.colorSpace ?? {}, b.colorSpace ?? {}];
  return (
    a.codec === b.codec &&
    a.codedWidth === b.codedWidth &&
    a.codedHeight === b.codedHeight &&
    (["primaries", "transfer", "matrix", "fullRange"] as const).every(
      (key) => (p[key] ?? null) === (q[key] ?? null),
    ) &&
    x.length === y.length &&
    x.every((byte, i) => byte === y[i])
  );
}
