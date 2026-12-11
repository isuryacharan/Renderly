// Waveform peaks for the timeline (S2.4). A media item's peaks come from the project's cache when
// they were computed before (instant on reopen); otherwise the probe workers compute them by
// streaming the file's sound, and the timeline draws each chunk as it arrives, so a long file's
// waveform fills in progressively. Complete peaks are kept in the project's analysis cache
// (decision 0047), keyed by the file's fingerprint.
//
// Drawing reads a level of detail: level 0 has PEAKS_PER_SECOND peaks a second, each next level
// one sixteenth as many (the loudest of sixteen), so a zoomed-out clip reads a few entries per
// pixel instead of thousands.

import type { MediaItem } from "@renderly/core";
import { createProber, PEAKS_PER_SECOND, type PeaksJob, type Prober } from "@renderly/media";
import { readPeaks, savePeaks, type AnalysisCache } from "@renderly/storage";

/** How many level-n peaks make one peak of level n + 1. */
export const LEVEL_FACTOR = 16;

export class Peaks {
  /** levels[0] is full detail; levels[n] has LEVEL_FACTOR^n fewer peaks. */
  readonly levels: Uint8Array[];
  /** Level-0 peaks filled so far, from the start (chunks arrive in order). */
  filled = 0;
  complete = false;

  constructor(readonly length: number) {
    this.levels = [new Uint8Array(length)];
    for (let n = length; n > 1;) {
      n = Math.ceil(n / LEVEL_FACTOR);
      this.levels.push(new Uint8Array(n));
    }
  }

  /** Stores level-0 peaks from `start` and updates the coarser levels over them. */
  set(start: number, peaks: Uint8Array): void {
    const base = this.levels[0] as Uint8Array;
    const count = Math.min(peaks.length, this.length - start);
    if (count <= 0) return;
    base.set(peaks.subarray(0, count), start);
    this.filled = Math.max(this.filled, start + count);
    let from = start;
    let to = start + count;
    for (let level = 1; level < this.levels.length; level++) {
      const below = this.levels[level - 1] as Uint8Array;
      const here = this.levels[level] as Uint8Array;
      from = Math.floor(from / LEVEL_FACTOR);
      to = Math.ceil(to / LEVEL_FACTOR);
      for (let i = from; i < to; i++) {
        let peak = 0;
        const end = Math.min(below.length, (i + 1) * LEVEL_FACTOR);
        for (let j = i * LEVEL_FACTOR; j < end; j++) peak = Math.max(peak, below[j] ?? 0);
        here[i] = peak;
      }
    }
  }

  /**
   * The loudest peak (0-255) between source seconds `from` and `to`, reading the coarsest level
   * that still has at least one peak in the range. -1 where nothing is computed yet.
   */
  peakBetween(from: number, to: number): number {
    const a = Math.max(0, Math.floor(from * PEAKS_PER_SECOND));
    const b = Math.min(this.length, Math.ceil(to * PEAKS_PER_SECOND));
    if (a >= this.filled) return -1;
    const span = Math.max(1, b - a);
    let level = 0;
    let scale = 1;
    while (level + 1 < this.levels.length && span >= scale * LEVEL_FACTOR * 2) {
      level++;
      scale *= LEVEL_FACTOR;
    }
    const data = this.levels[level] as Uint8Array;
    const end = Math.min(Math.ceil(Math.min(b, this.filled) / scale), data.length);
    let peak = 0;
    for (let i = Math.floor(a / scale); i < Math.max(end, Math.floor(a / scale) + 1); i++)
      peak = Math.max(peak, data[i] ?? 0);
    return peak;
  }
}

interface Entry {
  peaks: Peaks | null;
  job: PeaksJob | null;
  failed: boolean;
}

export class Waveforms {
  private readonly entries = new Map<string, Entry>();
  private prober: Prober | null = null;
  private notifyPending = false;
  private closed = false;
  /** Waveforms read from the cache, and computed (tests). */
  cacheHits = 0;
  computed = 0;
  /** How long each cache read took, ms (tests). */
  readonly cacheMs: number[] = [];

  constructor(
    /** The project's analysis cache (it writes only in the writer tab); null to compute every time. */
    private readonly cache: AnalysisCache | null,
    /** The file to read for a media item, or null when it is offline or still being checked. */
    private readonly file: (media: string) => File | null,
    private readonly onUpdate: () => void,
  ) {}

  /** A media item's peaks so far (null until the first chunk or the cache), starting them. */
  get(item: MediaItem, stream = 0): Peaks | null {
    const key = `${item.id}:${stream}`;
    let entry = this.entries.get(key);
    if (!entry) {
      const file = this.file(item.id);
      if (!file || !item.audio) return null;
      entry = { peaks: null, job: null, failed: false };
      this.entries.set(key, entry);
      void this.load(entry, item, stream, file);
    }
    return entry.peaks;
  }

  /** Whether every waveform asked for so far is complete (tests). */
  get settled(): boolean {
    return [...this.entries.values()].every((e) => e.failed || e.peaks?.complete === true);
  }

  private async load(entry: Entry, item: MediaItem, stream: number, file: File): Promise<void> {
    const reading = performance.now();
    const cached = this.cache
      ? await readPeaks(this.cache, item.fingerprint, stream, PEAKS_PER_SECOND)
      : null;
    if (this.closed) return;
    if (cached) {
      const peaks = new Peaks(cached.length);
      peaks.set(0, cached);
      peaks.complete = true;
      entry.peaks = peaks;
      this.cacheHits++;
      this.cacheMs.push(performance.now() - reading);
      this.changed();
      return;
    }
    const length = Math.max(1, Math.ceil((item.duration / 705_600_000) * PEAKS_PER_SECOND));
    const peaks = new Peaks(length);
    this.prober ??= createProber(1);
    entry.job = this.prober.peaks(
      file,
      (chunk) => {
        peaks.set(chunk.start, chunk.peaks);
        entry.peaks = peaks;
        this.changed();
      },
      stream,
    );
    try {
      await entry.job.done;
      if (this.closed) return;
      peaks.complete = true;
      entry.peaks = peaks;
      this.computed++;
      this.changed();
      if (this.cache)
        await savePeaks(
          this.cache,
          item.fingerprint,
          stream,
          PEAKS_PER_SECOND,
          (peaks.levels[0] as Uint8Array).subarray(0, peaks.filled),
        );
    } catch {
      entry.failed = true;
    } finally {
      entry.job = null;
    }
  }

  /** Redraws at most once per display frame however many chunks arrive. */
  private changed(): void {
    if (this.notifyPending || this.closed) return;
    this.notifyPending = true;
    requestAnimationFrame(() => {
      this.notifyPending = false;
      if (!this.closed) this.onUpdate();
    });
  }

  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) entry.job?.cancel();
    this.prober?.close();
  }
}
