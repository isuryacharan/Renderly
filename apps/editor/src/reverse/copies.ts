// Reverse copies (S9.5, decision 0052). Footage plays backwards straight from its own file, but a
// decoder only runs forwards, so a large file with few key frames cannot keep up while playing.
// For such clips a job in the background makes a copy of the stretch they use in which every frame
// is a key frame, and the preview reads that copy while the picture moves. A picture at rest and
// every export read the original, so nothing is ever exported from a copy.
//
// Copies are entries of the project's analysis cache (decision 0049, kind "reverse"): found again
// when the project is opened, counted in its limit and evicted like the rest. A copy plays forwards
// as any file does; `covering` gives it with the source time it begins at (S9.6 reads it too).

import {
  FLICKS_PER_SECOND,
  evaluateSequence,
  isRemapped,
  isReversed,
  sourceSpan,
  sourceTimeOf,
  speedCurveOf,
  type Jobs,
  type MediaItem,
  type Project,
  type ProjectStore,
} from "@renderly/core";
import {
  budgets,
  createProxies,
  proxySize,
  REVERSE_BOX,
  PROXY_BITS_PER_PIXEL,
  type DeviceTier,
  type Proxies,
  type ProxyTask,
} from "@renderly/media";
import type { AnalysisCache, AnalysisKey } from "@renderly/storage";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";

/** Copies begin and end on this grid, so trimming a clip a little finds the same copy again. */
const GRID = 5 * FLICKS_PER_SECOND;
/** Footage beyond a clip's own that its copy holds: the frame after it in playing order. */
const HANDLE = FLICKS_PER_SECOND / 2;
/** The largest copy made; a longer stretch is decoded backwards live. Half the cache's limit. */
const MAX_BYTES = 512 * 1024 * 1024;
/** Names the copies' settings in their key: other settings are other copies. */
const SETTINGS = "avc-i1-1080-v1";

/**
 * Pixels a second that are decoded backwards from the original while playing. Measured (decision
 * 0052): 390-550 million with the high tier's hold, about 200 with the low tier's; half of that is
 * left for other layers.
 */
const LIVE_PIXELS: Record<DeviceTier, number> = { high: 250e6, medium: 180e6, low: 100e6 };

/** A stretch of a file's source time, in flicks. */
export interface Stretch {
  media: string;
  from: number;
  to: number;
}

/** Whether footage is too much to decode backwards while it plays at `speed`. */
export function needsCopy(
  video: { width: number; height: number; fps: readonly [number, number] },
  speed: number,
  tier: DeviceTier,
): boolean {
  const pixels = video.width * video.height * (video.fps[0] / video.fps[1]);
  return pixels * Math.max(1, speed) > LIVE_PIXELS[tier];
}

/** About how large the copy of a stretch is, in bytes. */
export function copyBytes(
  video: { width: number; height: number; fps: readonly [number, number] },
  stretch: Stretch,
): number {
  const size = proxySize(video.width, video.height, REVERSE_BOX);
  const seconds = (stretch.to - stretch.from) / FLICKS_PER_SECOND;
  const pixels = size.width * size.height * (video.fps[0] / video.fps[1]) * seconds;
  return (pixels * PROXY_BITS_PER_PIXEL) / 8;
}

/**
 * The footage time remaps play backwards (S9.6, decision 0056), at any depth of compound clips:
 * what the evaluator makes of them.
 */
function remappedStretches(project: Project, tier: DeviceTier): Stretch[] {
  const items = new Map(project.media.map((m) => [m.id, m]));
  const out: Stretch[] = [];
  if (!project.sequences.some((s) => s.tracks.some((t) => t.clips.some(isRemapped)))) return out;
  for (const sequence of project.sequences)
    for (const layer of evaluateSequence(project, sequence.id).layers)
      for (const clip of layer.clips) {
        const item = items.get(clip.media);
        if (!clip.source || clip.reverse === undefined || !item?.video) continue;
        let fastest = 0;
        const step = clip.duration / 16;
        for (let k = 0; k < 16; k++) {
          const at = (n: number) => sourceTimeOf(clip, clip.start + Math.round(step * n));
          fastest = Math.max(fastest, (at(k + 1) - at(k)) / step);
        }
        if (!needsCopy(item.video, fastest, tier)) continue;
        const stretch = {
          media: item.id,
          from: Math.floor(Math.max(0, clip.reverse - clip.out - HANDLE) / GRID) * GRID,
          to: Math.min(item.duration, Math.ceil((clip.reverse - clip.in + HANDLE) / GRID) * GRID),
        };
        if (copyBytes(item.video, stretch) <= MAX_BYTES) out.push(stretch);
      }
  return out;
}

/** The copies a project's reversed clips call for, each stretch once, smaller ones inside others left out. */
export function wantedCopies(project: Project, tier: DeviceTier): Stretch[] {
  const items = new Map(project.media.map((m) => [m.id, m]));
  const out: Stretch[] = [];
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      if (track.kind !== "video") continue;
      for (const clip of track.clips) {
        if (!clip.enabled || clip.speed === 0 || !isReversed(clip)) continue;
        const item = clip.media === undefined ? undefined : items.get(clip.media);
        if (!item?.video) continue;
        const fastest = Math.max(clip.speed, ...(speedCurveOf(clip) ?? []).map((p) => p.v));
        if (!needsCopy(item.video, fastest, tier)) continue;
        const last = item.duration - clip.in;
        const from = Math.max(0, last - sourceSpan(clip) - HANDLE);
        const stretch = {
          media: item.id,
          from: Math.floor(from / GRID) * GRID,
          to: Math.min(item.duration, Math.ceil((last + HANDLE) / GRID) * GRID),
        };
        if (copyBytes(item.video, stretch) <= MAX_BYTES) out.push(stretch);
      }
    }
  out.push(...remappedStretches(project, tier));
  const holds = (a: Stretch, b: Stretch) => a.media === b.media && a.from <= b.from && a.to >= b.to;
  return out.filter(
    (s, i) => !out.some((o, k) => k !== i && holds(o, s) && (!holds(s, o) || k < i)),
  );
}

function keyOf(item: MediaItem, { from, to }: Stretch): AnalysisKey {
  return {
    media: { fingerprint: item.fingerprint },
    kind: "reverse",
    params: { settings: SETTINGS },
    at: { start: from, end: to },
  };
}

interface Copy extends Stretch {
  file: File | null;
  /** The job making it, while one runs. */
  job: number | null;
  /** It could not be made, or was cancelled: not tried again until the project is reopened. */
  given: boolean;
}

/** How long the project must rest before copies are looked for, ms. */
const SETTLE_MS = 600;

export class ReverseCopies {
  private copies: Copy[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly worker: Proxies;
  private readonly cleanup: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private looking: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly cache: AnalysisCache,
    private readonly store: ProjectStore,
    private readonly status: MediaStatus,
    private readonly jobs: Jobs,
    private readonly canWrite: () => boolean,
    /** Whether the preview plays the item's proxy, which is all key frames already. */
    private readonly proxied: (media: string) => boolean,
    private readonly tier: () => DeviceTier = () => budgets().tier,
    worker?: Proxies,
  ) {
    this.worker = worker ?? createProxies();
    this.cleanup.push(store.subscribe(() => this.later()));
    this.cleanup.push(status.subscribe(() => this.later()));
    this.later();
  }

  /** The copy holding source time [from, to) of a media item, and the source time it begins at. */
  covering(media: string, from: number, to: number): { file: File; start: number } | null {
    const copy = this.copies.find(
      (c) => c.file !== null && c.media === media && c.from <= from && c.to >= to,
    );
    return copy?.file ? { file: copy.file, start: copy.from } : null;
  }

  /** The copies known, for the checks. */
  list(): readonly Readonly<Copy>[] {
    return this.copies;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** On the low tier jobs wait while the preview plays, as proxies do (decision 0048). */
  playing(playing: boolean, lowTier: boolean): void {
    this.worker.hold(playing && lowTier);
  }

  /** Proxies were switched or made: what is wanted may have changed. */
  later(): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.looking = this.looking.then(() => this.look()).catch(() => undefined);
    }, SETTLE_MS);
  }

  private async look(): Promise<void> {
    if (this.disposed) return;
    const project = this.store.committed;
    const wanted = wantedCopies(project, this.tier()).filter((s) => !this.proxied(s.media));
    // A copy being made that no clip calls for any more is given up.
    for (const copy of this.copies)
      if (copy.job !== null && !wanted.some((w) => same(w, copy))) this.jobs.cancel(copy.job);
    for (const stretch of wanted) {
      if (this.covering(stretch.media, stretch.from, stretch.to)) continue;
      if (this.copies.some((c) => same(c, stretch) && (c.job !== null || c.given))) continue;
      const item = project.media.find((m) => m.id === stretch.media);
      const state = this.status.get(stretch.media);
      if (!item || state?.status !== "online" || state.unsupported) continue;
      const key = keyOf(item, stretch);
      const kept = await this.cache.getFile(key);
      if (this.disposed) return;
      if (kept) {
        this.set(stretch, { file: kept });
        continue;
      }
      // A file that is all key frames already plays backwards as it is.
      if ((await this.worker.gop(state.file)).intra) {
        this.set(stretch, { given: true });
        continue;
      }
      if (this.disposed) return;
      if (this.canWrite()) this.make(item, stretch, key, state.file);
    }
  }

  private make(item: MediaItem, stretch: Stretch, key: AnalysisKey, source: File): void {
    const { id, done } = this.jobs.start<{ bytes: number }>(
      "reverse",
      t("reverse.job", { name: item.name }),
      (report) => {
        let cancelled = false;
        let task: ProxyTask | null = null;
        const run = async () => {
          const place = await this.cache.newFile(key);
          if (!place) return { ok: false as const, reason: "cancelled" as const };
          if (cancelled || this.disposed) {
            await this.cache.dropFile(key);
            return { ok: false as const, reason: "cancelled" as const };
          }
          task = this.worker.make(
            source,
            place.target,
            ({ done, total }) => report({ done, total }),
            {
              range: { from: stretch.from, to: stretch.to },
              box: REVERSE_BOX,
              prefix: place.prefix,
            },
          );
          const result = await task.done;
          if (!result.ok || !(await this.cache.keepFile(key))) {
            await this.cache.dropFile(key);
            return result.ok
              ? { ok: false as const, reason: "failed" as const, message: t("reverse.notKept") }
              : result;
          }
          return { ok: true as const, value: { bytes: result.value.bytes } };
        };
        return {
          done: run(),
          cancel() {
            cancelled = true;
            task?.cancel();
          },
        };
      },
    );
    this.set(stretch, { job: id });
    void done.then(async (result) => {
      if (this.disposed) return;
      // Cancelled because no clip called for it: it may be made again when one does.
      const unwanted = !wantedCopies(this.store.committed, this.tier()).some((w) =>
        same(w, stretch),
      );
      this.set(stretch, {
        job: null,
        file: result.ok ? await this.cache.getFile(key) : null,
        given: !result.ok && !unwanted,
      });
      // Keeping it may have evicted another.
      if (result.ok) await this.recheck();
      this.later();
    });
  }

  /** Forgets copies that are no longer in the cache. */
  private async recheck(): Promise<void> {
    for (const copy of [...this.copies]) {
      const item = this.store.project.media.find((m) => m.id === copy.media);
      if (copy.file && (!item || !(await this.cache.getFile(keyOf(item, copy)))))
        this.set(copy, { file: null });
    }
  }

  private set(stretch: Stretch, change: Partial<Copy>): void {
    if (this.disposed) return;
    const { media, from, to } = stretch;
    const before = this.copies.find((c) => same(c, stretch));
    const next: Copy = {
      ...(before ?? { media, from, to, file: null, job: null, given: false }),
      ...change,
    };
    this.copies = [...this.copies.filter((c) => c !== before), next];
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const copy of this.copies) if (copy.job !== null) this.jobs.cancel(copy.job);
    this.worker.close();
    for (const undo of this.cleanup) undo();
    this.listeners.clear();
  }
}

const same = (a: Stretch, b: Stretch) => a.media === b.media && a.from === b.from && a.to === b.to;

// The open project's reverse copies, for the engine link (like the proxies).
export let reverseCopies: ReverseCopies | null = null;
const waiting = new Set<(copies: ReverseCopies | null) => void>();

declare global {
  interface Window {
    /** Dev builds only: the open project's reverse copies, for the end-to-end checks. */
    renderlyReverse?: ReverseCopies | null;
  }
}

export function setReverseCopies(copies: ReverseCopies | null): void {
  reverseCopies = copies;
  if (import.meta.env.DEV) window.renderlyReverse = copies;
  for (const listener of waiting) listener(copies);
}

/** Calls `listener` with the open project's reverse copies now and whenever they change. */
export function onReverseCopies(listener: (copies: ReverseCopies | null) => void): () => void {
  waiting.add(listener);
  listener(reverseCopies);
  return () => waiting.delete(listener);
}
