// The canvas timeline: the ruler and the track area on one canvas, redrawn only when something
// changed and drawing only what is visible. Pointer, wheel, keyboard and drop handling turn into
// typed commands; drags run as store gestures, so a drag is one undo step and Escape cancels it.
//
// Track headers and the toolbar are React (see Timeline.tsx); this class owns the canvas.

import { generatorName } from "../effects/generators";
import { itemLibrary } from "../items/library";
import {
  hasPicture,
  isImage,
  shownSize,
  clipEnd,
  clipMarkerTimes,
  isBeatMarker,
  createId,
  clipTiming,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  isAdjustment,
  isCamera,
  isNull,
  isShape,
  isText,
  captionsOf,
  captionPageSpans,
  pagesOf,
  pageText,
  visiblePages,
  effectItemKey,
  isGenerator,
  sequenceDuration,
  snapTargets,
  sourceOffset,
  isRemapped,
  remapOf,
  FASTEST,
  type ClipTiming,
  isReversed,
  reversedFrom,
  speedCurveOf,
  trackTransitions,
  transitionOf,
  transitionRoom,
  type Clip,
  type Command,
  type LabelColor,
  type Gesture,
  type MediaItem,
  type Project,
  type ProjectStore,
  type Sequence,
  type Track,
  type ViewStore,
} from "@renderly/core";
import { budgets } from "@renderly/media";
import { ICONS } from "@renderly/ui";
import { cssZoom, localPoint, windowPoint } from "@renderly/ui/react";
import { shapeLabel } from "../shapes/shape";
import { colors, fonts, radius, spacing, textStyles, type ThemeId } from "@renderly/ui/tokens";
import {
  CompoundContentsCache,
  pictureAt,
  soundsBetween,
  type CompoundContents,
} from "../compound/contents";
import type { MediaStatus } from "../editor/media-status";
import { t } from "../i18n";
import { onScaleChange } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";
import { draggedEffect, draggedMedia } from "./drag";
import { t as say } from "../i18n";
import { onPrerender, prerender, type RangeMark } from "../prerender/prerender";
import { clipEffects, clipKeyTimes, moveKeysPayload, type EffectState } from "./marks";
import { stepTracks } from "./track-order";
import { drawLane } from "../graph/draw";
import { chosenProperty, graphProperties } from "../graph/properties";
import { graphState } from "../graph/state";
import {
  CLIP_INSET,
  clampTrackHeight,
  clipsInBox,
  cutAt,
  type Cut,
  edgeScroll,
  firstVisible,
  hitClip,
  layoutRows,
  rowAt,
  rowsHeight,
  RULER_HEIGHT,
  rulerLabel,
  rulerSteps,
  SNAP_PX,
  snapNearest,
  snapSpan,
  timeToX,
  wheelIntent,
  clipsFromTime,
  xToTime,
  zoomAround,
  zoomLimits,
  zoomToFit,
  type Row,
  type View,
} from "./geometry";
import { onCanvasRestored } from "../gpu/canvas-loss";
import { thumbKey, Thumbnails, type ThumbRequest } from "./thumbnails";
import type { Peaks, Waveforms } from "./waveforms";
import { wheelStore } from "./wheel-settings";

/** Waveform pictures kept, and the widest clip (CSS pixels) drawn through one. */
/** Waveform pictures kept (the device profile, decision 0022: 400 on a "high" device). */
const waveCacheEntries = () => budgets().waveformEntries;
const WAVE_CACHE_MAX_WIDTH = 4096;

export type Tool = "select" | "blade";

const SCROLLBAR = 10;
/** The flag at the foot of a clip marker, in pixels (S5.5). */
const MARK_FLAG = 7;
/** A beat marker (S8.4): its tick's height, and the least room between two that are drawn, px. */
const BEAT_TICK = 8;
const BEAT_GAP = 4;
/** Keyframe diamonds on clips, in pixels. */
const KEY_SIZE = 8;
/** Clips narrower than this are drawn as plain rectangles, batched per track. */
const NARROW_PX = 8;
const NAME_ROW = 18;
const AUDIO_STRIP = 14;
const DRAG_THRESHOLD = 3;
/** Marker flags on the ruler: half width, height, and how near a click must be to grab one. */
const MARKER_HALF = 5;
const MARKER_HEIGHT = 11;
const MARKER_GRAB = 6;
/** The line along the top of the ruler over rendered parts (S9.3): its height, and its dashes. */
const RENDERED_HEIGHT = 3;
const RENDERED_DASHES = { cached: null, rendering: [6, 4], needed: [2, 3] } as const;
/** A transition's badge on its cut (S3.3): its height, least width, and the grab zone at its ends. */
const BADGE_HEIGHT = 14;
const BADGE_MIN = 12;
const BADGE_GRAB = 4;
/** The effect mark on clips: its size, and the least visible clip width that shows it. */
const FX_SIZE = 14;
const FX_MIN_PX = 36;

type Drag =
  | { kind: "scrub" }
  | {
      kind: "marker";
      id: string;
      /** The marker's time when grabbed. */
      from: number;
      startT: number;
      gesture: Gesture | null;
      payload: unknown;
    }
  | {
      kind: "key";
      /** The clip as it was when grabbed: every key at `from` on it moves. */
      clip: Clip;
      /** Timeline time of the key when grabbed. */
      from: number;
      gesture: Gesture;
      payload: unknown;
    }
  | { kind: "scrollbar"; startX: number; startT: number }
  | {
      /** Resizing a transition from one end of its badge (S3.3). */
      kind: "transition";
      clip: string;
      edge: "start" | "end";
      overlap: boolean;
      startT: number;
      /** Its length when grabbed. */
      from: number;
      gesture: Gesture | null;
      payload: unknown;
    }
  | {
      kind: "pending-move" | "move";
      startX: number;
      startY: number;
      startT: number;
      rows: Row[];
      startRow: Row;
      clips: string[];
      primary: Clip;
      base: Sequence;
      gesture: Gesture | null;
      payload: unknown;
      trackOffset: number;
    }
  | {
      kind: "trim";
      startT: number;
      edge: "start" | "end";
      clips: string[];
      primary: Clip;
      base: Sequence;
      gesture: Gesture;
      payload: unknown;
    }
  | {
      kind: "box";
      startX: number;
      startY: number;
      startT: number;
      startScrollY: number;
      add: readonly string[];
      moved: boolean;
    };

interface Ghost {
  media: MediaItem;
  /** The track it goes on; null makes a new one (below the last track, or none fits). */
  row: Row | null;
  start: number;
  duration: number;
  insert: boolean;
}

export interface TimelineOptions {
  store: ProjectStore;
  view: ViewStore;
  status: MediaStatus;
  readOnly: () => boolean;
  onError: (message: string) => void;
  /** Called after the tool, snapping or vertical scroll changed. */
  onChange: () => void;
  /** Waveform peaks for clips with sound; without them sound is a flat line. */
  waveforms?: Waveforms;
  /** A marker was double-clicked: open its editor. */
  onEditMarker?: (id: string) => void;
  /** A compound clip (now the selection) was double-clicked: open it. */
  onOpenCompound?: () => void;
  /**
   * A library effect was dropped (S3.4): on a clip, or at a time on an effect track's empty
   * stretch. Returns false when it cannot go there (the drag then shows no drop).
   */
  onEffectDrop?: (key: string, target: EffectDropTarget) => void;
  /**
   * A dragged library item's default length (flicks) and placement when it is a transition, else
   * null: transitions go on cuts, everything else as `onEffectDrop` says.
   */
  transitionDefaults?: (key: string) => { duration: number; overlap: boolean } | null;
  /** A library transition was dropped on the cut at the end of clip `clip`. */
  onTransitionDrop?: (key: string, clip: string) => void;
}

/** What a waveform is drawn from: the loudest peak (0-255) between two times of the clip. */
interface Loudness {
  /** Names the sound as it is now; another key when any of it changes or more peaks arrive. */
  key: string;
  /** -1 where no peak is computed yet. */
  between(t0: number, t1: number): number;
}

const FLICKS = 705_600_000;

/** Where a dragged library effect lands: a clip, or a time on an effect track. */
export type EffectDropTarget = { clip: string } | { track: string; time: number };

/** Where a dragged transition lands: a cut and the stretch it takes, or a refusal at the pointer. */
type TransitionGhost =
  | { kind: "cut"; cut: Cut; replace: boolean; x0: number; x1: number }
  | { kind: "refused"; message: string; x: number; y: number };

export class TimelineView {
  readonly canvas = document.createElement("canvas");
  /** The sound peaks the timeline draws, for other readers of how loud a file is (S11.5). */
  get waveforms(): Waveforms | undefined {
    return this.options.waveforms;
  }
  private readonly ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private dirty = true;
  private frameId = 0;
  private theme: ThemeId = "dark";

  tool: Tool = "select";
  snapping = true;
  /**
   * Drops and moves insert (pushing later clips along) instead of overwriting. Holding Ctrl (Cmd)
   * while dragging does the other one; the mode shows next to what is being dragged.
   */
  insertMode = false;
  /** Track heights the person dragged, by track id; kept per project in this browser. */
  private heights: Record<string, number> = {};
  /** Vertical scroll of the track rows, in pixels. */
  scrollY = 0;
  /** Milliseconds the last redraw took. */
  lastDrawMs = 0;
  draws = 0;

  private drag: Drag | null = null;
  private pointer = { x: 0, y: 0, ctrl: false };
  private snapLine: number | null = null;
  private bladeAt: number | null = null;
  private ghost: Ghost | null = null;
  /** A library effect dragged over the timeline: what it would land on (S3.4). */
  private effectGhost: { target: EffectDropTarget; row: Row; x0: number; x1: number } | null = null;
  /** A library transition dragged over the timeline: the cut it would go on, or why not. */
  private transitionGhost: TransitionGhost | null = null;
  /**
   * Clips being dragged onto a magnetic track: drawn where the pointer has them, over an outline
   * of the place they will land (a magnetic track packs them into a slot while dragging).
   */
  private floating: { ids: Set<string>; items: { clip: Clip; row: number }[] } | null = null;
  private box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private follow = true;
  private readonly thumbs: Thumbnails;
  /** Scratch for one clip's waveform bar heights, reused every draw. */
  private waveBars = new Float32Array(0);
  /** Clips' waveforms drawn once (renderWaveform), least recently used first. */
  private readonly waveCache = new Map<string, OffscreenCanvas>();
  /** What the compound clips on screen hold (S7.2), for their thumbnails and waveforms. */
  private readonly contents = new CompoundContentsCache();
  private readonly textWidths = new Map<string, number>();
  /** The project's media by id, rebuilt each draw. */
  private mediaById = new Map<string, MediaItem>();
  /** Where each clip's effect mark was drawn in the last draw (canvas pixels), for the checks. */
  private readonly effectMarks = new Map<string, { x: number; y: number; size: number }>();
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly host: HTMLElement,
    private readonly options: TimelineOptions,
  ) {
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("No 2D canvas");
    this.ctx = ctx;
    this.canvas.className = "timeline__canvas";
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("role", "application");
    this.canvas.setAttribute("aria-label", "Timeline tracks");
    this.canvas.setAttribute("aria-roledescription", "timeline");
    host.appendChild(this.canvas);
    this.theme = resolvedTheme();
    this.scrollY = options.view.get().scroll.y;
    try {
      const saved = JSON.parse(localStorage.getItem(this.heightsKey) ?? "null") as unknown;
      if (saved && typeof saved === "object")
        for (const [track, height] of Object.entries(saved))
          if (typeof height === "number" && Number.isFinite(height)) this.heights[track] = height;
    } catch {
      // nothing kept
    }

    this.thumbs = new Thumbnails(
      (media) => {
        const state = options.status.get(media);
        return state?.status === "online" && !state.unsupported ? state.file : null;
      },
      () => this.invalidate(),
    );

    const resize = new ResizeObserver(() => this.resize());
    resize.observe(host);
    this.cleanup.push(() => resize.disconnect());
    // The interface scale changes the canvas's size on screen but not its CSS size.
    this.cleanup.push(onScaleChange(() => this.resize()));
    this.resize();

    this.cleanup.push(options.store.subscribe(() => this.invalidate()));
    this.cleanup.push(graphState.subscribe(() => this.invalidate()));
    this.cleanup.push(options.status.subscribe(() => this.invalidate()));
    this.cleanup.push(
      options.view.subscribe(() => {
        this.invalidate();
      }),
    );
    this.cleanup.push(
      options.view.select(
        (s) => s.playhead,
        (t) => {
          if (this.follow && !this.drag) this.followPlayhead(t);
        },
      ),
    );

    // A compound clip opened or left: another sequence's rows, at their own scroll.
    this.cleanup.push(
      options.view.select(
        (s) => s.sequence,
        () => {
          if (this.drag) this.cancelDrag();
          this.scrollY = options.view.get().scroll.y;
          options.onChange();
        },
      ),
    );

    // Parts rendered for playback, for the line on the ruler.
    let unsubscribeRendered: (() => void) | null = null;
    this.cleanup.push(
      onPrerender((value) => {
        unsubscribeRendered?.();
        unsubscribeRendered = value?.subscribe(() => this.invalidate()) ?? null;
        this.invalidate();
      }),
      () => unsubscribeRendered?.(),
    );

    this.cleanup.push(onThemeChange(() => this.retheme()));
    // A graphics reset blanks the canvas (black: it is opaque) and may blank the waveform images
    // and filmstrip bitmaps kept from before it: make them again and draw everything.
    this.cleanup.push(
      onCanvasRestored(this.canvas, () => {
        this.waveCache.clear();
        this.thumbs.clear();
        this.invalidate();
      }),
    );

    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      this.canvas.addEventListener(type, listener, opts);
      this.cleanup.push(() => this.canvas.removeEventListener(type, listener));
    };
    on("pointerdown", (e) => this.onDown(e));
    on("pointermove", (e) => this.onMove(e));
    on("pointerup", (e) => this.onUp(e));
    on("pointercancel", () => this.cancelDrag());
    on("dblclick", (e) => this.onDoubleClick(e));
    on("lostpointercapture", () => {
      if (this.drag) this.onUp(null);
    });
    on("pointerleave", () => {
      if (this.bladeAt !== null && !this.drag) {
        this.bladeAt = null;
        this.invalidate();
      }
    });
    on("wheel", (e) => this.onWheel(e), { passive: false });
    on("dragover", (e) => this.onDragOver(e));
    on("dragleave", () => {
      this.ghost = null;
      this.effectGhost = null;
      this.transitionGhost = null;
      this.snapLine = null;
      this.invalidate();
    });
    on("drop", (e) => this.onDrop(e));

    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.drag) {
        e.preventDefault();
        e.stopPropagation();
        this.cancelDrag();
      }
    };
    addEventListener("keydown", escape, true);
    this.cleanup.push(() => removeEventListener("keydown", escape, true));

    const loop = () => {
      this.frameId = requestAnimationFrame(loop);
      this.autoScroll();
      if (!this.dirty) return;
      this.dirty = false;
      this.redraw();
    };
    this.frameId = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.frameId);
    this.cancelDrag();
    for (const fn of this.cleanup) fn();
    this.thumbs.close();
    this.canvas.remove();
  }

  invalidate(): void {
    this.dirty = true;
  }

  /** Draws now and returns how long it took. */
  redraw(): number {
    const t0 = performance.now();
    this.draw();
    this.lastDrawMs = performance.now() - t0;
    this.draws++;
    return this.lastDrawMs;
  }

  get thumbnailStats() {
    return { cached: this.thumbs.size, pending: this.thumbs.pending };
  }

  /** Where a clip is drawn, in page pixels (for tests and tooltips); null if it is not found. */
  clipBox(id: string): { x: number; y: number; width: number; height: number } | null {
    const zoom = cssZoom(this.canvas);
    for (const row of this.rows) {
      const clip = row.track.clips.find((c) => c.id === id);
      if (!clip) continue;
      const at = windowPoint(
        this.canvas,
        timeToX(this.viewport, clip.start),
        RULER_HEIGHT + row.y - this.scrollY + CLIP_INSET,
      );
      return {
        x: at.x,
        y: at.y,
        width: (clip.duration / this.viewport.zoom) * zoom,
        height: (row.height - CLIP_INSET * 2) * zoom,
      };
    }
    return null;
  }

  /** The page x of time `t`. */
  pageX(t: number): number {
    return windowPoint(this.canvas, timeToX(this.viewport, t), 0).x;
  }

  // --------------------------------------------------------------- state

  private get project(): Project {
    return this.options.store.project;
  }

  get sequence(): Sequence | undefined {
    const id = this.options.view.get().sequence;
    return this.project.sequences.find((s) => s.id === id) ?? this.project.sequences[0];
  }

  private get viewport(): View {
    const { scroll, zoom } = this.options.view.get();
    return { t: scroll.t, zoom, y: this.scrollY };
  }

  get rows(): Row[] {
    const sequence = this.sequence;
    return sequence ? layoutRows(sequence, this.heights) : [];
  }

  private get heightsKey(): string {
    return `renderly:track-heights:${this.project.id}`;
  }

  /** Sets a track row's height (dragging its header edge); kept for this project. */
  setTrackHeight(track: string, height: number): void {
    this.heights = { ...this.heights, [track]: clampTrackHeight(height) };
    try {
      localStorage.setItem(this.heightsKey, JSON.stringify(this.heights));
    } catch {
      // private mode: heights last for this page only
    }
    this.options.onChange();
    this.invalidate();
  }

  setInsertMode(on: boolean): void {
    this.insertMode = on;
    this.options.onChange();
    this.invalidate();
  }

  /** Overwrite or insert, for a drag with Ctrl held or not. */
  private dropMode(ctrl: boolean): "overwrite" | "insert" {
    return this.insertMode !== ctrl ? "insert" : "overwrite";
  }

  private get trackAreaHeight(): number {
    return this.height - RULER_HEIGHT - SCROLLBAR;
  }

  private setScroll(t: number, y = this.scrollY): void {
    const sequence = this.sequence;
    const end = sequence ? sequenceDuration(sequence) : 0;
    const { zoom, scroll } = this.options.view.get();
    const maxT = Math.max(0, end + (this.width * zoom) / 2 - this.width * zoom);
    const clampedT = Math.min(Math.max(0, t), Math.max(maxT, scroll.t, 0));
    const maxY = Math.max(0, rowsHeight(this.rows) + 40 - this.trackAreaHeight);
    const clampedY = Math.min(Math.max(0, y), maxY);
    const changedY = clampedY !== this.scrollY;
    this.scrollY = clampedY;
    this.options.view.set({ scroll: { t: clampedT, y: clampedY } });
    if (changedY) this.options.onChange();
    this.invalidate();
  }

  setZoom(zoom: number, anchorX = this.width / 2): void {
    const sequence = this.sequence;
    if (!sequence) return;
    const { min, max } = zoomLimits(sequence, sequenceDuration(sequence), this.width);
    const next = zoomAround(this.viewport, Math.min(Math.max(zoom, min), max), anchorX);
    this.options.view.set({ zoom: next.zoom, scroll: { t: next.t, y: this.scrollY } });
    this.invalidate();
  }

  zoomBy(factor: number, anchorX?: number): void {
    const { zoom, playhead } = this.options.view.get();
    const playheadX = timeToX(this.viewport, playhead);
    const anchor = anchorX ?? (playheadX >= 0 && playheadX <= this.width ? playheadX : undefined);
    this.setZoom(zoom * factor, anchor);
  }

  fit(): void {
    const sequence = this.sequence;
    if (!sequence) return;
    const zoom = zoomToFit(sequence, sequenceDuration(sequence), this.width);
    this.options.view.set({ zoom, scroll: { t: 0, y: this.scrollY } });
    this.invalidate();
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.bladeAt = null;
    this.canvas.style.cursor = tool === "blade" ? "crosshair" : "default";
    this.options.onChange();
    this.invalidate();
  }

  setSnapping(on: boolean): void {
    this.snapping = on;
    this.options.onChange();
  }

  scrollRowsBy(dy: number): void {
    this.setScroll(this.viewport.t, this.scrollY + dy);
  }

  private resize(): void {
    // Device pixels per CSS pixel of the canvas: the interface scale's zoom included, so the
    // backing store matches the pixels on screen at any scale.
    this.dpr = (devicePixelRatio || 1) * cssZoom(this.canvas);
    this.width = this.host.clientWidth;
    this.height = this.host.clientHeight;
    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.redraw();
  }

  private retheme(): void {
    this.theme = resolvedTheme();
    this.invalidate();
  }

  private followPlayhead(t: number): void {
    const x = timeToX(this.viewport, t);
    if (x >= 0 && x <= this.width - 24) return;
    this.setScroll(t - this.width * 0.1 * this.viewport.zoom);
  }

  private frame(): number {
    const sequence = this.sequence;
    return sequence ? flicksPerFrame(sequence.fps) : 1;
  }

  private snapFrame(t: number): number {
    const frame = this.frame();
    return Math.round(t / frame) * frame;
  }

  private targets(exclude: readonly string[] = [], base = this.sequence): number[] {
    if (!base || !this.snapping) return [];
    return snapTargets(base, { exclude, extra: [this.options.view.get().playhead] });
  }

  private dispatch(command: Command): boolean {
    const result = this.options.store.dispatch(command);
    if (!result.ok) this.options.onError(result.error.message);
    return result.ok;
  }

  private local(e: { clientX: number; clientY: number }) {
    return localPoint(this.canvas, e);
  }

  /** Content y (track rows, scroll included) for a canvas y. */
  private contentY(y: number): number {
    return y - RULER_HEIGHT + this.scrollY;
  }

  private select(ids: readonly string[]): void {
    this.options.view.set({ selection: ids });
  }

  private get selection(): readonly string[] {
    return this.options.view.get().selection;
  }

  /** Selected clips in this sequence that are on unlocked tracks. */
  private editable(ids: readonly string[]): string[] {
    const wanted = new Set(ids);
    const found: string[] = [];
    for (const track of this.sequence?.tracks ?? []) {
      if (track.locked) continue;
      for (const clip of track.clips) if (wanted.has(clip.id)) found.push(clip.id);
    }
    return found;
  }

  // --------------------------------------------------------------- pointer

  private onDown(e: PointerEvent): void {
    if (e.button !== 0 && e.button !== 1) return;
    this.canvas.focus();
    const { x, y } = this.local(e);
    this.pointer = { x, y, ctrl: e.ctrlKey || e.metaKey };
    const view = this.viewport;
    const readOnly = this.options.readOnly();
    // Working on the timeline ends a source preview: the viewer goes back to the sequence.
    const source = this.options.view.get().source;
    if (source) this.options.view.set({ source: null, playhead: source.resume });
    // So does it end a look at a suggestion, whose clips are not the timeline's (S16.2).
    this.options.view.set({ suggestion: null });

    if (e.button === 1 || y >= this.height - SCROLLBAR) {
      this.capture(e);
      if (y >= this.height - SCROLLBAR) this.jumpScrollbar(x);
      this.drag = { kind: "scrollbar", startX: x, startT: this.viewport.t };
      return;
    }
    if (y < RULER_HEIGHT) {
      const marker = this.markerAt(x);
      if (marker) {
        this.select([marker.id]);
        if (e.detail >= 2) {
          this.options.onEditMarker?.(marker.id);
          return;
        }
        this.capture(e);
        this.drag = {
          kind: "marker",
          id: marker.id,
          from: marker.t,
          startT: xToTime(view, x),
          gesture: null,
          payload: null,
        };
        return;
      }
      this.capture(e);
      this.follow = true;
      this.drag = { kind: "scrub" };
      this.options.view.set({ scrubbing: true });
      this.scrubTo(x);
      return;
    }

    const rows = this.rows;
    const cy = this.contentY(y);
    const badge = this.tool === "blade" ? null : this.transitionAt(x, cy);
    if (badge) {
      // A click selects the clip the transition belongs to (its inspector section shows); an end
      // of the badge drags its length.
      this.select([badge.clip]);
      if (badge.zone === "body" || readOnly || badge.locked) return;
      this.capture(e);
      this.drag = {
        kind: "transition",
        clip: badge.clip,
        edge: badge.zone,
        overlap: badge.overlap,
        startT: xToTime(view, x),
        from: badge.duration,
        gesture: null,
        payload: null,
      };
      return;
    }
    const hit = hitClip(rows, view, x, cy);

    if (this.tool === "blade") {
      if (hit && !readOnly && !hit.row.track.locked) {
        const t = this.bladeTime(x);
        if (t > hit.clip.start && t < clipEnd(hit.clip))
          this.dispatch({ type: "clip.split", payload: { clips: [hit.clip.id], t } });
      }
      return;
    }

    if (!hit) {
      this.capture(e);
      this.drag = {
        kind: "box",
        startX: x,
        startY: cy,
        startT: xToTime(view, x),
        startScrollY: this.scrollY,
        add: e.shiftKey || e.ctrlKey || e.metaKey ? this.selection : [],
        moved: false,
      };
      return;
    }

    // A keyframe diamond: drag to retime it (every field keyed at that time).
    const key = !readOnly && !hit.row.track.locked ? this.keyAt(hit.row, hit.clip, x, cy) : null;
    if (key) {
      const gesture = this.begin("keyframe-move", "keyframe.move");
      if (!gesture) return;
      this.capture(e);
      this.select([hit.clip.id]);
      this.drag = {
        kind: "key",
        clip: hit.clip,
        from: key.t,
        gesture,
        payload: null,
      };
      return;
    }

    const id = hit.clip.id;
    let selection = this.selection;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      selection = selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
      this.select(selection);
      return;
    }
    if (!selection.includes(id)) {
      selection = [id];
      this.select(selection);
    }
    const sequence = this.sequence;
    if (readOnly || hit.row.track.locked || !sequence) return;
    const clips = this.editable(selection);
    if (!clips.includes(id)) return;

    this.capture(e);
    if (hit.zone === "body") {
      this.drag = {
        kind: "pending-move",
        startX: x,
        startY: cy,
        startT: xToTime(view, x),
        rows,
        startRow: hit.row,
        clips,
        primary: hit.clip,
        base: sequence,
        gesture: null,
        payload: null,
        trackOffset: 0,
      };
    } else {
      const gesture = this.begin("clip-trim", "clip.trim");
      if (!gesture) return;
      this.drag = {
        kind: "trim",
        startT: xToTime(view, x),
        edge: hit.zone,
        clips,
        primary: hit.clip,
        base: sequence,
        gesture,
        payload: null,
      };
    }
  }

  private begin(key: string, type: string): Gesture | null {
    try {
      return this.options.store.beginGesture(key, type);
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  private capture(e: PointerEvent): void {
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events in tests have no active pointer
    }
  }

  private onMove(e: PointerEvent): void {
    const { x, y } = this.local(e);
    this.pointer = { x, y, ctrl: e.ctrlKey || e.metaKey };
    if (!this.drag) return this.hover(x, y);
    this.update();
  }

  /** Applies the current drag for the last pointer position (also after auto-scroll). */
  private update(): void {
    const drag = this.drag;
    if (!drag) return;
    const { x, y, ctrl } = this.pointer;
    const view = this.viewport;
    const t = xToTime(view, x);

    switch (drag.kind) {
      case "scrub":
        this.scrubTo(x);
        return;
      case "marker": {
        const sequence = this.sequence;
        if (!sequence) return;
        if (!drag.gesture) {
          if (Math.abs(t - drag.startT) / view.zoom < DRAG_THRESHOLD || this.options.readOnly())
            return;
          drag.gesture = this.begin("marker-move", "marker.move");
          if (!drag.gesture) {
            this.drag = null;
            return;
          }
        }
        const raw = Math.max(0, drag.from + t - drag.startT);
        const targets = this.targets().filter((target) => target !== drag.from);
        const snapped = snapNearest(targets, raw, SNAP_PX * view.zoom);
        this.snapLine = snapped.hit;
        const payload = { sequence: sequence.id, id: drag.id, t: this.snapFrame(snapped.t) };
        if (drag.gesture.preview(payload).ok) drag.payload = payload;
        this.invalidate();
        return;
      }
      case "key": {
        const raw = Math.min(clipEnd(drag.clip), Math.max(drag.clip.start, t));
        const snapped = snapNearest(this.targets(), raw, SNAP_PX * view.zoom);
        this.snapLine = snapped.hit;
        const to = Math.min(
          clipEnd(drag.clip),
          Math.max(drag.clip.start, this.snapFrame(snapped.t)),
        );
        const payload = moveKeysPayload(drag.clip, drag.from, to);
        if (payload && drag.gesture.preview(payload).ok) drag.payload = payload;
        this.invalidate();
        return;
      }
      case "transition": {
        if (!drag.gesture) {
          if (Math.abs(t - drag.startT) / view.zoom < DRAG_THRESHOLD) return;
          drag.gesture = this.begin("transition-length", "transition.set");
          if (!drag.gesture) {
            this.drag = null;
            return;
          }
        }
        // An overlap ends at the cut and grows to the left; one across the cut grows both ways.
        const moved = t - drag.startT;
        const change = drag.overlap ? -moved : (drag.edge === "start" ? -2 : 2) * moved;
        const frame = this.frame();
        const duration = Math.max(frame, Math.round((drag.from + change) / frame) * frame);
        const payload = { clips: [drag.clip], duration };
        if (drag.gesture.preview(payload).ok) drag.payload = payload;
        this.invalidate();
        return;
      }
      case "scrollbar": {
        const total = this.scrollTotal();
        this.follow = false;
        this.setScroll(drag.startT + ((x - drag.startX) / this.width) * total);
        return;
      }
      case "box": {
        const cy = this.contentY(y);
        if (!drag.moved && Math.hypot(t - drag.startT, cy - drag.startY) === 0) return;
        drag.moved = true;
        const x0 = timeToX(view, drag.startT);
        this.box = { x0, y0: drag.startY, x1: x, y1: cy };
        const inside = clipsInBox(this.rows, view, this.box);
        this.select([...new Set([...drag.add, ...inside])]);
        this.invalidate();
        return;
      }
      case "pending-move":
      case "move": {
        const cy = this.contentY(y);
        if (drag.kind === "pending-move") {
          const dx = (t - drag.startT) / view.zoom;
          if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(cy - drag.startY) < DRAG_THRESHOLD) return;
          const gesture = this.begin("clip-move", "clip.move");
          if (!gesture) {
            this.drag = null;
            return;
          }
          Object.assign(drag, { kind: "move", gesture });
          this.canvas.style.cursor = "grabbing";
        }
        if (!drag.gesture) return;
        let delta = t - drag.startT;
        const snap = snapSpan(
          this.targets(drag.clips, drag.base),
          drag.primary.start + delta,
          drag.primary.duration,
          SNAP_PX * view.zoom,
        );
        delta += snap.shift;
        this.snapLine = snap.hit;
        const earliest = Math.min(
          ...drag.base.tracks.flatMap((tr) =>
            tr.clips.filter((c) => drag.clips.includes(c.id)).map((c) => c.start),
          ),
        );
        delta = Math.max(this.snapFrame(delta), -earliest);
        const row = rowAt(drag.rows, Math.max(0, cy)) ?? drag.rows[drag.rows.length - 1];
        if (row && row.track.kind === drag.startRow.track.kind)
          drag.trackOffset = row.index - drag.startRow.index;
        const payload = {
          clips: drag.clips,
          delta,
          tracks: drag.trackOffset,
          mode: this.dropMode(ctrl),
        };
        if (drag.gesture.preview(payload).ok) drag.payload = payload;
        // Clips landing on a magnetic track follow the pointer as they are drawn.
        const items = drag.base.tracks.flatMap((track, index) =>
          track.clips
            .filter((c) => drag.clips.includes(c.id))
            .map((clip) => ({
              clip: { ...clip, start: clip.start + delta },
              row: index + drag.trackOffset,
            })),
        );
        const magnetic = items.filter(({ row }) => this.sequence?.tracks[row]?.magnetic);
        this.floating = magnetic.length
          ? { ids: new Set(magnetic.map(({ clip }) => clip.id)), items: magnetic }
          : null;
        this.invalidate();
        return;
      }
      case "trim": {
        const original = drag.edge === "start" ? drag.primary.start : clipEnd(drag.primary);
        const raw = original + (t - drag.startT);
        const snapped = snapNearest(this.targets(drag.clips, drag.base), raw, SNAP_PX * view.zoom);
        this.snapLine = snapped.hit;
        const delta = this.snapFrame(snapped.t) - original;
        const payload = { clips: drag.clips, edge: drag.edge, delta };
        if (drag.gesture.preview(payload).ok) drag.payload = payload;
        // The viewer shows the frame at the edge being trimmed.
        const trimmed = this.sequence?.tracks
          .flatMap((track) => track.clips)
          .find((clip) => clip.id === drag.primary.id);
        if (trimmed) {
          const edge = drag.edge === "start" ? trimmed.start : clipEnd(trimmed) - this.frame();
          this.options.view.set({ peek: Math.max(0, edge) });
        }
        this.invalidate();
        return;
      }
    }
  }

  private onDoubleClick(e: MouseEvent): void {
    if (this.tool !== "select" || e.shiftKey || e.ctrlKey || e.metaKey) return;
    const { x, y } = this.local(e);
    if (y < RULER_HEIGHT || y >= this.height - SCROLLBAR) return;
    const hit = hitClip(this.rows, this.viewport, x, this.contentY(y));
    if (!hit?.clip.sequence) return;
    this.select([hit.clip.id]);
    this.options.onOpenCompound?.();
  }

  private onUp(e: PointerEvent | null): void {
    const drag = this.drag;
    this.drag = null;
    this.snapLine = null;
    this.box = null;
    this.floating = null;
    if (e && this.canvas.hasPointerCapture(e.pointerId))
      this.canvas.releasePointerCapture(e.pointerId);
    this.canvas.style.cursor = this.tool === "blade" ? "crosshair" : "default";
    if (!drag) return;
    this.endViewerDrag(drag);
    if (drag.kind === "box" && !drag.moved) {
      // A click on empty space: clear the selection and move the playhead there.
      this.select(drag.add);
      this.follow = true;
      this.options.view.set({ playhead: this.snapFrame(Math.max(0, drag.startT)) });
    }
    if (drag.kind === "marker" && !drag.gesture) {
      // A click on a marker: the playhead goes to it.
      this.follow = true;
      this.options.view.set({ playhead: drag.from });
    }
    if (
      (drag.kind === "move" ||
        drag.kind === "trim" ||
        drag.kind === "key" ||
        drag.kind === "marker" ||
        drag.kind === "transition") &&
      drag.gesture
    ) {
      if (drag.payload === null) drag.gesture.cancel();
      else {
        const result = drag.gesture.commit(drag.payload);
        if (!result.ok) this.options.onError(result.error.message);
      }
    }
    this.invalidate();
  }

  /** The viewer goes back to the playhead once a scrub or trim ends. */
  private endViewerDrag(drag: Drag): void {
    if (drag.kind === "scrub") this.options.view.set({ scrubbing: false });
    if (drag.kind === "trim") this.options.view.set({ peek: null });
  }

  /** Puts everything back as it was before the drag. */
  cancelDrag(): void {
    const drag = this.drag;
    this.drag = null;
    this.snapLine = null;
    this.box = null;
    this.floating = null;
    if (!drag) return;
    this.endViewerDrag(drag);
    if (
      (drag.kind === "move" ||
        drag.kind === "trim" ||
        drag.kind === "key" ||
        drag.kind === "marker" ||
        drag.kind === "transition") &&
      drag.gesture
    )
      drag.gesture.cancel();
    if (drag.kind === "box") this.select(drag.add);
    this.canvas.style.cursor = this.tool === "blade" ? "crosshair" : "default";
    this.invalidate();
  }

  private hover(x: number, y: number): void {
    if (y < RULER_HEIGHT || y >= this.height - SCROLLBAR) {
      const words = y < RULER_HEIGHT ? this.renderedAt(x) : "";
      if (this.canvas.title !== words) this.canvas.title = words;
      this.canvas.style.cursor =
        y < RULER_HEIGHT ? (this.markerAt(x) ? "pointer" : "text") : "default";
      if (this.bladeAt !== null) {
        this.bladeAt = null;
        this.invalidate();
      }
      return;
    }
    if (this.tool === "blade") {
      const hit = hitClip(this.rows, this.viewport, x, this.contentY(y));
      const at = hit ? this.bladeTime(x) : null;
      if (at !== this.bladeAt) {
        this.bladeAt = at;
        this.invalidate();
      }
      this.canvas.style.cursor = "crosshair";
      return;
    }
    const badge = this.transitionAt(x, this.contentY(y));
    if (badge) {
      this.canvas.style.cursor =
        badge.zone === "body" || badge.locked || this.options.readOnly() ? "pointer" : "ew-resize";
      return;
    }
    const hit = hitClip(this.rows, this.viewport, x, this.contentY(y));
    // A clip whose sound cannot play says why in its tooltip.
    const why = hit?.clip.media ? this.options.status.soundProblem(hit.clip.media) : undefined;
    if ((this.canvas.title || undefined) !== why) this.canvas.title = why ?? "";
    const editable = hit && !hit.row.track.locked && !this.options.readOnly();
    if (editable && this.keyAt(hit.row, hit.clip, x, this.contentY(y))) {
      this.canvas.style.cursor = "ew-resize";
      return;
    }
    this.canvas.style.cursor = !hit
      ? "default"
      : !editable
        ? "default"
        : hit.zone === "body"
          ? "grab"
          : "ew-resize";
  }

  private bladeTime(x: number): number {
    const view = this.viewport;
    const t = xToTime(view, x);
    return this.snapFrame(snapNearest(this.targets(), t, SNAP_PX * view.zoom).t);
  }

  private scrubTo(x: number): void {
    const view = this.viewport;
    const raw = Math.max(0, xToTime(view, x));
    const sequence = this.sequence;
    const targets = sequence && this.snapping ? snapTargets(sequence) : [];
    const snapped = snapNearest(targets, raw, SNAP_PX * view.zoom);
    this.snapLine = snapped.hit;
    this.options.view.set({ playhead: this.snapFrame(snapped.t) });
  }

  private scrollTotal(): number {
    const sequence = this.sequence;
    const end = sequence ? sequenceDuration(sequence) : 0;
    return Math.max(end * 1.1, this.width * this.viewport.zoom * 1.5);
  }

  private jumpScrollbar(x: number): void {
    const total = this.scrollTotal();
    const visible = this.width * this.viewport.zoom;
    this.follow = false;
    this.setScroll((x / this.width) * total - visible / 2);
  }

  private autoScroll(): void {
    const drag = this.drag;
    if (!drag || !["box", "move", "trim"].includes(drag.kind)) return;
    const { x, y } = this.pointer;
    const dx = edgeScroll(x, 0, this.width);
    const dy = drag.kind === "trim" ? 0 : edgeScroll(y, RULER_HEIGHT, this.height - SCROLLBAR);
    if (dx === 0 && dy === 0) return;
    const view = this.viewport;
    this.follow = false;
    this.setScroll(view.t + dx * view.zoom, this.scrollY + dy);
    this.update();
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const intent = wheelIntent(
      e as WheelEvent & { wheelDeltaY?: number; wheelDeltaX?: number },
      wheelStore().get(),
    );
    if (intent.kind === "zoom") {
      this.zoomBy(intent.factor, this.local(e).x);
      return;
    }
    this.follow = false;
    const view = this.viewport;
    this.setScroll(view.t + intent.dx * view.zoom, this.scrollY + intent.dy);
    if (this.drag) this.update();
  }

  // --------------------------------------------------------------- keyboard

  /** True when any clip is selected. */
  get hasSelection(): boolean {
    return this.selection.length > 0;
  }

  /** True when a selected clip can be edited (its track is not locked). */
  get canEditSelection(): boolean {
    return this.editable(this.selection).length > 0;
  }

  deselect(): void {
    this.select([]);
  }

  /** Moves the selected clips by `frames` (negative is earlier). */
  nudge(frames: number): void {
    const clips = this.editable(this.selection);
    if (clips.length === 0) return;
    this.dispatch({ type: "clip.move", payload: { clips, delta: frames * this.frame() } });
  }

  /** Moves the selected clips to the track above (1) or below (-1) on screen. */
  moveToTrack(direction: 1 | -1): void {
    const clips = this.editable(this.selection);
    const rows = this.rows;
    const first = rows.find((row) => row.track.clips.some((c) => clips.includes(c.id)));
    if (!first || clips.length === 0) return;
    const at = rows.indexOf(first);
    const target = rows
      .slice(direction > 0 ? 0 : at + 1, direction > 0 ? at : undefined)
      .filter((row) => row.track.kind === first.track.kind);
    const row = direction > 0 ? target[target.length - 1] : target[0];
    if (!row) return;
    this.dispatch({
      type: "clip.move",
      payload: { clips, delta: 0, tracks: row.index - first.index },
    });
  }

  /** Trims the selected clips' start or end edge to the playhead. */
  trimToPlayhead(edge: "start" | "end"): void {
    const sequence = this.sequence;
    const t = this.snapFrame(this.options.view.get().playhead);
    const ids = new Set(this.editable(this.selection));
    const clips = sequence?.tracks.flatMap((track) => track.clips).filter((c) => ids.has(c.id));
    if (!clips?.length) return;
    // One command per clip: each edge moves by its own distance to the playhead.
    this.options.store.transaction(
      `Trim ${clips.length === 1 ? "1 clip" : `${clips.length} clips`}`,
      () => {
        for (const clip of clips) {
          const delta = t - (edge === "start" ? clip.start : clipEnd(clip));
          if (delta === 0) continue;
          const result = this.options.store.dispatch({
            type: "clip.trim",
            payload: { clips: [clip.id], edge, delta },
          });
          if (!result.ok) {
            this.options.onError(result.error.message);
            return false;
          }
        }
        return true;
      },
    );
  }

  /** Selects the clips under the playhead on unlocked, visible tracks. */
  selectAtPlayhead(): void {
    const t = this.options.view.get().playhead;
    const ids =
      this.sequence?.tracks
        .flatMap((track) => track.clips)
        .filter((c) => c.start <= t && t < clipEnd(c))
        .map((c) => c.id) ?? [];
    this.select(ids);
  }

  /**
   * Selects every clip starting at or after the playhead (forward) or ending at or before it
   * (backward) on unlocked tracks; with `selectedTracks`, only on the tracks that hold a selected
   * clip (all unlocked tracks when nothing is selected).
   */
  selectFromPlayhead(direction: "forward" | "backward", selectedTracks = false): void {
    const sequence = this.sequence;
    if (!sequence) return;
    const chosen = new Set(this.selection);
    const tracks = selectedTracks
      ? new Set(
          sequence.tracks
            .filter((track) => track.clips.some((c) => chosen.has(c.id)))
            .map((track) => track.id),
        )
      : undefined;
    const on = tracks && tracks.size > 0 ? tracks : undefined;
    this.select(clipsFromTime(sequence.tracks, this.options.view.get().playhead, direction, on));
  }

  /** Puts a media item on the timeline at the playhead, on the first track that takes it. */
  appendMedia(mediaId: string): boolean {
    const media = this.project.media.find((m) => m.id === mediaId);
    if (!media) return false;
    const kind = hasPicture(media) ? "video" : "audio";
    const track = this.rows.find((row) => row.track.kind === kind && !row.track.locked);
    return this.addMedia(
      media,
      this.snapFrame(this.options.view.get().playhead),
      track?.track.id ?? null,
    );
  }

  addTrack(kind: Track["kind"]): void {
    const sequence = this.sequence;
    if (!sequence) return;
    this.dispatch({
      type: "track.add",
      payload: {
        sequence: sequence.id,
        id: createId(),
        kind,
        magnetic: isMainTrack(sequence, kind),
      },
    });
  }

  /** Removes a track and every clip on it (one undo step); a locked track is refused. */
  removeTrack(trackId: string): void {
    const result = this.options.store.dispatch({
      type: "track.remove",
      payload: { tracks: [trackId] },
    });
    if (!result.ok) this.options.onError(result.error.message);
    else {
      const left = new Set(this.sequence?.tracks.flatMap((t) => t.clips.map((c) => c.id)) ?? []);
      this.select(this.selection.filter((id) => left.has(id)));
    }
  }

  /** Tracks holding a selected clip, in track order (what "Move track up/down" moves unasked). */
  get selectedTracks(): string[] {
    const chosen = new Set(this.selection);
    return (this.sequence?.tracks ?? [])
      .filter((t) => t.clips.some((c) => chosen.has(c.id)))
      .map((t) => t.id);
  }

  /** Whether tracks can move one place up or down on screen. */
  canStepTracks(ids: readonly string[], direction: "up" | "down"): boolean {
    const sequence = this.sequence;
    return sequence !== undefined && stepTracks(sequence, ids, direction) !== null;
  }

  /** Moves tracks one place up or down on screen, as a block (one undo step). */
  stepTracks(ids: readonly string[], direction: "up" | "down"): void {
    const sequence = this.sequence;
    const to = sequence ? stepTracks(sequence, ids, direction) : null;
    if (sequence && to !== null && ids.length > 0)
      this.dispatch({
        type: "track.move",
        payload: { sequence: sequence.id, tracks: [...ids], to },
      });
  }

  /** Moves a track to place `to` in its group (a header drop; one undo step). */
  moveTrack(trackId: string, to: number): void {
    const sequence = this.sequence;
    if (sequence)
      this.dispatch({
        type: "track.move",
        payload: { sequence: sequence.id, tracks: [trackId], to },
      });
  }

  /** Moves the playhead and lets the view follow it. */
  movePlayhead(t: number): void {
    this.follow = true;
    this.options.view.set({ playhead: Math.max(0, this.snapFrame(t)) });
  }

  deleteSelected(ripple: boolean): void {
    const sequence = this.sequence;
    const markers = (sequence?.markers ?? []).filter((m) => this.selection.includes(m.id));
    const clips = this.editable(this.selection);
    if (clips.length === 0 && markers.length === 0) return;
    const ok = this.options.store.transaction(
      clips.length === 0
        ? `Remove ${markers.length === 1 ? "marker" : `${markers.length} markers`}`
        : "Delete",
      () => {
        for (const marker of markers) {
          const result = this.options.store.dispatch({
            type: "marker.remove",
            payload: { sequence: sequence?.id ?? "", id: marker.id },
          });
          if (!result.ok) return (this.options.onError(result.error.message), false);
        }
        if (clips.length === 0) return true;
        const result = this.options.store.dispatch({
          type: ripple ? "clip.rippleDelete" : "clip.delete",
          payload: { clips },
        });
        if (!result.ok) this.options.onError(result.error.message);
        return result.ok;
      },
    );
    if (ok) this.select([]);
  }

  /** True when a selected clip or marker can be deleted. */
  get canDeleteSelection(): boolean {
    const markers = this.sequence?.markers ?? [];
    return this.canEditSelection || markers.some((m) => this.selection.includes(m.id));
  }

  /** The marker whose flag is under ruler x, nearest first. */
  private markerAt(x: number): { id: string; t: number } | null {
    let best: { id: string; t: number } | null = null;
    let distance = MARKER_GRAB;
    for (const marker of this.sequence?.markers ?? []) {
      const d = Math.abs(timeToX(this.viewport, marker.t) - x);
      if (d <= distance) {
        best = { id: marker.id, t: marker.t };
        distance = d;
      }
    }
    return best;
  }

  /** Splits the selected clips at the playhead; with nothing selected, every clip under it. */
  splitAtPlayhead(): void {
    const sequence = this.sequence;
    if (!sequence) return;
    const t = this.snapFrame(this.options.view.get().playhead);
    const under = (ids: Set<string> | null) =>
      sequence.tracks
        .filter((track) => !track.locked)
        .flatMap((track) => track.clips)
        .filter((c) => (ids === null || ids.has(c.id)) && c.start < t && t < clipEnd(c))
        .map((c) => c.id);
    const selected = under(new Set(this.selection));
    const clips = selected.length > 0 ? selected : under(null);
    if (clips.length > 0) this.dispatch({ type: "clip.split", payload: { clips, t } });
  }

  selectAll(): void {
    this.select(this.sequence?.tracks.flatMap((t) => t.clips.map((c) => c.id)) ?? []);
  }

  // --------------------------------------------------------------- drop from the bin

  private dropTarget(e: DragEvent): Ghost | null {
    const id = draggedMedia(e);
    const media = id ? this.project.media.find((m) => m.id === id) : undefined;
    const sequence = this.sequence;
    if (!media || !sequence || this.options.readOnly()) return null;
    const kind: Track["kind"] = hasPicture(media) ? "video" : "audio";
    const { x, y } = this.local(e);
    const rows = this.rows;
    const cy = this.contentY(y);
    const under = rowAt(rows, cy);
    const fits = (row: Row | undefined) =>
      row !== undefined && row.track.kind === kind && !row.track.locked;
    // Below the last track: a new track for it.
    const below = rows.length > 0 && cy >= rowsHeight(rows);
    const row = below ? null : ((fits(under) ? under : rows.find(fits)) ?? null);
    const frame = this.frame();
    const duration = Math.floor(media.duration / frame) * frame;
    if (duration < frame) return null;
    const view = this.viewport;
    const raw = Math.max(0, xToTime(view, x));
    const snap = snapSpan(this.targets(), raw, duration, SNAP_PX * view.zoom);
    this.snapLine = snap.hit;
    const start = Math.max(0, this.snapFrame(raw + snap.shift));
    return {
      media,
      row,
      start,
      duration,
      insert: this.dropMode(e.ctrlKey || e.metaKey) === "insert",
    };
  }

  /**
   * Where a dragged library effect would land: a picture clip or an adjustment layer under the
   * pointer, or the empty stretch of an effect track under it.
   */
  private effectTarget(e: DragEvent): TimelineView["effectGhost"] {
    if (!draggedEffect(e) || this.options.readOnly() || !this.options.onEffectDrop) return null;
    const { x, y } = this.local(e);
    const cy = this.contentY(y);
    const row = rowAt(this.rows, cy);
    if (!row || row.track.locked) return null;
    const view = this.viewport;
    const hit = hitClip(this.rows, view, x, cy);
    const clip = hit?.clip;
    if (clip) {
      const takes =
        (row.track.kind === "video" &&
          (clip.media !== undefined ||
            clip.sticker !== undefined ||
            isGenerator(clip) ||
            isShape(clip))) ||
        (row.track.kind === "effect" && clip.media === undefined && clip.sequence === undefined);
      if (!takes) return null;
      return {
        target: { clip: clip.id },
        row,
        x0: timeToX(view, clip.start),
        x1: timeToX(view, clipEnd(clip)),
      };
    }
    if (row.track.kind !== "effect") return null;
    const time = Math.max(0, this.snapFrame(xToTime(view, x)));
    const next = row.track.clips.find((c) => c.start > time);
    const end = Math.min(time + 5 * FLICKS_PER_SECOND, next?.start ?? Infinity);
    return {
      target: { track: row.track.id, time },
      row,
      x0: timeToX(view, time),
      x1: timeToX(view, end),
    };
  }

  /**
   * Where a dragged library transition would land: the cut nearest the pointer, with the stretch
   * it would take there, or why it cannot go where the pointer is. Null when the drag is not a
   * transition (or transitions cannot be dropped here at all).
   */
  private transitionTarget(e: DragEvent): TransitionGhost | null {
    const key = draggedEffect(e);
    const item = key ? this.options.transitionDefaults?.(key) : null;
    const sequence = this.sequence;
    if (!item || !sequence || this.options.readOnly() || !this.options.onTransitionDrop)
      return null;
    const { x, y } = this.local(e);
    const view = this.viewport;
    const cut = cutAt(this.rows, view, x, this.contentY(y));
    const refuse = (message: string): TransitionGhost => ({ kind: "refused", message, x, y });
    if (!cut) return refuse("Drop on a cut between two clips");
    if (cut.row.track.locked) return refuse("The track is locked");
    const room = transitionRoom(sequence, cut.row.track, cut.from.id, item.overlap);
    const frame = this.frame();
    if (room < frame) return refuse("No room for a transition at this cut");
    const length = Math.min(room, Math.max(frame, Math.round(item.duration / frame) * frame));
    const start = item.overlap ? cut.at - length : cut.at - length / 2;
    return {
      kind: "cut",
      cut,
      replace: transitionOf(cut.from) !== undefined,
      x0: timeToX(view, start),
      x1: timeToX(view, start + length),
    };
  }

  private onDragOver(e: DragEvent): void {
    const transition = this.transitionTarget(e);
    if (transition) {
      // Always taken (a "none" drop effect would swallow the drop), so a drop off a cut can say
      // why it was refused; the badge at the pointer says it before the drop.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      this.transitionGhost = transition;
      this.invalidate();
      return;
    }
    if (draggedEffect(e)) {
      const target = this.effectTarget(e);
      this.effectGhost = target;
      this.invalidate();
      if (!target) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      return;
    }
    const ghost = this.dropTarget(e);
    if (!ghost) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    this.pointer.ctrl = e.ctrlKey || e.metaKey;
    this.ghost = ghost;
    this.invalidate();
  }

  private onDrop(e: DragEvent): void {
    const key = draggedEffect(e);
    const transition = this.transitionTarget(e);
    if (key && transition) {
      e.preventDefault();
      this.transitionGhost = null;
      this.invalidate();
      if (transition.kind === "cut") this.options.onTransitionDrop?.(key, transition.cut.from.id);
      else this.options.onError(`${transition.message}.`);
      return;
    }
    if (key) {
      const target = this.effectTarget(e);
      this.effectGhost = null;
      this.invalidate();
      if (!target) return;
      e.preventDefault();
      this.options.onEffectDrop?.(key, target.target);
      return;
    }
    const ghost = this.dropTarget(e);
    this.ghost = null;
    this.snapLine = null;
    this.invalidate();
    const sequence = this.sequence;
    if (!ghost || !sequence) return;
    e.preventDefault();
    this.addMedia(ghost.media, ghost.start, ghost.row?.track.id ?? null, ghost.insert);
  }

  /** Puts a media item on a track (a new one when `trackId` is null) and selects the new clip. */
  addMedia(media: MediaItem, start: number, trackId: string | null, insert = false): boolean {
    const sequence = this.sequence;
    if (!sequence) return false;
    const frame = this.frame();
    const duration = Math.floor(media.duration / frame) * frame;
    const clipId = createId();
    const wasEmpty = sequenceDuration(sequence) === 0;
    let error: string | null = null;
    const ok = this.options.store.transaction(`Add ${media.name}`, () => {
      let track = trackId;
      if (track === null) {
        track = createId();
        const kind = hasPicture(media) ? "video" : "audio";
        const added = this.options.store.dispatch({
          type: "track.add",
          payload: {
            sequence: sequence.id,
            id: track,
            kind,
            magnetic: isMainTrack(sequence, kind),
          },
        });
        if (!added.ok) return ((error = added.error.message), false);
      }
      const result = this.options.store.dispatch({
        type: "clip.add",
        payload: {
          track,
          mode: insert ? "insert" : "overwrite",
          clips: [{ id: clipId, media: media.id, start, duration }],
        },
      });
      if (!result.ok) error = result.error.message;
      return result.ok;
    });
    if (error) this.options.onError(error);
    if (ok) {
      this.select([clipId]);
      if (wasEmpty) this.fit();
    }
    return ok;
  }

  // --------------------------------------------------------------- drawing

  private draw(): void {
    const { ctx, width, height, dpr } = this;
    const c = colors[this.theme];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = c.viewer;
    ctx.fillRect(0, 0, width, height);
    this.effectMarks.clear();
    const sequence = this.sequence;
    if (!sequence) return;

    const view = this.viewport;
    const rows = this.rows;
    const from = view.t;
    const to = xToTime(view, width);
    const selected = new Set(this.selection);
    const wants: ThumbRequest[] = [];
    const top = RULER_HEIGHT;
    const areaBottom = height - SCROLLBAR;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, width, areaBottom - top);
    ctx.clip();

    this.mediaById = new Map(this.project.media.map((m) => [m.id, m]));
    const gap = spacing.space2 / 2;
    for (const row of rows) {
      const y = top + row.y - this.scrollY;
      if (y > areaBottom || y + row.height < top) continue;
      ctx.fillStyle = c.border;
      ctx.fillRect(0, y + row.height, width, 1);
      const clips = row.track.clips;
      // Clips too narrow for a name or pictures are plain rectangles, filled in one go per row
      // (zoomed out, hundreds of them would otherwise each cost a clip region and a path).
      const narrow: Path2D[] = [new Path2D(), new Path2D()]; // [enabled, dimmed]
      let anyNarrow = false;
      const insetY = y + CLIP_INSET;
      const h = row.height - CLIP_INSET * 2;
      for (let k = firstVisible(clips, from); k < clips.length; k++) {
        const clip = clips[k];
        if (!clip || clip.start > to) break;
        const x0 = timeToX(view, clip.start) + gap;
        const w = Math.max(1, timeToX(view, clipEnd(clip)) - gap - x0);
        if (this.floating?.ids.has(clip.id) && row.track.magnetic) {
          // Where the dragged clip will land: an outline; the clip itself floats (below).
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = c.selection;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(Math.round(x0) + 0.5, insetY + 0.5, Math.round(w) - 1, h - 1);
          ctx.restore();
          continue;
        }
        if (w < NARROW_PX && !selected.has(clip.id)) {
          const dim = !clip.enabled || row.track.hidden;
          narrow[dim ? 1 : 0]?.rect(x0, insetY, w, h);
          anyNarrow = true;
        } else this.drawClip(row, clip, y, view, selected.has(clip.id), wants);
      }
      if (anyNarrow) {
        ctx.fillStyle = clipColor(c, row.track.kind);
        ctx.fill(narrow[0] as Path2D);
        ctx.globalAlpha = 0.5;
        ctx.fill(narrow[1] as Path2D);
        ctx.globalAlpha = 1;
      }
      this.drawTransitions(sequence, row, y, view, selected);
    }

    if (this.floating) {
      ctx.globalAlpha = 0.85;
      for (const { clip, row: index } of this.floating.items) {
        const row = rows.find((r) => r.index === index);
        if (!row) continue;
        this.drawClip(row, clip, top + row.y - this.scrollY, view, true, wants);
      }
      ctx.globalAlpha = 1;
    }
    if (this.ghost) this.drawGhost(this.ghost, rows, view);
    if (this.effectGhost) this.drawEffectGhost(this.effectGhost);
    if (this.transitionGhost) this.drawTransitionGhost(this.transitionGhost);
    if (this.drag?.kind === "move" && !this.floating) {
      const insert = this.dropMode(this.pointer.ctrl) === "insert";
      this.drawBadge(insert ? "Insert" : "Overwrite", this.pointer.x + 12, this.pointer.y + 14);
    }
    if (this.box) {
      const x0 = Math.min(this.box.x0, this.box.x1);
      const y0 = top + Math.min(this.box.y0, this.box.y1) - this.scrollY;
      const w = Math.abs(this.box.x1 - this.box.x0);
      const h = Math.abs(this.box.y1 - this.box.y0);
      ctx.globalAlpha = 0.15;
      ctx.fillStyle = c.selection;
      ctx.fillRect(x0, y0, w, h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = c.selection;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(w), Math.round(h));
    }
    ctx.restore();
    this.thumbs.want(wants);

    this.drawRuler(sequence, view);

    // Snap guide and blade line.
    for (const [t, dashed] of [
      [this.snapLine, true],
      [this.bladeAt, false],
    ] as const) {
      if (t === null) continue;
      const x = Math.round(timeToX(view, t)) + 0.5;
      ctx.strokeStyle = c.selection;
      ctx.lineWidth = 1;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, areaBottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Playhead: a 1px line with a handle in the ruler. During a source preview the playhead is in
    // the library item: the sequence's own playhead waits where it was.
    const { source, playhead } = this.options.view.get();
    const px = Math.round(timeToX(view, source ? source.resume : playhead));
    if (px >= -6 && px <= width + 6) {
      ctx.fillStyle = c.playhead;
      ctx.fillRect(px, 6, 1, areaBottom - 6);
      ctx.beginPath();
      ctx.moveTo(px - 5, 4);
      ctx.lineTo(px + 6, 4);
      ctx.lineTo(px + 6, 12);
      ctx.lineTo(px + 0.5, 17);
      ctx.lineTo(px - 5, 12);
      ctx.closePath();
      ctx.fill();
    }

    this.drawScrollbar(view);
  }

  /**
   * Where a transition's badge sits on its row: its window on the timeline (at least BADGE_MIN
   * wide, centred on the window), across the middle of the clips.
   */
  private badgeBox(window: { start: number; end: number }, row: Row, view: View) {
    const x0 = timeToX(view, window.start);
    const x1 = timeToX(view, window.end);
    const grow = Math.max(0, BADGE_MIN - (x1 - x0)) / 2;
    const top = row.y + Math.round((row.height - BADGE_HEIGHT) / 2);
    return { x0: x0 - grow, x1: x1 + grow, top, bottom: top + BADGE_HEIGHT };
  }

  /** The transition badge under (x, content y), with the part of it: an end, or the body. */
  private transitionAt(x: number, cy: number) {
    const sequence = this.sequence;
    if (!sequence) return null;
    const row = rowAt(this.rows, cy);
    if (!row || row.track.kind !== "video") return null;
    for (const window of trackTransitions(sequence, row.track)) {
      const box = this.badgeBox(window, row, this.viewport);
      if (x < box.x0 || x > box.x1 || cy < box.top || cy > box.bottom) continue;
      const zone: "start" | "end" | "body" =
        x - box.x0 <= BADGE_GRAB ? "start" : box.x1 - x <= BADGE_GRAB ? "end" : "body";
      // An overlap ends at the cut: only its start edge changes its length.
      const overlap = window.transition.overlap;
      return {
        clip: window.from,
        zone: overlap && zone === "end" ? ("body" as const) : zone,
        overlap,
        duration: window.end - window.start,
        locked: row.track.locked,
      };
    }
    return null;
  }

  /** The transitions on a video row, as badges on their cuts (marks on clips: the selection colour). */
  private drawTransitions(
    sequence: Sequence,
    row: Row,
    rowY: number,
    view: View,
    selected: ReadonlySet<string>,
  ): void {
    if (row.track.kind !== "video") return;
    const { ctx } = this;
    const c = colors[this.theme];
    for (const window of trackTransitions(sequence, row.track)) {
      const box = this.badgeBox(window, row, view);
      if (box.x1 < 0 || box.x0 > this.width) continue;
      const y = rowY + (box.top - row.y);
      const w = box.x1 - box.x0;
      ctx.beginPath();
      ctx.roundRect(box.x0, y, w, BADGE_HEIGHT, radius.radiusSm);
      ctx.globalAlpha = selected.has(window.from) ? 1 : 0.85;
      ctx.fillStyle = c.selection;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = c.selectionEdge;
      ctx.lineWidth = 1;
      ctx.stroke();
      // The cut inside it, and the icon when there is room.
      const cut = timeToX(view, window.at);
      ctx.fillStyle = c.selectionEdge;
      ctx.fillRect(Math.round(cut) - 0.5, y + 2, 1, BADGE_HEIGHT - 4);
      if (w >= BADGE_HEIGHT + 4)
        drawIcon(ctx, "crossfade", box.x0 + 3, y + 2, BADGE_HEIGHT - 4, c.selectionEdge);
    }
  }

  private font(style: keyof typeof textStyles): string {
    const t = textStyles[style];
    return `${t.fontWeight} ${t.fontSize}px ${fonts[t.family]}`;
  }

  private drawRuler(sequence: Sequence, view: View): void {
    const { ctx, width } = this;
    const c = colors[this.theme];
    ctx.fillStyle = c.surface;
    ctx.fillRect(0, 0, width, RULER_HEIGHT);
    ctx.fillStyle = c.border;
    ctx.fillRect(0, RULER_HEIGHT - 1, width, 1);

    const { major, minor } = rulerSteps(sequence, view.zoom);
    const withFrames = major < 705_600_000;
    const first = Math.max(0, Math.floor(view.t / minor));
    const last = Math.ceil(xToTime(view, width) / minor);
    ctx.fillStyle = c.borderStrong;
    for (let i = first; i <= last; i++) {
      const t = i * minor;
      const x = Math.round(timeToX(view, t));
      const isMajor = t % major === 0;
      const h = isMajor ? 10 : 5;
      ctx.fillRect(x, RULER_HEIGHT - 1 - h, 1, h);
    }
    // Labels: timecode style at 11px in text-tertiary.
    const tc = textStyles.timecode;
    ctx.font = `${tc.fontWeight} 11px ${fonts[tc.family]}`;
    ctx.fillStyle = c.textTertiary;
    ctx.textBaseline = "top";
    for (let i = Math.max(0, Math.floor(view.t / major)); i * major <= xToTime(view, width); i++) {
      const t = i * major;
      ctx.fillText(rulerLabel(t, sequence, withFrames), Math.round(timeToX(view, t)) + 4, 3);
    }
    this.drawRendered(view);
    this.drawRange(sequence, view);
    this.drawMarkers(sequence, view);
  }

  /**
   * Parts rendered for playback (S9.3), along the top of the ruler: a solid line where rendered,
   * dashes where being rendered, dots where still to render.
   */
  private drawRendered(view: View): void {
    const { ctx, width } = this;
    const c = colors[this.theme];
    for (const { start, end, state } of prerender?.marks() ?? []) {
      const x0 = Math.max(0, Math.round(timeToX(view, start)));
      const x1 = Math.min(width, Math.round(timeToX(view, end)) - 1);
      if (x1 <= x0) continue;
      ctx.fillStyle = state === "needed" ? c.textTertiary : c.rendered;
      const dashes = RENDERED_DASHES[state];
      if (!dashes) {
        ctx.fillRect(x0, 0, x1 - x0, RENDERED_HEIGHT);
        continue;
      }
      const [on, off] = dashes;
      for (let x = x0; x < x1; x += on + off)
        ctx.fillRect(x, 0, Math.min(on, x1 - x), RENDERED_HEIGHT);
    }
  }

  /** What the line on the ruler says about the part at ruler x, in words. */
  private renderedAt(x: number): string {
    const t = xToTime(this.viewport, x);
    const mark: RangeMark | undefined = prerender
      ?.marks()
      .find(({ start, end }) => start <= t && t < end);
    if (!mark) return "";
    if (mark.state === "needed" && !prerender?.willRender) return say("prerender.neededOff");
    return say(`prerender.${mark.state}`);
  }

  /** The in and out marks: a band along the bottom of the ruler with a bracket at each mark. */
  private drawRange(sequence: Sequence, view: View): void {
    const range = sequence.range;
    if (!range) return;
    const { ctx, width } = this;
    const c = colors[this.theme];
    const end = Math.max(sequenceDuration(sequence), range.in ?? 0);
    const x0 = range.in === undefined ? 0 : Math.round(timeToX(view, range.in));
    const x1 = Math.round(timeToX(view, range.out ?? end));
    const left = Math.max(-2, x0);
    const right = Math.min(width + 2, x1);
    const band = 4;
    const y = RULER_HEIGHT - 1 - band;
    if (right > left) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = c.selection;
      ctx.fillRect(left, y, right - left, band);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = c.selection;
    // [ at in, ] at out: a 2px upright with a foot pointing into the range.
    if (range.in !== undefined && x0 >= -4 && x0 <= width + 4) {
      ctx.fillRect(x0, RULER_HEIGHT - 14, 2, 13);
      ctx.fillRect(x0, RULER_HEIGHT - 3, 6, 2);
      ctx.fillRect(x0, RULER_HEIGHT - 14, 6, 2);
    }
    if (range.out !== undefined && x1 >= -4 && x1 <= width + 4) {
      ctx.fillRect(x1 - 2, RULER_HEIGHT - 14, 2, 13);
      ctx.fillRect(x1 - 6, RULER_HEIGHT - 3, 6, 2);
      ctx.fillRect(x1 - 6, RULER_HEIGHT - 14, 6, 2);
    }
  }

  /** Marker flags along the top of the ruler, in their colours, with names where there is room. */
  private drawMarkers(sequence: Sequence, view: View): void {
    const { ctx, width } = this;
    const c = colors[this.theme];
    const selected = new Set(this.selection);
    const markers = sequence.markers;
    markers.forEach((marker, i) => {
      const x = Math.round(timeToX(view, marker.t)) + 0.5;
      if (x < -MARKER_HALF || x > width + 200) return;
      ctx.beginPath();
      ctx.moveTo(x - MARKER_HALF, 1);
      ctx.lineTo(x + MARKER_HALF, 1);
      ctx.lineTo(x + MARKER_HALF, MARKER_HEIGHT - 4);
      ctx.lineTo(x, MARKER_HEIGHT);
      ctx.lineTo(x - MARKER_HALF, MARKER_HEIGHT - 4);
      ctx.closePath();
      ctx.fillStyle = labelColor(c, marker.color);
      ctx.fill();
      if (selected.has(marker.id)) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = c.selection;
        ctx.stroke();
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.fillStyle = labelColor(c, marker.color);
      ctx.fillRect(x - 0.5, MARKER_HEIGHT, 1, RULER_HEIGHT - MARKER_HEIGHT - 1);
      // The name, up to the next marker.
      const next = markers[i + 1];
      const room = (next ? timeToX(view, next.t) : width) - x - MARKER_HALF - 6;
      if (marker.name && room > 16) {
        const font = this.font("caption");
        const text = this.ellipsize(marker.name, room, font);
        // Over the ruler's own labels: on the ruler colour.
        ctx.fillStyle = c.surface;
        ctx.fillRect(x + MARKER_HALF + 1, 0, this.measure(text, font) + 4, 14);
        ctx.font = font;
        ctx.fillStyle = c.textSecondary;
        ctx.textBaseline = "top";
        ctx.fillText(text, x + MARKER_HALF + 3, 1);
      }
    });
  }

  private drawScrollbar(view: View): void {
    const { ctx, width, height } = this;
    const c = colors[this.theme];
    const y = height - SCROLLBAR;
    ctx.fillStyle = c.surface;
    ctx.fillRect(0, y, width, SCROLLBAR);
    const total = this.scrollTotal();
    const x0 = (view.t / total) * width;
    const w = Math.max(24, ((width * view.zoom) / total) * width);
    ctx.fillStyle = c.groove;
    ctx.beginPath();
    ctx.roundRect(Math.min(x0, width - w), y + 2, w, SCROLLBAR - 4, radius.radiusSm);
    ctx.fill();
  }

  private drawGhost(ghost: Ghost, rows: Row[], view: View): void {
    const { ctx } = this;
    const c = colors[this.theme];
    const kind = hasPicture(ghost.media) ? "video" : "audio";
    const y =
      RULER_HEIGHT + (ghost.row ? ghost.row.y : rowsHeight(rows)) - this.scrollY + CLIP_INSET;
    const h = (ghost.row?.height ?? (kind === "video" ? 72 : 48)) - CLIP_INSET * 2;
    const x0 = timeToX(view, ghost.start);
    const w = ghost.duration / view.zoom;
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = kind === "video" ? c.clipVideo : c.clipAudio;
    ctx.beginPath();
    ctx.roundRect(x0, y, w, h, radius.radiusSm);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c.selection;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    const words = [
      ghost.insert || ghost.row?.track.magnetic ? "Insert" : "Overwrite",
      ...(ghost.row ? [] : ["new track"]),
    ];
    this.drawBadge(words.join(" · "), x0 + 4, y + 4);
  }

  /** Where a dragged library effect lands: a dashed outline in `selection` and what happens. */
  private drawEffectGhost(ghost: NonNullable<TimelineView["effectGhost"]>): void {
    const { ctx } = this;
    const c = colors[this.theme];
    const y = RULER_HEIGHT + ghost.row.y - this.scrollY + CLIP_INSET;
    const h = ghost.row.height - CLIP_INSET * 2;
    ctx.strokeStyle = c.selectionEdge;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(ghost.x0 + 1, y + 1, ghost.x1 - ghost.x0 - 2, h - 2, radius.radiusSm);
    ctx.stroke();
    ctx.strokeStyle = c.selection;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    this.drawBadge(
      "clip" in ghost.target ? "Apply effect" : "New adjustment layer",
      ghost.x0 + 4,
      y + 4,
    );
  }

  /**
   * Where a dragged transition lands: the cut marked across its row, the stretch the transition
   * would take as a see-through badge, and what the drop does; or, off a cut, why it cannot go.
   */
  private drawTransitionGhost(ghost: TransitionGhost): void {
    if (ghost.kind === "refused") {
      this.drawBadge(ghost.message, ghost.x + 12, ghost.y + 14);
      return;
    }
    const { ctx } = this;
    const c = colors[this.theme];
    const row = ghost.cut.row;
    const rowY = RULER_HEIGHT + row.y - this.scrollY;
    const cut = Math.round(timeToX(this.viewport, ghost.cut.at));
    ctx.fillStyle = c.selectionEdge;
    ctx.fillRect(cut - 2, rowY + 1, 4, row.height - 2);
    ctx.fillStyle = c.selection;
    ctx.fillRect(cut - 1, rowY + 1, 2, row.height - 2);
    const grow = Math.max(0, BADGE_MIN - (ghost.x1 - ghost.x0)) / 2;
    const x0 = ghost.x0 - grow;
    const w = ghost.x1 - ghost.x0 + 2 * grow;
    const y = rowY + Math.round((row.height - BADGE_HEIGHT) / 2);
    ctx.beginPath();
    ctx.roundRect(x0, y, w, BADGE_HEIGHT, radius.radiusSm);
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = c.selection;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c.selectionEdge;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    this.drawBadge(
      ghost.replace ? "Replace transition" : "Add transition",
      cut + 6,
      rowY + CLIP_INSET + 2,
    );
  }

  /** What a library drag over the timeline would do, for the checks. */
  get dropPreview():
    | { kind: "cut"; clip: string; replace: boolean }
    | {
        kind: "refused";
        message: string;
      }
    | null {
    const g = this.transitionGhost;
    if (!g) return null;
    return g.kind === "cut"
      ? { kind: "cut", clip: g.cut.from.id, replace: g.replace }
      : { kind: "refused", message: g.message };
  }

  /** A small amber label (the drop mode) at (x, y), kept inside the canvas. */
  private drawBadge(text: string, x: number, y: number): void {
    const { ctx } = this;
    const c = colors[this.theme];
    const font = this.font("caption");
    const w = this.measure(text, font) + spacing.space8;
    const h = 16;
    const left = Math.min(Math.max(2, x), this.width - w - 2);
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.roundRect(left, y, w, h, radius.radiusSm);
    ctx.fill();
    ctx.fillStyle = c.onAccent;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.fillText(text, left + spacing.space8 / 2, y + h / 2 + 0.5);
  }

  /**
   * A clip's waveform between x0 and x1, filling [top, bottom): one bar per pixel, as tall as the
   * loudest peak of the source time under it, symmetric about the middle.
   */
  private drawWaveform(
    clip: Clip,
    loudness: Loudness | null,
    x0: number,
    x1: number,
    top: number,
    bottom: number,
    view: View,
  ): void {
    const { ctx } = this;
    const mid = Math.round((top + bottom) / 2);
    const half = Math.max(1, (bottom - top) / 2 - 2);
    const from = Math.max(0, Math.floor(x0));
    const to = Math.ceil(x1);
    if (!loudness) {
      ctx.fillRect(from, mid, Math.max(1, to - from), 1);
      return;
    }
    // Drawn once into a small picture of the whole clip and reused while nothing it shows changes
    // (scrolling, playback, selection): filling hundreds of bars every frame costs more.
    const clipWidth = clip.duration / view.zoom;
    const height = bottom - top;
    if (clipWidth <= WAVE_CACHE_MAX_WIDTH && height > 0) {
      const key = [loudness.key, clip.duration, view.zoom, height, this.dpr, this.theme].join(":");
      let image = this.waveCache.get(key);
      if (image) {
        this.waveCache.delete(key);
      } else {
        image = this.renderWaveform(loudness, clipWidth, height, view.zoom);
        if (this.waveCache.size >= waveCacheEntries()) {
          const oldest = this.waveCache.keys().next().value;
          if (oldest !== undefined) this.waveCache.delete(oldest);
        }
      }
      this.waveCache.set(key, image);
      ctx.drawImage(image, timeToX(view, clip.start), top, clipWidth, height);
      return;
    }
    // One outline for the whole clip, along the top of the bars and back along the bottom: one
    // shape fills much faster than a rectangle per pixel.
    const bars =
      this.waveBars.length >= to - from
        ? this.waveBars
        : (this.waveBars = new Float32Array(to - from));
    for (let x = from; x < to; x++) {
      const t0 = xToTime(view, x) - clip.start;
      const peak = loudness.between(t0, t0 + view.zoom);
      bars[x - from] = peak < 0 ? 0.5 : Math.max(0.5, (peak / 255) * half);
    }
    ctx.beginPath();
    ctx.moveTo(from, mid - (bars[0] ?? 0.5));
    for (let x = from; x < to; x++) {
      const bar = bars[x - from] ?? 0.5;
      ctx.lineTo(x, mid - bar);
      ctx.lineTo(x + 1, mid - bar);
    }
    for (let x = to - 1; x >= from; x--) {
      const bar = bars[x - from] ?? 0.5;
      ctx.lineTo(x + 1, mid + bar);
      ctx.lineTo(x, mid + bar);
    }
    ctx.closePath();
    ctx.fill();
  }

  /** The sound of a clip that plays a file; null while no peak is known (or it is offline). */
  private clipLoudness(
    clip: Clip,
    media: MediaItem | undefined,
    offline: boolean,
  ): Loudness | null {
    const sound = (clip.components as { type: string; stream?: number }[]).find(
      (c) => c.type === "audio",
    );
    const stream = sound?.stream ?? 0;
    const peaks = media && !offline ? (this.options.waveforms?.get(media, stream) ?? null) : null;
    if (!media || !peaks) return null;
    const timing = clipTiming(clip);
    const reversed = reversedFrom(this.project, clip);
    const remapped = isRemapped(clip);
    return {
      key: [
        media.id,
        stream,
        clip.in,
        reversed === undefined ? "" : "reversed",
        clip.speed,
        JSON.stringify(remapOf(clip) ?? speedCurveOf(clip) ?? null),
        peaks.filled,
      ].join(":"),
      between: (t0, t1) => {
        const s0 = clip.in + sourceOffset(timing, t0);
        const s1 = clip.in + sourceOffset(timing, t1);
        if (remapped) return heard(s0, s1, t1 - t0) ? peakOver(peaks, s0, s1, reversed) : 0;
        return peakOver(peaks, s0, s1, reversed);
      },
    };
  }

  /** The sound of a compound clip (S7.2): the loudest of the sounds inside it. */
  private compoundLoudness(clip: Clip, inside: CompoundContents): Loudness | null {
    const peaks = inside.sounds.map(
      (piece) => this.options.waveforms?.get(piece.media, piece.stream) ?? null,
    );
    if (peaks.every((p) => p === null)) return null;
    const of = new Map(inside.sounds.map((piece, i) => [piece, peaks[i] ?? null]));
    const timing = clipTiming(clip);
    const remapped = isRemapped(clip);
    return {
      key: [
        "compound",
        inside.version,
        clip.in,
        clip.speed,
        JSON.stringify(remapOf(clip) ?? null),
        peaks.reduce((n, p) => n + (p?.filled ?? 0), 0),
      ].join(":"),
      between: (t0, t1) => {
        let loudest = 0;
        const n0 = clip.in + sourceOffset(timing, t0);
        const n1 = clip.in + sourceOffset(timing, t1);
        if (remapped && !heard(n0, n1, t1 - t0)) return 0;
        for (const { piece, from, to } of soundsBetween(
          inside,
          Math.min(n0, n1),
          Math.max(n0, n1),
        )) {
          // Footage played backwards (S9.5) runs from later to earlier in its file.
          const s0 = Math.min(from, to);
          const s1 = Math.max(from, to, s0 + 1);
          loudest = Math.max(loudest, of.get(piece)?.peakBetween(s0 / FLICKS, s1 / FLICKS) ?? 0);
        }
        return loudest;
      },
    };
  }

  /** A clip's whole waveform as a picture `width` × `height` (CSS pixels) at the display's density. */
  private renderWaveform(
    loudness: Loudness,
    width: number,
    height: number,
    zoom: number,
  ): OffscreenCanvas {
    const image = new OffscreenCanvas(
      Math.max(1, Math.ceil(width * this.dpr)),
      Math.max(1, Math.ceil(height * this.dpr)),
    );
    const g = image.getContext("2d");
    if (!g) return image;
    g.scale(this.dpr, this.dpr);
    g.fillStyle = colors[this.theme].onClip;
    const mid = height / 2;
    const half = Math.max(1, height / 2 - 2);
    const columns = Math.ceil(width);
    const bar = (c: number) => {
      const peak = loudness.between(c * zoom, (c + 1) * zoom);
      return peak < 0 ? 0.5 : Math.max(0.5, (peak / 255) * half);
    };
    const bars = Float32Array.from({ length: columns }, (_, c) => bar(c));
    g.beginPath();
    g.moveTo(0, mid - (bars[0] ?? 0.5));
    for (let c = 0; c < columns; c++) {
      g.lineTo(c, mid - (bars[c] ?? 0.5));
      g.lineTo(c + 1, mid - (bars[c] ?? 0.5));
    }
    for (let c = columns - 1; c >= 0; c--) {
      g.lineTo(c + 1, mid + (bars[c] ?? 0.5));
      g.lineTo(c, mid + (bars[c] ?? 0.5));
    }
    g.closePath();
    g.fill();
    return image;
  }

  /**
   * A caption clip's pages (S4.6) between `top` and `bottom`: one block per page that shows,
   * starting at its first word and ending at its last, its text clipped to the block. Only pages
   * on screen are drawn.
   */
  private drawCaptionPages(
    clip: Clip,
    view: View,
    x0: number,
    x1: number,
    top: number,
    bottom: number,
  ): void {
    const { ctx, width } = this;
    const c = colors[this.theme];
    const captions = captionsOf(clip);
    if (!captions) return;
    const h = bottom - top - 2;
    const font = this.font("caption");
    ctx.save();
    ctx.textBaseline = "middle";
    // A remapped clip (S9.6) may show its pages out of order and more than once.
    const remapped = isRemapped(clip);
    const spans = function* () {
      for (const page of visiblePages(clip))
        for (const span of captionPageSpans(clip, page)) yield { page, ...span };
    };
    for (const { page, start, end } of spans()) {
      const px0 = Math.max(x0, timeToX(view, start));
      if (px0 > width && !remapped) break;
      if (px0 > width) continue;
      const px1 = Math.min(x1, timeToX(view, end));
      if (px1 < 0) continue;
      const w = Math.max(1, px1 - px0 - 1);
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = c.onClip;
      ctx.fillRect(px0, top + 1, w, h);
      ctx.globalAlpha = 0.8;
      ctx.fillRect(px0, top + 1, 1, h);
      const room = Math.min(px1, width) - Math.max(px0, 0) - spacing.space6;
      if (room > 12 && h >= textStyles.caption.lineHeight) {
        ctx.globalAlpha = 1;
        ctx.font = font;
        ctx.fillText(
          this.ellipsize(pageText(captions.words, page).replace(/\n/g, " "), room, font),
          Math.max(px0, 0) + spacing.space4,
          top + 1 + h / 2,
        );
      }
    }
    ctx.restore();
  }

  private drawClip(
    row: Row,
    clip: Clip,
    rowY: number,
    view: View,
    selected: boolean,
    wants: ThumbRequest[],
  ): void {
    const { ctx, width } = this;
    const c = colors[this.theme];
    const gap = spacing.space2 / 2;
    const x0 = timeToX(view, clip.start) + gap;
    const x1 = timeToX(view, clipEnd(clip)) - gap;
    const y = rowY + CLIP_INSET;
    const h = row.height - CLIP_INSET * 2;
    const w = Math.max(1, x1 - x0);
    const kind = row.track.kind;
    const media = clip.media !== undefined ? this.mediaById.get(clip.media) : undefined;
    const state = media ? this.options.status.get(media.id) : undefined;
    const inside =
      clip.sequence === undefined ? null : this.contents.get(this.project, clip.sequence);
    const offline =
      state?.status === "offline" ||
      (inside?.media.some((m) => this.options.status.get(m.id)?.status === "offline") ?? false);
    const dim = !clip.enabled || row.track.hidden;
    // The effect mark sits at the right end of the name row, where the clip is wide enough.
    const visible = Math.min(x1, width) - Math.max(x0, 0);
    const effects = visible >= FX_MIN_PX && h >= NAME_ROW ? clipEffects(clip) : null;

    ctx.save();
    if (dim) ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.roundRect(x0, y, w, h, Math.min(radius.radiusSm, w / 2));
    ctx.fillStyle = clip.label ? labelColor(c, clip.label) : clipColor(c, kind);
    ctx.fill();
    if (w < 3) {
      ctx.restore();
      return;
    }
    ctx.clip();

    const hasAudioStrip =
      kind === "video" && (media?.audio !== undefined || (inside?.sounds.length ?? 0) > 0);
    const stripTop = y + NAME_ROW;
    const stripBottom = y + h - (hasAudioStrip ? AUDIO_STRIP : 0);

    // Filmstrip, pinned to source time.
    if (kind === "video" && media && hasPicture(media) && !offline && stripBottom - stripTop > 8) {
      this.drawFilmstrip(clip, media, x0, Math.min(x1, width), stripTop, stripBottom, view, wants);
    }
    if (inside && stripBottom - stripTop > 8)
      this.drawCompoundStrip(clip, inside, x0, Math.min(x1, width), stripTop, stripBottom, wants);

    // Sound: the waveform, or a flat centre line where its peaks are not computed yet.
    ctx.fillStyle = c.onClip;
    if (kind === "audio" || hasAudioStrip) {
      const top = kind === "audio" ? stripTop : stripBottom;
      if (hasAudioStrip) {
        ctx.globalAlpha = (dim ? 0.5 : 1) * 0.25;
        ctx.fillRect(x0, stripBottom, w, 1);
      }
      ctx.globalAlpha = (dim ? 0.5 : 1) * 0.7;
      const sound = inside
        ? this.compoundLoudness(clip, inside)
        : this.clipLoudness(clip, media, offline);
      this.drawWaveform(clip, sound, x0, Math.min(x1, width), top, y + h, view);
    }
    ctx.globalAlpha = dim ? 0.5 : 1;

    // Captions (S4.6): each page as a block below the name row, with its text where it fits.
    if (captionsOf(clip) && stripBottom - stripTop > 6)
      this.drawCaptionPages(clip, view, x0, x1, stripTop, stripBottom);

    // Name, kept in view when the clip starts off screen.
    let textX = Math.max(x0, 0) + spacing.space6;
    const room = Math.min(x1, width) - textX - spacing.space6;
    if (room > 8) {
      ctx.textBaseline = "top";
      if (offline) {
        ctx.fillStyle = c.warning;
        drawIcon(ctx, "warning", textX, y + 3, 12, c.warning);
        ctx.font = this.font("caption");
        ctx.fillText("Offline", textX + 15, y + 3);
        textX += 15 + this.measure("Offline", this.font("caption")) + spacing.space6;
      } else if (media && (kind === "audio" || hasAudioStrip)) {
        // Sound that cannot play (codec, rate, a decode failure): said on the clip, not silence.
        textX = this.drawSoundProblem(media.id, textX, y);
      }
      const text = !captionsOf(clip) && isText(clip);
      if (text && room > 24) {
        // A text clip (S4.3): the text icon, then its words.
        drawIcon(ctx, "text", textX, y + 3, 12, c.onClip);
        textX += 15;
      }
      if (inside && room > 24) {
        // A compound clip (S7.2): its icon, then its sequence's name.
        drawIcon(ctx, "compound", textX, y + 3, 12, c.onClip);
        textX += 15;
      }
      if (clip.sticker && room > 24) {
        // A sticker (S3.10): its kind's icon, then its item's name.
        drawIcon(ctx, "image", textX, y + 3, 12, c.onClip);
        textX += 15;
      }
      const generator = generatorName(clip);
      if (generator !== null && room > 24) {
        // A generator (S12.1): its kind's icon, then its item's name.
        drawIcon(ctx, "generator", textX, y + 3, 12, c.onClip);
        textX += 15;
      }
      const shape = isShape(clip);
      if (shape && room > 24) {
        // A shape (S10.3): its icon, then what it draws.
        drawIcon(ctx, "shape", textX, y + 3, 12, c.onClip);
        textX += 15;
      }
      const captions = captionsOf(clip);
      const base = captions
        ? `Captions · ${pagesOf(captions.words).length}`
        : text
          ? textWords(clip) || "Text"
          : isNull(clip)
            ? "Null"
            : isCamera(clip)
              ? "Camera"
              : isAdjustment(clip)
                ? "Adjustment layer"
                : shape
                  ? shapeLabel(clip)
                  : clip.sticker
                    ? `Sticker · ${itemLibrary.get(effectItemKey(clip.sticker))?.def.name ?? clip.sticker.item}`
                    : (generator ?? media?.name ?? this.sequenceName(clip) ?? "");
      // Clips at another speed say so after their name.
      const pace =
        clip.speed === 0
          ? "Freeze"
          : isRemapped(clip)
            ? t("timeline.remapped")
            : clip.components.length > 0 && speedCurveOf(clip)
              ? "Curve"
              : clip.speed !== 1
                ? `${Number(clip.speed.toFixed(2))}×`
                : "";
      const name = [base, isReversed(clip) ? t("timeline.reversed") : "", pace]
        .filter(Boolean)
        .join(" · ");
      const left = Math.min(x1, width) - textX - spacing.space6 - (effects ? FX_SIZE + 4 : 0);
      if (left > 8) {
        ctx.font = this.font("small");
        ctx.fillStyle = c.onClip;
        ctx.fillText(this.ellipsize(name, left, ctx.font), textX, y + 2);
      }
    }
    ctx.restore();

    if (selected) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x0 + 1, y + 1, w - 2, h - 2, Math.min(radius.radiusSm, w / 2));
      ctx.lineWidth = 2;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(x0 + 2.5, y + 2.5, w - 5, h - 5, Math.max(0, radius.radiusSm - 2));
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.restore();
    }

    // Effects: a mark in the selection colour, faint when every effect is off.
    if (effects) {
      const fx = Math.round(Math.min(x1, width) - FX_SIZE - 4) + 0.5;
      const fy = y + 2.5;
      ctx.save();
      ctx.globalAlpha = (dim ? 0.5 : 1) * (effects === "on" ? 1 : 0.45);
      ctx.beginPath();
      ctx.roundRect(fx, fy, FX_SIZE, FX_SIZE, radius.radiusSm);
      ctx.fillStyle = c.selection;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      drawIcon(ctx, "effect", fx + 2, fy + 2, FX_SIZE - 4, c.selectionEdge);
      ctx.restore();
      this.effectMarks.set(clip.id, { x: fx, y: fy, size: FX_SIZE });
    }

    // The curve lane (S5.3): the graph editor's property drawn over a selected clip's body, by
    // the same code as the graph's lane.
    const sequence = this.sequence;
    if (selected && sequence && graphState.get().lane && h - NAME_ROW >= 16) {
      const property = chosenProperty(graphProperties(clip, sequence), graphState.get().property);
      if (property && property.keys.length > 0)
        drawLane(
          ctx,
          property.keys,
          property.dims,
          clip.start,
          (t) => timeToX(view, t),
          {
            x: Math.max(x0, 0),
            y: y + NAME_ROW + 2,
            width: Math.min(x1, width) - Math.max(x0, 0),
            height: h - NAME_ROW - 4,
          },
          c,
          graphState.get().mode === "speed",
          property.scale,
        );
    }

    // Keyframes: diamonds over the filmstrip, one per keyed time (every keyed property).
    if (w > KEY_SIZE * 2) {
      const mid = Math.round(y + NAME_ROW + (h - NAME_ROW) / 2) + 0.5;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y, w, h);
      ctx.clip();
      // Keys baked from a sound (S8.5) come one a frame: those nearly on top of another are left
      // out until the view is close enough to tell them apart.
      let lastKey = -Infinity;
      for (const t of clipKeyTimes(clip).keys()) {
        const kx = Math.round(timeToX(view, clip.start + t)) + 0.5;
        if (kx > width + KEY_SIZE) break; // times are in order
        if (kx < -KEY_SIZE || kx - lastKey < KEY_SIZE / 2) continue;
        lastKey = kx;
        ctx.beginPath();
        ctx.moveTo(kx, mid - KEY_SIZE / 2);
        ctx.lineTo(kx + KEY_SIZE / 2, mid);
        ctx.lineTo(kx, mid + KEY_SIZE / 2);
        ctx.lineTo(kx - KEY_SIZE / 2, mid);
        ctx.closePath();
        ctx.fillStyle = c.selection;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = c.selectionEdge;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Clip markers (S5.5): a line down the clip in the marker's colour, with a flag at its foot.
    const marks = clipMarkerTimes(clip);
    if (marks.length && w > 6) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y, w, h);
      ctx.clip();
      // Beats (S8.4) come by the hundred: short ticks at the clip's foot, the closest left out.
      let lastBeat = -Infinity;
      for (const { marker, time } of marks) {
        const mx = Math.round(timeToX(view, time)) + 0.5;
        if (mx < -MARK_FLAG || mx > width + MARK_FLAG) continue;
        const colour = labelColor(c, marker.color);
        if (isBeatMarker(marker)) {
          if (mx - lastBeat < BEAT_GAP) continue;
          lastBeat = mx;
          ctx.fillStyle = c.selectionEdge;
          ctx.fillRect(mx - 1.5, y + h - BEAT_TICK - 1, 3, BEAT_TICK + 1);
          ctx.fillStyle = colour;
          ctx.fillRect(mx - 0.5, y + h - BEAT_TICK, 1, BEAT_TICK);
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(mx, y);
        ctx.lineTo(mx, y + h);
        ctx.lineWidth = 3;
        ctx.strokeStyle = c.selectionEdge;
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = colour;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(mx - 0.5, y + h);
        ctx.lineTo(mx - 0.5, y + h - MARK_FLAG);
        ctx.lineTo(mx + MARK_FLAG - 0.5, y + h - MARK_FLAG / 2);
        ctx.closePath();
        ctx.fillStyle = colour;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = c.selectionEdge;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** "No sound" with a warning icon when the item's sound cannot play; returns the next text x. */
  private drawSoundProblem(media: string, x: number, y: number): number {
    if (this.options.status.soundProblem(media) === undefined) return x;
    const { ctx } = this;
    const c = colors[this.theme];
    const word = t("bin.sound.badge");
    const font = this.font("caption");
    const width = 3 + 12 + 3 + this.measure(word, font) + 4;
    // A warning-coloured pill, so it reads on any clip colour in both themes; its text takes the
    // colour that reads on that fill (dark on the dark theme's yellow, white on the light one's).
    ctx.fillStyle = c.warning;
    ctx.beginPath();
    ctx.roundRect(x - 2, y + 2, width, 14, radius.radiusSm);
    ctx.fill();
    drawIcon(ctx, "warning", x + 1, y + 3, 12, c.onAccent);
    ctx.fillStyle = c.onAccent;
    ctx.font = font;
    ctx.fillText(word, x + 16, y + 3);
    return x - 2 + width + spacing.space6;
  }

  /** The keyframe diamond under (x, content y) on a clip, if any: its timeline time. */
  private keyAt(row: Row, clip: Clip, x: number, cy: number): { t: number } | null {
    const mid = row.y + CLIP_INSET + NAME_ROW + (row.height - CLIP_INSET * 2 - NAME_ROW) / 2;
    if (Math.abs(cy - mid) > KEY_SIZE) return null;
    for (const t of clipKeyTimes(clip).keys()) {
      if (Math.abs(timeToX(this.viewport, clip.start + t) - x) <= KEY_SIZE / 2 + 2)
        return { t: clip.start + t };
    }
    return null;
  }

  /**
   * What the timeline marks on a clip (for the checks): its keyframe times on the timeline,
   * whether it has effects, and where the effect mark was last drawn, in page pixels (null when
   * the clip was too narrow for it or off screen).
   */
  clipMarks(id: string): {
    keys: number[];
    effects: EffectState;
    effectMark: { x: number; y: number; width: number; height: number } | null;
  } | null {
    const clip = this.rows.flatMap((r) => r.track.clips).find((c) => c.id === id);
    if (!clip) return null;
    const mark = this.effectMarks.get(id);
    const zoom = cssZoom(this.canvas);
    const at = mark && windowPoint(this.canvas, mark.x, mark.y);
    return {
      keys: [...clipKeyTimes(clip).keys()].map((t) => clip.start + t),
      effects: clipEffects(clip),
      effectMark:
        mark && at ? { x: at.x, y: at.y, width: mark.size * zoom, height: mark.size * zoom } : null,
    };
  }

  private sequenceName(clip: Clip): string | undefined {
    return clip.sequence === undefined
      ? undefined
      : this.project.sequences.find((s) => s.id === clip.sequence)?.name;
  }

  private drawFilmstrip(
    clip: Clip,
    media: MediaItem,
    x0: number,
    x1: number,
    top: number,
    bottom: number,
    view: View,
    wants: ThumbRequest[],
  ): void {
    const shape = shownSize(media);
    if (!shape) return;
    const { ctx, dpr } = this;
    const stripH = bottom - top;
    const tileW = stripH * (shape.width / shape.height);
    // Source flicks per screen pixel.
    const perPx = view.zoom * clip.speed;
    // Tiles sit on a grid of source time (one tile = `span` source flicks), so trimming reveals or
    // hides tiles instead of sliding the pictures. Each tile shows the cached picture of the
    // power-of-two slot under its middle; slots are never wider than a tile, so neighbouring
    // tiles get their own pictures, and the keys stay the same across nearby zoom levels.
    const span = tileW * perPx;
    const level = Math.floor(Math.log2(Math.max(1, span)));
    const slot = 2 ** level;
    const left = Math.max(x0, 0);
    const right = Math.min(x1, this.width);
    if (right <= left) return;
    const xAt = (s: number) => x0 - 1 + (s - clip.in) / perPx;
    const sourceAt = (x: number) => clip.in + (x - (x0 - 1)) * perPx;
    const centre = this.width / 2;
    const width = Math.max(2, Math.round(tileW * dpr));
    const height = Math.max(2, Math.round(stripH * dpr));
    const backwards = isReversed(clip);
    const tile = (tx: number, k: number, at = level) => {
      const priority = Math.abs(tx + tileW / 2 - centre);
      const bitmap = this.thumbnail(media, at, k, priority, width, height, wants, backwards);
      // The clip's own shape cuts the first and last tiles; tiles are never squeezed, and a 1px
      // gap in the clip colour separates them.
      if (bitmap) ctx.drawImage(bitmap, tx, top, tileW - 1, stripH);
    };
    if (isRemapped(clip)) {
      // Remapped (S9.6): the same grid of the clip's time, each tile's slot as fine as its speed
      // asks for, so a held or slow stretch shows its own frame.
      const timing = clipTiming(clip);
      for (const { x, middle, level: at } of mappedTiles(timing, x0, tileW, view.zoom, left, right))
        tile(x, Math.floor(middle / 2 ** at), at);
      return;
    }
    // On a speed curve source time is not a straight line along the clip: tiles sit on a grid of
    // the clip's own time instead, each showing the slot under its middle.
    const curve = clip.components.length > 0 && speedCurveOf(clip) ? clipTiming(clip) : null;
    if (curve) {
      for (let n = Math.max(0, Math.floor((left - x0) / tileW)); x0 + n * tileW < right; n++) {
        const middle = Math.min(clip.duration, (n * tileW + tileW / 2) * view.zoom);
        tile(x0 - 1 + n * tileW, Math.floor((clip.in + sourceOffset(curve, middle)) / slot));
      }
    } else
      for (let m = Math.floor(sourceAt(left) / span); xAt(m * span) < right; m++)
        tile(xAt(m * span), Math.floor((m * span + span / 2) / slot));
  }

  /**
   * The cached picture of a file's slot `k` (2^level source flicks wide), asking for it when it
   * is not there yet; a coarser one already cached stands in while it loads.
   */
  private thumbnail(
    media: MediaItem,
    level: number,
    k: number,
    priority: number,
    width: number,
    height: number,
    wants: ThumbRequest[],
    backwards = false,
  ) {
    // An image file (decision 0064) has one picture for every tile: its first frame.
    if (isImage(media)) {
      const key = thumbKey(media.id, 0, 0);
      const bitmap = this.thumbs.get(key);
      if (!bitmap)
        wants.push({
          key,
          media: media.id,
          time: 0,
          priority,
          width,
          height,
          rotation: 0,
          image: true,
        });
      return bitmap;
    }
    // A clip played backwards counts its source from the end (S9.5): its slots are its own.
    const strip = backwards ? `${media.id}<` : media.id;
    const key = thumbKey(strip, level, k);
    let bitmap = this.thumbs.get(key);
    if (bitmap) return bitmap;
    const slot = 2 ** level;
    wants.push({
      key,
      media: media.id,
      time: Math.min(
        Math.max(0, backwards ? media.duration - k * slot - slot / 2 : k * slot + slot / 2),
        Math.max(0, media.duration - 1),
      ),
      priority,
      width,
      height,
      rotation: media.video?.rotation ?? 0,
    });
    for (let up = 1; !bitmap && up <= 6; up++)
      bitmap = this.thumbs.get(thumbKey(strip, level + up, Math.floor(k / 2 ** up)));
    return bitmap;
  }

  /**
   * A compound clip's filmstrip (S7.2): tiles the shape of its nested frame on a grid of its
   * nested time, each showing the topmost footage under its middle, fitted inside the tile. A
   * stretch with no footage (texts, stickers, gaps) keeps the clip colour.
   */
  private drawCompoundStrip(
    clip: Clip,
    inside: CompoundContents,
    x0: number,
    x1: number,
    top: number,
    bottom: number,
    wants: ThumbRequest[],
  ): void {
    const nested = this.project.sequences.find((s) => s.id === clip.sequence);
    const left = Math.max(x0, 0);
    const right = Math.min(x1, this.width);
    if (!nested || right <= left) return;
    const { ctx, dpr } = this;
    const { zoom } = this.viewport;
    const stripH = bottom - top;
    const tileW = (stripH * nested.width) / nested.height;
    const show = (x: number, time: number, at: number) => {
      const piece = pictureAt(inside, time);
      const shape = piece && shownSize(piece.media);
      if (!piece || !shape) return;
      const aspect = shape.width / shape.height;
      const w = Math.min(tileW, stripH * aspect);
      const h = w / aspect;
      const bitmap = this.thumbnail(
        piece.media,
        at,
        Math.floor(piece.source(time) / 2 ** at),
        Math.abs(x + tileW / 2 - this.width / 2),
        Math.max(2, Math.round(w * dpr)),
        Math.max(2, Math.round(h * dpr)),
        wants,
      );
      if (bitmap) ctx.drawImage(bitmap, x + (tileW - w) / 2, top + (stripH - h) / 2, w - 1, h);
    };
    if (isRemapped(clip)) {
      for (const tile of mappedTiles(clipTiming(clip), x0, tileW, zoom, left, right))
        show(tile.x, tile.middle, tile.level);
      return;
    }
    // Nested time moves along the clip at its speed; a still (speed 0) repeats its one picture.
    const span = tileW * zoom * (clip.speed || 1);
    const level = Math.floor(Math.log2(Math.max(1, span)));
    const origin = clip.speed === 0 ? 0 : clip.in;
    const xAt = (m: number) => x0 - 1 + (m * tileW - (origin / span) * tileW);
    for (let m = Math.floor((left - xAt(0)) / tileW); xAt(m) < right; m++)
      show(xAt(m), clip.speed === 0 ? clip.in : (m + 0.5) * span, level);
  }

  private measure(text: string, font: string): number {
    const key = `${font}\u0000${text}`;
    let w = this.textWidths.get(key);
    if (w === undefined) {
      this.ctx.font = font;
      w = this.ctx.measureText(text).width;
      if (this.textWidths.size > 4000) this.textWidths.clear();
      this.textWidths.set(key, w);
    }
    return w;
  }

  /** `text`, cut with an ellipsis to fit `room` pixels. */
  private ellipsize(text: string, room: number, font: string): string {
    if (this.measure(text, font) <= room) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.measure(`${text.slice(0, mid)}…`, font) <= room) lo = mid;
      else hi = mid - 1;
    }
    return lo === 0 ? "" : `${text.slice(0, lo)}…`;
  }
}

/**
 * The tiles of a remapped clip's filmstrip on screen: where each is, the source time under its
 * middle, and the thumbnail level its own speed asks for (at most 16 times finer than at 1×).
 */
function* mappedTiles(
  timing: ClipTiming,
  x0: number,
  tileW: number,
  zoom: number,
  left: number,
  right: number,
): Generator<{ x: number; middle: number; level: number }> {
  const span = tileW * zoom;
  const at = (t: number) => Math.max(0, sourceOffset(timing, Math.min(t, timing.duration)));
  for (let n = Math.max(0, Math.floor((left - x0) / tileW)); x0 + n * tileW < right; n++) {
    const moved = Math.abs(at((n + 1) * span) - at(n * span));
    yield {
      x: x0 - 1 + n * tileW,
      middle: at((n + 0.5) * span),
      level: Math.floor(Math.log2(Math.max(1, span / 16, moved))),
    };
  }
}

/** Whether a remapped clip sounds over a stretch: not held, nor faster than sound is played. */
const heard = (s0: number, s1: number, time: number) =>
  s1 !== s0 && Math.abs(s1 - s0) <= FASTEST * time;

/**
 * The first video track a sequence gets is its main track: magnetic, so clips on it always sit
 * end to end and edits ripple. Any track can be switched either way from its header.
 */
function isMainTrack(sequence: Sequence, kind: Track["kind"]): boolean {
  return kind === "video" && !sequence.tracks.some((track) => track.kind === "video");
}

/** A text clip's words on one line (S4.3), its name on the timeline. */
function textWords(clip: Clip): string {
  const text = clip.components.find((c) => (c as { type: string }).type === "text") as
    { content?: string } | undefined;
  return (text?.content ?? "").replace(/\s+/g, " ").trim();
}

/** A colour label's token (`label-<name>`); markers also take "accent". */
export function labelColor(c: (typeof colors)[ThemeId], label: LabelColor | "accent"): string {
  const key = `label${label[0]?.toUpperCase() ?? ""}${label.slice(1)}` as keyof typeof c;
  return label === "accent" ? c.accent : (c[key] ?? c.accent);
}

function clipColor(c: (typeof colors)[ThemeId], kind: Track["kind"]): string {
  return kind === "video"
    ? c.clipVideo
    : kind === "audio"
      ? c.clipAudio
      : kind === "text"
        ? c.clipText
        : c.clipEffect;
}

const iconPaths = new Map<string, Path2D[]>();

/** Draws a design-system icon (24-unit grid, 1.5px line at 16px) at `size` pixels. */
function drawIcon(
  ctx: CanvasRenderingContext2D,
  name: keyof typeof ICONS,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  let paths = iconPaths.get(name);
  if (!paths) {
    paths = ICONS[name]
      .filter(([tag]) => tag === "path")
      .map(([, attrs]) => new Path2D(attrs["d"] ?? ""));
    iconPaths.set(name, paths);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.25;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const path of paths) ctx.stroke(path);
  ctx.restore();
}

/**
 * The loudest peak over source times [s0, s1), in flicks. For a clip played backwards they count
 * back from `reversed` (S9.5), and the peaks are the file's own.
 */
function peakOver(peaks: Peaks, s0: number, s1: number, reversed: number | undefined): number {
  // A remapped clip (S9.6) can run from later to earlier.
  if (s1 < s0) [s0, s1] = [s1, s0];
  const end = Math.max(s1, s0 + 1);
  const [from, to] = reversed === undefined ? [s0, end] : [reversed - end, reversed - s0];
  return peaks.peakBetween(from / FLICKS, to / FLICKS);
}
