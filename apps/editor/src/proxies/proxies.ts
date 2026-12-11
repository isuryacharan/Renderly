// A project's proxies (S9.1, decision 0047): which media items have one in `cache/proxies/`, the
// jobs making them (the session's jobs list, one transcode at a time), removal, the per-project
// toggle (view state in this browser), and the suggestion to make them.
//
// The engine link asks `pictureFile(media)` for the file a clip's pictures are decoded from: the
// proxy when proxies are on and one is present, else null (the original). Sound and export never
// ask. The link and the bin follow `subscribe`.

import type { Jobs, MediaItem, ProjectStore } from "@renderly/core";
import {
  createProxies,
  LONG_GOP_SECONDS,
  needsProxy,
  type Proxies,
  type ProxyTask,
} from "@renderly/media";
import { proxyKey, proxyTarget, readProxy, removeProxy, type Dir } from "@renderly/storage";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";
import { proxiesOn, setProxiesOn, PROXY_SETTINGS_KEY } from "./settings";

export interface ProxyState {
  /** The proxy's file name in cache/proxies/. */
  key: string;
  /** The proxy, when there is one. */
  file: File | null;
  /** The job making it, while one runs. */
  job: number | null;
}

export type ProxySuggestion = "long-gop" | "lagging";

/** A media item that can have a proxy: video larger than the proxy box. */
export function proxyEligible(item: MediaItem): boolean {
  return item.video !== undefined && needsProxy(item.video.width, item.video.height);
}

/**
 * Whether to suggest proxies, and why: never when they are on with every candidate made, or once
 * dismissed. `candidates` are eligible items on the timeline that have no proxy and no job.
 */
export function proxySuggestion(input: {
  on: boolean;
  dismissed: boolean;
  candidates: readonly { longestGap: number | null }[];
  lagging: boolean;
}): ProxySuggestion | null {
  if (input.dismissed || input.candidates.length === 0) return null;
  if (input.lagging) return "lagging";
  if (input.candidates.some((c) => c.longestGap !== null && c.longestGap > LONG_GOP_SECONDS))
    return "long-gop";
  return null;
}

type Listener = () => void;

export class ProjectProxies {
  private readonly states = new Map<string, ProxyState>();
  private readonly listeners = new Set<Listener>();
  /** Longest keyframe gap per media item (seconds), measured once a session. */
  private readonly gaps = new Map<string, number | null>();
  private readonly tasks = new Map<string, ProxyTask | null>();
  private readonly worker: Proxies;
  private enabled: boolean;
  private dismissed = false;
  private lagging = false;
  private disposed = false;
  private refreshing: Promise<void> = Promise.resolve();
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly dir: Dir,
    private readonly store: ProjectStore,
    private readonly status: MediaStatus,
    private readonly jobs: Jobs,
    private readonly canWrite: () => boolean,
    worker?: Proxies,
  ) {
    this.worker = worker ?? createProxies();
    this.enabled = proxiesOn(store.project.id);
    void this.refresh();
    const onFocus = () => void this.refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== PROXY_SETTINGS_KEY) return;
      const on = proxiesOn(this.store.project.id);
      if (on !== this.enabled) {
        this.enabled = on;
        this.changed();
      }
    };
    addEventListener("focus", onFocus);
    addEventListener("storage", onStorage);
    this.cleanup.push(() => removeEventListener("focus", onFocus));
    this.cleanup.push(() => removeEventListener("storage", onStorage));
    // New media and newly reachable files: look for their proxies.
    let media = store.project.media;
    this.cleanup.push(
      store.subscribe(() => {
        // Clips placed on the timeline: measure their footage for the suggestion.
        this.measureGaps();
        if (store.project.media === media) return;
        media = store.project.media;
        void this.refresh();
      }),
    );
    this.cleanup.push(status.subscribe(() => this.measureGaps()));
  }

  // --- reading ---

  get on(): boolean {
    return this.enabled;
  }

  /** Proxies on or off for this project, in this browser. */
  setOn(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    setProxiesOn(this.store.project.id, on);
    if (on) this.dismissed = true;
    this.changed();
  }

  state(media: string): ProxyState | undefined {
    return this.states.get(media);
  }

  /** The file a clip's pictures are decoded from instead of the original, or null. */
  pictureFile(media: string): File | null {
    if (!this.enabled) return null;
    return this.states.get(media)?.file ?? null;
  }

  /** Eligible media items. */
  eligible(): MediaItem[] {
    return this.store.project.media.filter(proxyEligible);
  }

  /** Eligible items that have no proxy and none being made. */
  missing(): MediaItem[] {
    return this.eligible().filter((item) => {
      const state = this.states.get(item.id);
      return !state?.file && state?.job == null;
    });
  }

  /** Items with a proxy. */
  made(): MediaItem[] {
    return this.eligible().filter((item) => this.states.get(item.id)?.file);
  }

  /** Why to suggest proxies now, or null. */
  suggestion(): ProxySuggestion | null {
    const used = this.mediaOnTimeline();
    return proxySuggestion({
      on: this.enabled,
      dismissed: this.dismissed,
      candidates: this.missing()
        .filter((item) => used.has(item.id))
        .map((item) => ({ longestGap: this.gaps.get(item.id) ?? null })),
      lagging: this.lagging,
    });
  }

  /** "Not now": no suggestion for this project until it is opened again. */
  dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    this.changed();
  }

  /** Playback lagged (Auto quality stepped down, or frames were dropped on two plays in a row). */
  noteLag(): void {
    if (this.lagging) return;
    this.lagging = true;
    this.changed();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once every proxy has been looked for (tests). */
  idle(): Promise<void> {
    return this.refreshing;
  }

  /** Looks for every eligible item's proxy in cache/proxies/. */
  refresh(): Promise<void> {
    const run = async () => {
      let changed = false;
      for (const item of this.eligible()) {
        const key = proxyKey(item);
        const before = this.states.get(item.id);
        if (before?.job != null) continue;
        const file = await readProxy(this.dir, key);
        if (this.disposed) return;
        if (
          before?.key === key &&
          (before.file === null) === (file === null) &&
          before.file?.size === file?.size
        )
          continue;
        this.states.set(item.id, { key, file, job: null });
        changed = true;
      }
      if (changed) this.changed();
      this.measureGaps();
    };
    this.refreshing = this.refreshing.then(run, run);
    return this.refreshing;
  }

  // --- making and removing ---

  /**
   * Starts a job for each item (all missing ones when left out) that is eligible, online, without
   * a proxy and not being made. Returns how many started. Only the writer tab makes proxies.
   */
  make(ids?: readonly string[], options: { seconds?: number } = {}): number {
    if (!this.canWrite()) return 0;
    const wanted = ids ? new Set(ids) : null;
    let started = 0;
    for (const item of this.missing()) {
      if (wanted && !wanted.has(item.id)) continue;
      const state = this.status.get(item.id);
      if (state?.status !== "online" || state.unsupported) continue;
      this.start(item, state.file, options);
      started++;
    }
    if (started > 0) this.dismissed = true;
    return started;
  }

  private start(item: MediaItem, source: File, options: { seconds?: number }): void {
    const key = proxyKey(item);
    const { id, done } = this.jobs.start<{ key: string; bytes: number }>(
      "proxy",
      t("bin.proxy.job", { name: item.name }),
      (report) => {
        let cancelled = false;
        let task: ProxyTask | null = null;
        const run = async () => {
          const target = await proxyTarget(this.dir, key);
          if (cancelled || this.disposed) {
            await removeProxy(this.dir, key);
            return { ok: false as const, reason: "cancelled" as const };
          }
          task = this.worker.make(
            source,
            target,
            ({ done: d, total }) => report({ done: d, total }),
            options,
          );
          this.tasks.set(item.id, task);
          const result = await task.done;
          if (!result.ok) {
            await removeProxy(this.dir, key);
            return result;
          }
          return { ok: true as const, value: { key, bytes: result.value.bytes } };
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
    this.states.set(item.id, { key, file: null, job: id });
    this.changed();
    void done.then(async () => {
      this.tasks.delete(item.id);
      if (this.disposed) return;
      const file = await readProxy(this.dir, key);
      this.states.set(item.id, { key, file, job: null });
      this.changed();
    });
  }

  /** Deletes the proxies of these items (all when left out), cancelling any being made. */
  async remove(ids?: readonly string[]): Promise<number> {
    if (!this.canWrite()) return 0;
    const wanted = ids ? new Set(ids) : null;
    let removed = 0;
    for (const item of this.eligible()) {
      if (wanted && !wanted.has(item.id)) continue;
      const state = this.states.get(item.id);
      if (!state) continue;
      if (state.job !== null) this.jobs.cancel(state.job);
      if (await removeProxy(this.dir, state.key)) removed++;
      this.states.set(item.id, { key: state.key, file: null, job: null });
    }
    this.changed();
    return removed;
  }

  /**
   * The preview started or stopped playing. On the low tier (decision 0022) jobs wait between
   * frames while it plays, so the transcode does not take the decoder and GPU time playback needs.
   */
  playing(playing: boolean, lowTier: boolean): void {
    this.worker.hold(playing && lowTier);
  }

  // --- suggestion ---

  private mediaOnTimeline(): Set<string> {
    const used = new Set<string>();
    for (const sequence of this.store.project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips) if (clip.media) used.add(clip.media);
    return used;
  }

  /** Measures the keyframe spacing of eligible items on the timeline, once each. */
  private measureGaps(): void {
    if (this.disposed) return;
    const used = this.mediaOnTimeline();
    for (const item of this.eligible()) {
      if (this.gaps.has(item.id) || !used.has(item.id)) continue;
      const state = this.status.get(item.id);
      if (state?.status !== "online") continue;
      this.gaps.set(item.id, null);
      void this.worker.gop(state.file).then(({ longestGap }) => {
        if (this.disposed) return;
        this.gaps.set(item.id, longestGap);
        if (longestGap > LONG_GOP_SECONDS) this.changed();
      });
    }
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    this.disposed = true;
    for (const state of this.states.values()) if (state.job !== null) this.jobs.cancel(state.job);
    for (const task of this.tasks.values()) task?.cancel();
    this.worker.close();
    for (const undo of this.cleanup) undo();
    this.listeners.clear();
  }
}

// The open project's proxies, for the engine link and the bin (like the text font feed).
export let projectProxies: ProjectProxies | null = null;
const waiting = new Set<(proxies: ProjectProxies | null) => void>();

declare global {
  interface Window {
    /** Dev builds only: the open project's proxies, for the end-to-end checks. */
    renderlyProxies?: ProjectProxies | null;
  }
}

export function setProjectProxies(proxies: ProjectProxies | null): void {
  projectProxies = proxies;
  if (import.meta.env.DEV) window.renderlyProxies = proxies;
  for (const listener of waiting) listener(proxies);
}

/** Calls `listener` with the open project's proxies now and whenever they change. */
export function onProjectProxies(listener: (proxies: ProjectProxies | null) => void): () => void {
  waiting.add(listener);
  listener(projectProxies);
  return () => waiting.delete(listener);
}

/**
 * Watches the engine's once-a-second stats for footage the preview cannot keep up with: a second
 * with 3 or more dropped or late frames, in two different plays (decision 0047). Auto quality
 * stepping down counts at once; this covers a fixed quality setting.
 */
export class LagWatch {
  private playing = false;
  private lastBad = 0;
  private badThisPlay = false;
  private badPlays = 0;

  /** True once, when the second play with a struggling second is seen. */
  update(stats: { playing: boolean; dropped: number; late: number }): boolean {
    if (!stats.playing) {
      this.playing = false;
      return false;
    }
    const total = stats.dropped + stats.late;
    if (!this.playing) {
      // Totals restart with each play.
      this.playing = true;
      this.badThisPlay = false;
      this.lastBad = 0;
    }
    const since = total < this.lastBad ? total : total - this.lastBad;
    this.lastBad = total;
    if (since < 3 || this.badThisPlay) return false;
    this.badThisPlay = true;
    this.badPlays++;
    return this.badPlays === 2;
  }
}
