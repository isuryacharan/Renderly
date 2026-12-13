// Prerendering (S9.3, decision 0055). Stretches of the timeline that this machine cannot draw at
// full rate are drawn ahead in the background, exactly as an export of them would be, and played
// from their files. This class decides which ranges to render, renders them as one job at a time,
// and says which files playback may show for the project as it is now.
//
// A range's file is named by everything its pictures depend on (engine prerender.ts), so nothing
// is ever invalidated: after an edit the changed ranges simply have other names, and after an undo
// the old names, and files, are there again.
//
// Only playback reads these files. A resting picture, scrubbing, scopes, the eyedropper and every
// export draw from the footage.

import { PERSON_MODEL } from "@renderly/ai";
import { flicksPerFrame, type Jobs, type ProjectStore, type ViewStore } from "@renderly/core";
import {
  cacheEncoding,
  createExporter,
  encodingName,
  rangeAt,
  RangeKeys,
  rangeFrames,
  rangeLength,
  rangeLoads,
  rangeNeed,
  toTimeline,
  type CachedRange,
  type CacheEncoding,
  type Exporter,
  type Prerender as OpenPrerender,
  type RangePlay,
  type RenderStats,
  type Timeline,
} from "@renderly/engine";
import { budgets } from "@renderly/media";
import type { RangeStore } from "@renderly/storage";
import { speech } from "../ai/speech";
import type { MediaStatus } from "../editor/media-status";
import { frameSettings, type Exports } from "../export/exports";
import type { ExportSnapshot } from "../export/snapshot";
import { t } from "../i18n";
import { appVersion } from "../diagnostics";
import { ByteNames, contentOf } from "./identity";
import { autoRender, setAutoRender } from "./settings";

/** What the ruler shows of a range; null: nothing to say (it plays live). */
export type RangeState = "cached" | "rendering" | "needed";

export interface RangeMark {
  start: number;
  end: number;
  state: RangeState;
}

/** How long the project must rest before it is looked at again, ms. */
const LOOK_MS = 200;
/** How long it must rest before rendering starts by itself, ms. */
const REST_MS = 3000;
/** The longest stretch of work on the page's thread before it is let go, ms. */
const SLICE_MS = 6;
/** Plays remembered, by range. */
const PLAYS_KEPT = 2000;

interface View {
  snap: ExportSnapshot;
  timeline: Timeline;
  stamp: string;
}

export class Prerender {
  private readonly keys = new RangeKeys();
  private readonly bytes = new ByteNames(() => {
    this.keys.retry();
    this.changed();
  });
  /** The project as `keys` has it. */
  private now: View | null = null;
  private stale = true;
  /** Whole files found or made, by key. */
  private readonly files = new Map<string, File>();
  /** How ranges have played live here, by shape. */
  private readonly plays = new Map<string, RangePlay>();
  private readonly effectMs = new Map<string, number>();
  /** Shapes asked for by hand, and those that could not be rendered or were declined. */
  private readonly asked = new Set<string>();
  private readonly declined = new Set<string>();
  private readonly encodings = new Map<string, Promise<CacheEncoding | null>>();
  private encoding: { size: string; found: CacheEncoding | null } | null = null;
  private auto = autoRender();
  /** The job, and the range being drawn. */
  private job: { id: number; stop: () => void } | null = null;
  private rendering: { key: string; open: OpenPrerender } | null = null;
  private pausedByHand = false;
  private lastEdit = 0;
  /** The store has no room for another range on the timeline. */
  full = false;
  /** Each range's load, worked out when first asked for of a timeline. */
  private loads: { of: Timeline; list: ReturnType<typeof rangeLoads> } | null = null;
  private held = false;
  private marksNow: RangeMark[] = [];
  private looking = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly cleanup: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly store: RangeStore,
    private readonly projects: ProjectStore,
    private readonly view: ViewStore,
    private readonly status: MediaStatus,
    private readonly exports: Exports,
    private readonly canWrite: () => boolean,
    /** Says when something else pictures are drawn from changed (LUTs, packs, fonts). */
    sources: readonly ((listener: () => void) => () => void)[],
  ) {
    this.cleanup.push(projects.subscribe(() => this.edited()));
    this.cleanup.push(status.subscribe(() => this.changed()));
    for (const subscribe of sources) this.cleanup.push(subscribe(() => this.changed()));
    this.cleanup.push(
      view.select(
        (s) => s.sequence,
        () => this.changed(),
      ),
      view.select(
        (s) => s.playing || s.scrubbing,
        () => {
          this.hold();
          if (!this.busy()) this.changed();
        },
      ),
      this.jobs.subscribe(() => this.hold()),
    );
    void store.open().then(() => this.changed());
  }

  private get jobs(): Jobs {
    return this.exports.jobs;
  }

  // --- what playback may show ---

  /**
   * The files for the ranges of the project as it is this moment. Quick: it only knows ranges it
   * has looked at before, so after an edit the changed ones are simply not among them.
   */
  ranges(): { ranges: CachedRange[]; frame: number; length: number } {
    const ranges: CachedRange[] = [];
    // With nothing rendered the project need not be looked at, only its frame rate.
    if (this.files.size > 0) this.refresh();
    const snap = this.now?.snap;
    if (!snap) return { ranges, frame: 0, length: 0 };
    if (this.files.size === 0)
      return { ranges, frame: flicksPerFrame(snap.fps), length: rangeLength(snap.fps) };
    for (let i = 0; i < this.keys.count; i++) {
      const key = this.keys.key(i);
      const file = key ? this.files.get(key) : undefined;
      if (!key || !file) continue;
      const { from, to } = this.range(i, snap);
      ranges.push({ key, file, start: from, end: to });
    }
    return { ranges, frame: flicksPerFrame(snap.fps), length: rangeLength(snap.fps) };
  }

  /** A file the renderer could not play: deleted, and the range is drawn live. */
  failed(key: string): void {
    this.files.delete(key);
    void this.store.drop(key).then(() => this.changed());
  }

  // --- the cost model ---

  /** The renderer's report, once a second: how ranges played live, and what effects take. */
  report(stats: RenderStats): void {
    for (const effect of stats.effects)
      if (effect.ms !== undefined) this.effectMs.set(effect.key, effect.ms);
    const snap = this.now?.snap;
    if (!snap || this.stale || stats.ranges.live.length === 0) return;
    const half = rangeFrames(snap.fps) / 2;
    let news = false;
    for (const play of stats.ranges.live) {
      const shape = this.keys.shape(Math.round(play.start / rangeLength(snap.fps)));
      if (!shape || (play.due < half && this.plays.has(shape))) continue;
      this.plays.delete(shape);
      this.plays.set(shape, play);
      news = true;
    }
    for (const shape of this.plays.keys()) {
      if (this.plays.size <= PLAYS_KEPT) break;
      this.plays.delete(shape);
    }
    if (news) this.mark();
  }

  private need(index: number) {
    const shape = this.keys.shape(index);
    if (!shape || !this.now) return null;
    const { snap, timeline } = this.now;
    if (this.loads?.of !== timeline)
      this.loads = { of: timeline, list: rangeLoads(timeline, snap.fps) };
    const load = this.loads.list[index];
    if (!load) return null;
    return rangeNeed(load, this.plays.get(shape), {
      // One of the pool is kept for seeks and keyframe updates.
      decoders: budgets().decoderPool - 1,
      effectMs: this.effectMs,
      fps: snap.fps,
    });
  }

  // --- for the interface ---

  get automatic(): boolean {
    return this.auto;
  }

  setAutomatic(on: boolean): void {
    this.auto = on;
    setAutoRender(on);
    if (on) {
      this.declined.clear();
      this.full = false;
      this.lastEdit = 0;
    } else if (this.asked.size === 0) this.job?.stop();
    this.changed();
  }

  /** Ranges to show on the ruler, joined where they touch and are alike. */
  marks(): readonly RangeMark[] {
    return this.marksNow;
  }

  /** Whether ranges can be rendered here: not without a video encoder that keeps a fixed quality. */
  get supported(): boolean {
    return this.encoding === null || this.encoding.found !== null;
  }

  /** Whether parts over budget will be rendered without asking. */
  get willRender(): boolean {
    return this.auto && !this.full && this.canWrite() && this.supported;
  }

  get working(): boolean {
    return this.job !== null;
  }

  async usage(): Promise<{ ranges: number; bytes: number }> {
    return this.store.usage();
  }

  /** Rendered ranges kept for the project, those of earlier edits included. */
  count = 0;

  /**
   * Asks for the ranges of [from, to): how many will be rendered, or null when there is nothing
   * on the timeline there.
   */
  async render(from: number, to: number): Promise<number | null> {
    this.refresh();
    const snap = this.now?.snap;
    if (!snap) return null;
    const length = rangeLength(snap.fps);
    const first = Math.max(0, Math.floor(from / length));
    const last = Math.min(this.keys.count, Math.max(first + 1, Math.ceil(to / length)));
    const found: string[] = [];
    let drawn = 0;
    for (let i = first; i < last; i++) {
      const key = await this.keys.compute(i);
      const shape = this.keys.shape(i);
      if (!shape) continue;
      drawn++;
      if (key && this.files.has(key)) continue;
      if (key && (await this.find(key))) continue;
      found.push(shape);
    }
    for (const shape of found) {
      this.asked.add(shape);
      this.declined.delete(shape);
    }
    this.full = false;
    if (found.length > 0) this.begin();
    this.mark();
    return drawn === 0 ? null : found.length;
  }

  /** Deletes every rendered range of the project. */
  async clear(): Promise<number> {
    this.job?.stop();
    const { ranges } = await this.store.usage();
    this.files.clear();
    this.asked.clear();
    // Nothing is rendered again by itself until the project changes or the switch is used.
    for (let i = 0; i < this.keys.count; i++) {
      const shape = this.keys.shape(i);
      if (shape) this.declined.add(shape);
    }
    await this.store.clear();
    this.count = 0;
    this.mark();
    this.tell();
    return ranges;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once nothing is being looked for or rendered (tests). */
  async idle(): Promise<void> {
    while (this.timer !== null || this.looking || this.job !== null)
      await new Promise((resolve) => setTimeout(resolve, 20));
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.restTimer) clearTimeout(this.restTimer);
    this.job?.stop();
    for (const undo of this.cleanup) undo();
    this.listeners.clear();
    void this.store.flush().catch(() => undefined);
  }

  // --- following the project ---

  private edited(): void {
    this.lastEdit = performance.now();
    this.full = false;
    this.changed();
  }

  /** Something pictures depend on may have changed: looked at once things rest a little. */
  private changed(): void {
    if (this.disposed) return;
    this.stale = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.look();
    }, LOOK_MS);
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }

  /** The keys follow the project as it is now (a preview of a drag included). */
  private refresh(): void {
    if (!this.stale || this.disposed) return;
    this.stale = false;
    const snap = this.exports.snapshot({});
    if (!snap) {
      this.now = null;
      return;
    }
    this.now = this.use(this.keys, snap);
  }

  private use(keys: RangeKeys, snap: ExportSnapshot): View {
    const names = new Map<File, string>();
    for (const item of this.projects.project.media) {
      const state = this.status.get(item.id);
      if (state?.status === "online") names.set(state.file, JSON.stringify(item.fingerprint));
    }
    const { content, stamp } = contentOf(
      snap,
      this.bytes,
      (file) => names.get(file) ?? null,
      speech.state(PERSON_MODEL) === "installed" ? PERSON_MODEL : null,
    );
    const timeline = toTimeline(snap.cuts);
    const size = `${snap.width}x${snap.height}`;
    if (this.encoding?.size !== size) this.encoding = null;
    const codec = this.encoding?.found;
    keys.set(
      timeline,
      {
        width: snap.width,
        height: snap.height,
        fps: snap.fps,
        background: snap.background,
        salt: `${appVersion() ?? "dev"}|${codec ? encodingName(codec) : "none"}`,
      },
      content,
      stamp,
    );
    return { snap, timeline, stamp };
  }

  private async look(): Promise<void> {
    if (this.looking || this.disposed) return;
    this.looking = true;
    try {
      const sequence = this.exports.snapshot({});
      if (sequence && this.encoding?.size !== `${sequence.width}x${sequence.height}`) {
        const size = `${sequence.width}x${sequence.height}`;
        let found = this.encodings.get(size);
        if (!found) {
          found = cacheEncoding(sequence.width, sequence.height);
          this.encodings.set(size, found);
        }
        this.encoding = { size, found: await found };
        this.stale = true;
      }
      this.refresh();
      const view = this.now;
      if (!view) return;
      // Every range's key is needed only to find files there may be.
      this.count = (await this.store.usage()).ranges;
      const anything = this.count > 0;
      let since = performance.now();
      let found = false;
      for (const i of this.nearest()) {
        const shape = this.keys.shape(i);
        if (!shape) continue;
        if (!anything && !this.asked.has(shape) && !this.need(i)) continue;
        if (performance.now() - since > SLICE_MS) {
          await new Promise((resolve) => setTimeout(resolve));
          since = performance.now();
        }
        if (this.stale || this.disposed) return;
        const known = this.keys.key(i) !== undefined;
        const key = await this.keys.compute(i);
        // A key worked out anew may be one whose file is there already, as after an undo.
        if (key && (this.files.has(key) ? !known : await this.find(key))) found = true;
        if (this.stale || this.disposed) return;
      }
      if (found) this.tell();
      this.mark();
      this.rest();
    } catch {
      // Unreadable storage: everything is drawn live.
    } finally {
      this.looking = false;
      if (this.stale && this.timer === null) this.changed();
    }
  }

  private async find(key: string): Promise<boolean> {
    if (!this.store.has(key)) return false;
    const file = await this.store.file(key);
    if (file) this.files.set(key, file);
    return file !== null;
  }

  /** Range numbers, from the playhead on and then those before it. */
  private nearest(): number[] {
    const snap = this.now?.snap;
    if (!snap) return [];
    const at = Math.floor(this.view.get().playhead / rangeLength(snap.fps));
    const all = Array.from({ length: this.keys.count }, (_, i) => i);
    return [...all.filter((i) => i >= at), ...all.filter((i) => i < at).reverse()];
  }

  private range(index: number, snap: ExportSnapshot) {
    return rangeAt(index, snap.fps, this.now?.timeline.duration ?? 0);
  }

  /** Works out the ruler's marks, and tells when they changed. */
  private mark(): void {
    // Between an edit and the next look the last marks stay, rather than blink.
    if (this.stale) return;
    const snap = this.now?.snap;
    const out: RangeMark[] = [];
    if (snap)
      for (let i = 0; i < this.keys.count; i++) {
        const shape = this.keys.shape(i);
        if (!shape) continue;
        const key = this.keys.key(i);
        const state: RangeState | null =
          key && this.files.has(key)
            ? "cached"
            : key && this.rendering?.key === key
              ? "rendering"
              : this.asked.has(shape) || this.need(i)
                ? "needed"
                : null;
        if (!state) continue;
        const { from, to } = this.range(i, snap);
        const last = out.at(-1);
        if (last && last.end === from && last.state === state) last.end = to;
        else out.push({ start: from, end: to, state });
      }
    if (JSON.stringify(out) === JSON.stringify(this.marksNow)) return;
    this.marksNow = out;
    this.tell();
  }

  // --- rendering ---

  /** Something that should not be slowed down is going on, or an edit is still being made. */
  private busy(): boolean {
    const { playing, scrubbing } = this.view.get();
    return (
      playing ||
      scrubbing ||
      this.projects.project !== this.projects.committed ||
      this.jobs.list().some((job) => job.state === "running" && job.kind.startsWith("export"))
    );
  }

  private hold(): void {
    const held = this.busy() || this.pausedByHand;
    if (held === this.held) return;
    this.held = held;
    this.rendering?.open.hold(held);
  }

  /** Starts rendering by itself once the project has rested long enough. */
  private rest(): void {
    if (this.restTimer) clearTimeout(this.restTimer);
    this.restTimer = null;
    if (this.job || this.next() === null) return;
    const wait = this.asked.size > 0 ? 0 : this.lastEdit + REST_MS - performance.now();
    if (wait <= 0 && !this.busy()) this.begin();
    else
      this.restTimer = setTimeout(
        () => {
          this.restTimer = null;
          this.rest();
        },
        Math.max(1000, wait),
      );
  }

  /** The next range to render: asked for first, then those over budget, nearest first. */
  private next(): number | null {
    if (!this.canWrite() || this.full || this.encoding?.found === null) return null;
    let second: number | null = null;
    for (const i of this.nearest()) {
      const shape = this.keys.shape(i);
      if (!shape || this.declined.has(shape)) continue;
      const key = this.keys.key(i);
      if (key === null || (key && this.files.has(key))) continue;
      if (this.asked.has(shape)) return i;
      if (this.auto && second === null && this.need(i)) second = i;
    }
    return second;
  }

  private begin(): void {
    if (this.job || this.disposed || !this.canWrite()) return;
    const byHand = this.asked.size > 0;
    let cancelled = false;
    const { id, done } = this.jobs.start<{ ranges: number }>(
      "prerender",
      t("prerender.job"),
      (report) => {
        let exporter: Exporter | null = null;
        const getExporter = () => (exporter ??= createExporter());
        return {
          done: this.work(getExporter, report, () => cancelled).finally(() => exporter?.dispose()),
          cancel: () => {
            cancelled = true;
            // Stopped by hand: what was still to do is not taken up again by itself.
            this.asked.clear();
            for (let i = 0; i < this.keys.count; i++) {
              const shape = this.keys.shape(i);
              if (shape && this.need(i)) this.declined.add(shape);
            }
            this.rendering?.open.close();
          },
          pause: () => {
            this.pausedByHand = true;
            this.hold();
          },
          resume: () => {
            this.pausedByHand = false;
            this.hold();
          },
        };
      },
    );
    this.job = {
      id,
      stop: () => {
        cancelled = true;
        this.rendering?.open.close();
      },
    };
    void done.then((result) => {
      this.job = null;
      this.rendering = null;
      this.pausedByHand = false;
      if (this.disposed) return;
      // Work nobody asked for does not stay on the jobs list.
      if (result.ok && !byHand) this.jobs.forget(id);
      this.changed();
    });
  }

  /**
   * Renders ranges until none is left to render. It works from a snapshot of the project, taken
   * again whenever an edit made that one old; a range whose pictures the edit left alone is
   * finished first.
   */
  private async work(
    exporter: () => Exporter,
    report: (progress: { done: number; total: number; held?: boolean }) => void,
    cancelled: () => boolean,
  ) {
    let ranges = 0;
    let problem: string | null = null;
    let finished = 0;
    while (!cancelled() && !this.disposed) {
      // The fonts its words need first: until then those ranges have no key.
      const before = this.projects.project;
      const snap = await this.exports.snapshotWithFonts();
      if (!snap || cancelled()) break;
      if (before !== this.projects.project) continue;
      if (this.busy() || this.looking || this.timer !== null) {
        report({ done: finished, total: finished + this.left(), held: true });
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      // The keys, and the files and data the pictures are drawn from, from one snapshot.
      this.now = this.use(this.keys, snap);
      this.stale = false;
      const encoding = this.encoding?.found;
      if (!encoding || this.next() === null) break;
      const open = exporter().prerender({
        sources: snap.files,
        cuts: snap.cuts,
        settings: frameSettings(snap),
        encoding,
      });
      const view = this.now;
      try {
        while (!cancelled() && this.now === view && !this.stale) {
          const index = this.next();
          if (index === null) break;
          const shape = this.keys.shape(index) as string;
          const key = await this.keys.compute(index);
          if (this.now !== view || this.stale) break;
          if (key === null || (await this.find(key))) {
            this.asked.delete(shape);
            if (key === null) this.declined.add(shape);
            continue;
          }
          const file = await this.store.create(key);
          if (!file) return { ok: false as const, reason: "cancelled" as const };
          const { from, frames } = this.range(index, snap);
          this.rendering = { key, open };
          this.held = false;
          this.hold();
          this.mark();
          const base = finished;
          try {
            const bytes = await open.range({
              from,
              frames,
              file,
              onFrame: (done) => report({ done: base + done / frames, total: base + this.left() }),
            });
            this.rendering = null;
            if (bytes === null) {
              await this.store.drop(key);
              break;
            }
            const kept = await this.store.keep(key, this.needed());
            if (kept && (await this.find(key))) {
              ranges++;
              finished++;
              report({ done: finished, total: finished - 1 + this.left() });
            } else {
              this.full = true;
              problem = t("prerender.full");
            }
            this.forgetEvicted();
            this.count = (await this.store.usage()).ranges;
            this.tell();
          } catch (error) {
            this.rendering = null;
            await this.store.drop(key).catch(() => undefined);
            this.declined.add(shape);
            problem = error instanceof Error ? error.message : String(error);
          }
          this.asked.delete(shape);
          this.mark();
        }
      } finally {
        this.rendering = null;
        open.close();
      }
      if (this.stale) {
        // An edit: the rest is worked out again before going on.
        if (this.timer === null) this.changed();
        continue;
      }
      if (this.next() === null) break;
    }
    this.mark();
    if (cancelled()) return { ok: false as const, reason: "cancelled" as const };
    if (problem !== null && ranges === 0)
      return { ok: false as const, reason: "failed" as const, message: problem };
    return { ok: true as const, value: { ranges } };
  }

  /** How many ranges there are still to render. */
  private left(): number {
    let left = 0;
    for (let i = 0; i < this.keys.count; i++) {
      const shape = this.keys.shape(i);
      if (!shape || this.declined.has(shape)) continue;
      const key = this.keys.key(i);
      if (key && this.files.has(key)) continue;
      if (this.asked.has(shape) || (this.auto && this.need(i))) left++;
    }
    return Math.max(1, left);
  }

  /** The keys of every range on the timeline: the last to be evicted. */
  private needed(): Set<string> {
    const out = new Set<string>();
    for (let i = 0; i < this.keys.count; i++) {
      const key = this.keys.key(i);
      if (key) out.add(key);
    }
    return out;
  }

  private forgetEvicted(): void {
    for (const key of [...this.files.keys()]) if (!this.store.has(key)) this.files.delete(key);
  }
}

// The open project's prerendering, for the engine link, the timeline and the actions.
export let prerender: Prerender | null = null;
const waiting = new Set<(value: Prerender | null) => void>();

declare global {
  interface Window {
    /** Dev builds only: the open project's prerendering, for the end-to-end checks. */
    renderlyPrerender?: Prerender | null;
  }
}

export function setPrerender(value: Prerender | null): void {
  prerender = value;
  if (import.meta.env.DEV) window.renderlyPrerender = value;
  for (const listener of waiting) listener(value);
}

/** Calls `listener` with the open project's prerendering now and whenever it changes. */
export function onPrerender(listener: (value: Prerender | null) => void): () => void {
  waiting.add(listener);
  listener(prerender);
  return () => waiting.delete(listener);
}
