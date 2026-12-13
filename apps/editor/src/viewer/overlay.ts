// The viewer overlay: a canvas over the picture with the selected clips' outlines and, for one
// clip, handles to move, scale and rotate it; snapping guides to the frame's centre and edges;
// optional safe areas and a rule-of-thirds grid. Clicking a clip in the picture selects it.
//
// Shapes come from the evaluator at the playhead (core `frameAt`), so they match what plays. A
// drag is one store gesture on `component.setMany`: one undo step, Escape cancels.
//
// A selected clip with a mask (S2.7) also shows the mask's outline, with round handles to move
// it, size it and turn it; these drags change the `mask` component the same way. While the
// eyedropper is on, a click on the picture picks a point instead (`onPick`, frame fractions).

import {
  applyMatrix,
  invertMatrix,
  evaluateSequence,
  frameAt,
  isCaptionTrack,
  MASK_BOX_SHAPES,
  nullsAt,
  multiplyMatrices,
  outerAt,
  placedMatrix,
  withOuter,
  type Mat3,
  type FrameLayer,
  type Gesture,
  type LayerTransform,
  type MaskValues,
  type ProjectStore,
  type Sequence,
  type ViewStore,
  isShape,
  type ContentShare,
} from "@renderly/core";
import { colors } from "@renderly/ui/tokens";
import { cssZoom, localPoint, windowPoint } from "@renderly/ui/react";
import { fitUvScale, heartDistance, pictureBox, viewRect, type ViewerView } from "@renderly/engine";
import type { FontProvider } from "@renderly/text";
import { onScaleChange } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";
import { shapeShare } from "../shapes/shape";
import { TextEditor } from "./text-edit/editor";
import { CameraHandles } from "./camera-handles";
import { t } from "../i18n";
import { followsExpression } from "../links/properties";
import { LayoutLayer, rulersSetting } from "./layout-tools";
import {
  drawMotionPath,
  motionPathOf,
  tangentAt,
  tangentHandles,
  tangentPayload,
  type MotionPath,
  type TangentHit,
} from "./motion-path";
import { onCanvasRestored } from "../gpu/canvas-loss";

type Point = { x: number; y: number };
type Handle = "move" | "rotate" | `scale-${"n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"}`;
/** The mask's handles: its centre, its right edge, its bottom edge, its corner, and turning. */
export type MaskHandle = "mask-move" | "mask-width" | "mask-height" | "mask-size" | "mask-rotate";

const HANDLE = 8;
const HIT = 10;
const ROTATE_OFFSET = 28;

/** A circle mask's radius in picture pixels: its diameter is `width` of the shorter side. */
const circleRadius = (mask: MaskValues, size: [number, number]) =>
  (mask.width * Math.min(size[0], size[1])) / 2;

/**
 * How a clip's own frame is turned and scaled on screen: by its parents (S7.3), nearest first, then
 * the compounds and cameras around it (S7.4). Only the turn and scale count here, not the place.
 */
function outerOf(t: LayerTransform): Mat3 | null {
  const parents =
    t.parents && t.parents.length > 0
      ? withOuter([1, 0, 0, 0, 1, 0, 0, 0, 1], t.parents, 1, 1)
      : null;
  if (!t.nest) return parents;
  return parents ? multiplyMatrices(t.nest.outer, parents) : t.nest.outer;
}

/** A move of (dx, dy) screen-frame pixels as a move in the clip's own frame. */
function parentDelta(t: LayerTransform, dx: number, dy: number): [number, number] {
  const m = outerOf(t);
  if (!m) return [dx, dy];
  const det = m[0] * m[4] - m[1] * m[3];
  if (Math.abs(det) < 1e-12) return [0, 0];
  return [(m[4] * dx - m[1] * dy) / det, (-m[3] * dx + m[0] * dy) / det];
}

/** -1 when what is around a clip mirrors its frame (a parent, a compound), else 1. */
function parentTurn(t: LayerTransform): number {
  const m = outerOf(t);
  return m && m[0] * m[4] - m[1] * m[3] < 0 ? -1 : 1;
}

/** How near a null's handle a press grabs it, in CSS pixels. */
const NULL_RADIUS = 9;

export interface OverlayOptions {
  store: ProjectStore;
  view: ViewStore;
  /** How the viewer shows the picture (fit, zoom, pan). */
  viewer: () => ViewerView;
  readOnly: () => boolean;
  onError: (message: string) => void;
  /** Pauses playback (a drag starts). */
  pause: () => void;
  /** The eyedropper picked a point of the frame (fractions from its top left). */
  onPick?: (point: Point) => void;
  /** The eyedropper was put away without a pick (Escape). */
  onPickCancel?: () => void;
  /** The project's fonts, for laying out a text being edited (S4.4). */
  fonts?: () => FontProvider | null;
  /** A text edit started, ended or changed (buttons re-read their state). */
  onTextEditChange?: () => void;
}

/** A mask drag: the clip, the mask at the start, and the start in picture pixels. */
interface MaskDrag {
  handle: MaskHandle;
  clip: string;
  from: MaskValues;
  start: Point;
  gesture: Gesture;
  payload: unknown;
}

/** Where a mask is on screen: its clip's mapping, and the picture's size in sequence pixels. */
interface MaskFrame {
  layer: FrameLayer;
  mask: MaskValues;
  /** Picture pixels (from the picture's top left) → screen. */
  toScreen: (x: number, y: number) => Point | null;
  /** Screen → picture pixels. */
  fromScreen: (point: Point) => Point | null;
  size: [number, number];
}

interface Drag {
  handle: Handle;
  start: Point;
  gesture: Gesture;
  clips: string[];
  /** Transforms at the start, per clip. */
  from: LayerTransform[];
  /** Screen position of the primary clip's anchor at the start. */
  anchor: Point;
  payload: unknown;
  /** A null's handle (S7.3): moved freely, without snapping to boxes (a null has none). */
  free?: boolean;
}

/** A drag of a motion path's tangent handle (S5.4). */
interface PathDrag {
  hit: TangentHit;
  path: MotionPath;
  gesture: Gesture;
  payload: Record<string, unknown> | null;
}

export class ViewerOverlay {
  readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private dirty = true;
  private frameId = 0;
  private drag: Drag | null = null;
  private maskDrag: MaskDrag | null = null;
  private pathDrag: PathDrag | null = null;
  /** Where a drag began that cannot move anything: the number it sets follows an expression. */
  private refused: Point | null = null;
  /** The eyedropper is on: the next click on the picture picks a point. */
  picking = false;
  private guides: { x: number[]; y: number[] } = { x: [], y: [] };
  private readonly cleanup: (() => void)[] = [];
  safeArea = false;
  thirds = false;
  /** The text tool: typing on a text clip in the picture (S4.4). */
  readonly text: TextEditor;
  /** Rulers, guides and snapping (S5.5). */
  readonly layout: LayoutLayer;

  /** The selected camera's handles (S7.4). */
  readonly camera: CameraHandles;

  constructor(
    private readonly host: HTMLElement,
    private readonly options: OverlayOptions,
  ) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D canvas");
    this.ctx = ctx;
    this.canvas.className = "viewer__overlay";
    // A pointer surface over the picture (the canvas below it is the named image).
    this.canvas.setAttribute("aria-hidden", "true");
    host.appendChild(this.canvas);
    const resize = new ResizeObserver(() => this.resize());
    resize.observe(host);
    this.cleanup.push(() => resize.disconnect());
    // The interface scale changes the canvas's size on screen but not its CSS size.
    this.cleanup.push(onScaleChange(() => this.resize()));
    this.cleanup.push(options.store.subscribe(() => this.invalidate()));
    this.cleanup.push(options.view.subscribe(() => this.invalidate()));
    this.cleanup.push(onThemeChange(() => this.invalidate()));
    this.cleanup.push(onCanvasRestored(this.canvas, () => this.invalidate()));
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => {
      this.canvas.addEventListener(type, listener);
      this.cleanup.push(() => this.canvas.removeEventListener(type, listener));
    };
    this.text = new TextEditor(
      {
        canvas: this.canvas,
        layerToScreen: (t, lx, ly) => this.toScreen(t, lx, ly),
        screenToLayer: (t, point) => this.fromScreen(t, point),
        invalidate: () => this.invalidate(),
      },
      {
        store: options.store,
        view: options.view,
        readOnly: options.readOnly,
        onError: options.onError,
        pause: options.pause,
        fonts: options.fonts ?? (() => null),
        onChange: options.onTextEditChange,
      },
    );
    this.layout = new LayoutLayer({
      canvas: this.canvas,
      store: options.store,
      view: options.view,
      sequence: () => this.sequence,
      picture: () => this.picture(),
      share: (clip) => this.share(clip) ?? undefined,
      readOnly: options.readOnly,
      onError: options.onError,
      pause: options.pause,
      invalidate: () => this.invalidate(),
    });
    this.camera = new CameraHandles({
      canvas: this.canvas,
      store: options.store,
      view: options.view,
      sequence: () => this.sequence,
      picture: () => this.picture(),
      onError: options.onError,
      pause: options.pause,
      invalidate: () => this.invalidate(),
    });
    this.cleanup.push(rulersSetting.subscribe(() => this.invalidate()));
    on("pointerdown", (e) => this.onDown(e));
    on("pointermove", (e) => this.onMove(e));
    on("pointerup", () => this.onUp());
    on("pointercancel", () => this.cancel());
    // A double-click on a text in the picture starts typing into it (S4.4).
    on("dblclick", (e) => {
      if (this.text.active || this.picking || this.options.readOnly()) return;
      const clip = this.text.textAt(this.local(e));
      if (!clip) return;
      e.preventDefault();
      this.cancel();
      const problem = this.text.start(clip, this.local(e));
      if (problem) this.options.onError(problem);
    });
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        !(
          this.drag ||
          this.maskDrag ||
          this.pathDrag ||
          this.picking ||
          this.layout.dragging ||
          this.camera.dragging
        )
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (
        this.picking &&
        !this.camera.dragging &&
        !this.drag &&
        !this.maskDrag &&
        !this.pathDrag &&
        !this.layout.dragging
      ) {
        this.picking = false;
        this.options.onPickCancel?.();
        this.invalidate();
        return;
      }
      this.cancel();
    };
    addEventListener("keydown", escape, true);
    this.cleanup.push(() => removeEventListener("keydown", escape, true));
    this.resize();
    const loop = () => {
      this.frameId = requestAnimationFrame(loop);
      if (!this.dirty) return;
      this.dirty = false;
      this.draw();
    };
    this.frameId = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.frameId);
    this.cancel();
    this.text.destroy();
    for (const fn of this.cleanup) fn();
    this.canvas.remove();
  }

  invalidate(): void {
    this.dirty = true;
  }

  // --- geometry ---

  private resize(): void {
    // Device pixels per CSS pixel of the canvas, the interface scale's zoom included: the same
    // ratio the picture's canvas has (its size comes from its device-pixel box).
    this.dpr = (devicePixelRatio || 1) * cssZoom(this.canvas);
    this.width = this.host.clientWidth;
    this.height = this.host.clientHeight;
    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.invalidate();
  }

  /**
   * Refuses a drag of numbers that follow expressions (S7.6): it would set a value of their own
   * that is not the one on screen. Said once the pointer moves, so a click only selects.
   */
  private refuse(e: PointerEvent, point: Point, clips: string[], type: string, fields: string[]) {
    const all = this.sequence?.tracks.flatMap((track) => track.clips) ?? [];
    if (
      !clips.some((id) =>
        followsExpression(
          all.find((c) => c.id === id),
          type,
          fields,
        ),
      )
    )
      return false;
    e.stopPropagation();
    e.preventDefault();
    this.refused = point;
    this.invalidate();
    return true;
  }

  private get sequence(): Sequence | undefined {
    const id = this.options.view.get().sequence;
    const project = this.options.store.project;
    return project.sequences.find((s) => s.id === id) ?? project.sequences[0];
  }

  /** The picture's rectangle in CSS pixels (top-left origin), as the renderer draws it. */
  picture(): { x: number; y: number; width: number; height: number } | null {
    const sequence = this.sequence;
    if (!sequence) return null;
    const device = {
      width: Math.round(this.width * this.dpr),
      height: Math.round(this.height * this.dpr),
    };
    const r = viewRect(sequence, device, this.options.viewer());
    return {
      x: r.x / this.dpr,
      y: (device.height - r.y - r.height) / this.dpr,
      width: r.width / this.dpr,
      height: r.height / this.dpr,
    };
  }

  /** Layers showing at the playhead, bottom first. */
  /**
   * The clips in the picture that can be grabbed and moved. Captions are left out: they have no
   * transform of their own (the Captions tab places them), so they get no handles, and a click
   * on one in the picture neither selects nor drags it.
   */
  private layers(): FrameLayer[] {
    const sequence = this.sequence;
    if (!sequence) return [];
    const captions = new Set(sequence.tracks.filter(isCaptionTrack).map((t) => t.id));
    const graph = evaluateSequence(this.options.store.project, sequence.id);
    return frameAt(graph, this.options.view.get().playhead).layers.filter(
      (l) => !captions.has(l.track),
    );
  }

  /** A point of the layer (fractions from its centre, before mirroring) on screen. */
  private toScreen(t: LayerTransform, lx: number, ly: number): Point | null {
    const p = this.picture();
    if (!p) return null;
    // The layer's matrix (core `placedMatrix`, as the compositor places it) mirrors first: give it
    // the mirrored point so the point itself comes out.
    const [x, y] = applyMatrix(
      placedMatrix(t, p.width, p.height),
      lx * p.width * (t.flipX ? -1 : 1),
      ly * p.height * (t.flipY ? -1 : 1),
    );
    return { x: p.x + x, y: p.y + y };
  }

  /** The inverse of `toScreen`: a screen point as a point of the layer. */
  private fromScreen(t: LayerTransform, point: Point): Point | null {
    const p = this.picture();
    if (!p) return null;
    const inverse = invertMatrix(placedMatrix(t, p.width, p.height));
    if (!inverse) return null;
    const [x, y] = applyMatrix(inverse, point.x - p.x, point.y - p.y);
    return {
      x: (x / p.width) * (t.flipX ? -1 : 1),
      y: (y / p.height) * (t.flipY ? -1 : 1),
    };
  }

  /**
   * A point of the clip's visible box on screen: (x, y) from -0.5 (left, top) to 0.5, over its
   * layer less the crop. The crop is cut from the picture, so a mirrored clip loses its left
   * crop on the right.
   */
  private boxPoint(t: LayerTransform, x: number, y: number): Point | null {
    const span = (low: number, high: number, flip: boolean, at: number) => {
      const [a, b] = flip ? [high - 0.5, 0.5 - low] : [low - 0.5, 0.5 - high];
      return a + (b - a) * (at + 0.5);
    };
    return this.toScreen(
      t,
      span(t.cropLeft, t.cropRight, t.flipX, x),
      span(t.cropTop, t.cropBottom, t.flipY, y),
    );
  }

  /** The clip's outline. */
  private corners(t: LayerTransform): Point[] {
    return (
      [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ] as const
    )
      .map(([x, y]) => this.boxPoint(t, x, y))
      .filter((p): p is Point => p !== null);
  }

  private handles(t: LayerTransform): { handle: Handle; at: Point }[] {
    const list: [Handle, number, number][] = [
      ["scale-nw", -0.5, -0.5],
      ["scale-n", 0, -0.5],
      ["scale-ne", 0.5, -0.5],
      ["scale-e", 0.5, 0],
      ["scale-se", 0.5, 0.5],
      ["scale-s", 0, 0.5],
      ["scale-sw", -0.5, 0.5],
      ["scale-w", -0.5, 0],
    ];
    const out = list
      .map(([handle, x, y]) => ({ handle, at: this.boxPoint(t, x, y) }))
      .filter((h): h is { handle: Handle; at: Point } => h.at !== null);
    // The rotate handle sits above the top edge, along the clip's own up.
    const top = this.boxPoint(t, 0, -0.5);
    const centre = this.boxPoint(t, 0, 0);
    if (top && centre) {
      const dx = top.x - centre.x;
      const dy = top.y - centre.y;
      const length = Math.hypot(dx, dy) || 1;
      out.push({
        handle: "rotate",
        at: { x: top.x + (dx / length) * ROTATE_OFFSET, y: top.y + (dy / length) * ROTATE_OFFSET },
      });
    }
    return out;
  }

  private static inside(point: Point, quad: Point[]): boolean {
    let inside = false;
    for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
      const a = quad[i] as Point;
      const b = quad[j] as Point;
      if (
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
      )
        inside = !inside;
    }
    return inside;
  }

  /** The motion path of the one selected clip, when its position moves as a pair (S5.4). */
  private motionPath(selected: FrameLayer[]): MotionPath | null {
    const sequence = this.sequence;
    const only = selected.length === 1 ? selected[0] : undefined;
    return sequence && only
      ? motionPathOf(sequence, only.clip, (clip) =>
          outerAt(sequence, clip, this.options.view.get().playhead),
        )
      : null;
  }

  private local(e: { clientX: number; clientY: number }): Point {
    return localPoint(this.canvas, e);
  }

  // --- pointer ---

  private selectedLayers(layers = this.layers()): FrameLayer[] {
    if (this.options.view.get().source) return [];
    const selected = new Set(this.options.view.get().selection);
    return layers.filter((l) => selected.has(l.clip));
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0 || this.options.readOnly()) return;
    // A source preview shows a library item, not the sequence's clips: nothing to grab.
    if (this.options.view.get().source) return;
    const point = this.local(e);
    if (this.picking) {
      const p = this.picture();
      if (!p) return;
      const at = { x: (point.x - p.x) / p.width, y: (point.y - p.y) / p.height };
      if (at.x < 0 || at.x > 1 || at.y < 0 || at.y > 1) return; // not on the picture
      e.stopPropagation();
      e.preventDefault();
      this.picking = false;
      this.invalidate();
      this.options.onPick?.(at);
      return;
    }
    // A press on a ruler or a guide makes or moves a guide (S5.5).
    if (this.layout.pointerDown(e, point)) return;
    // While a text is being edited, a press on it places the caret; elsewhere it ends the edit.
    if (this.text.active && this.text.pointerDown(e, point)) return;
    if (this.startNullDrag(e, point)) return;
    if (this.camera.pointerDown(e, point)) return;
    const layers = this.layers();
    let selected = this.selectedLayers(layers);
    if (this.startPathDrag(e, point, selected)) return;
    if (selected.length === 1 && selected[0] && this.startMaskDrag(e, point, selected[0])) return;
    let handle: Handle | null = null;
    if (selected.length === 1 && selected[0]) {
      const near = this.handles(selected[0].transform).find(
        (h) => Math.hypot(h.at.x - point.x, h.at.y - point.y) <= HIT,
      );
      if (near) handle = near.handle;
    }
    if (!handle && selected.some((l) => ViewerOverlay.inside(point, this.corners(l.transform))))
      handle = "move";
    if (!handle) {
      // A click on another clip in the picture selects it (the topmost), and can drag it.
      const hit = [...layers]
        .reverse()
        .find((l) => ViewerOverlay.inside(point, this.corners(l.transform)));
      if (!hit) return; // empty space: let the viewer pan
      this.options.view.set({ selection: [hit.clip] });
      selected = [hit];
      handle = "move";
    }
    e.stopPropagation();
    e.preventDefault();
    const primary = selected[selected.length - 1];
    if (!primary) return;
    const field = handle === "move" ? "position" : handle === "rotate" ? "rotation" : "scale";
    if (
      this.refuse(
        e,
        point,
        selected.map((l) => l.clip),
        "transform",
        [field],
      )
    )
      return;
    let gesture: Gesture;
    try {
      gesture = this.options.store.beginGesture(`viewer:${handle}`, "component.setMany");
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.options.view.get().playing) this.options.pause();
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      handle,
      start: point,
      gesture,
      clips: selected.map((l) => l.clip),
      from: selected.map((l) => l.transform),
      anchor:
        this.toScreen(primary.transform, primary.transform.anchorX, primary.transform.anchorY) ??
        point,
      payload: null,
    };
    // What the move snaps to is worked out from where everything is before it starts.
    if (handle === "move") this.layout.beginMove(this.drag.clips);
    else if (handle.startsWith("scale-")) this.layout.beginScale(primary.clip);
  }

  /** The nulls at the playhead (S7.3) and where their handles sit on screen. */
  private nullHandles(): { clip: string; transform: LayerTransform; at: Point }[] {
    const sequence = this.sequence;
    if (!sequence || this.options.view.get().source) return [];
    return nullsAt(sequence, this.options.view.get().playhead).flatMap((n) => {
      const at = this.toScreen(n.transform, n.transform.anchorX, n.transform.anchorY);
      return at ? [{ clip: n.clip, transform: n.transform, at }] : [];
    });
  }

  /** Starts dragging a null's handle under `point`, selecting it (S7.3): one undo step. */
  private startNullDrag(e: PointerEvent, point: Point): boolean {
    const hit = this.nullHandles()
      .reverse()
      .find((n) => Math.hypot(n.at.x - point.x, n.at.y - point.y) <= NULL_RADIUS + 3);
    if (!hit) return false;
    if (this.refuse(e, point, [hit.clip], "transform", ["position"])) {
      this.options.view.set({ selection: [hit.clip] });
      return true;
    }
    let gesture: Gesture;
    try {
      gesture = this.options.store.beginGesture("viewer:null", "component.setMany");
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
      return true;
    }
    e.stopPropagation();
    e.preventDefault();
    if (!this.options.view.get().selection.includes(hit.clip))
      this.options.view.set({ selection: [hit.clip] });
    if (this.options.view.get().playing) this.options.pause();
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      handle: "move",
      start: point,
      gesture,
      clips: [hit.clip],
      from: [hit.transform],
      anchor: hit.at,
      payload: null,
      free: true,
    };
    return true;
  }

  /** Each null's handle: a ring with a cross, filled when the null is selected. */
  private drawNulls(ctx: CanvasRenderingContext2D, c: (typeof colors)[keyof typeof colors]): void {
    const selection = new Set(this.options.view.get().selection);
    for (const { clip, at } of this.nullHandles()) {
      const on = selection.has(clip);
      ctx.beginPath();
      ctx.arc(at.x, at.y, NULL_RADIUS, 0, Math.PI * 2);
      if (on) {
        ctx.fillStyle = c.selection;
        ctx.globalAlpha = 0.35;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(at.x - NULL_RADIUS - 4, at.y);
      ctx.lineTo(at.x + NULL_RADIUS + 4, at.y);
      ctx.moveTo(at.x, at.y - NULL_RADIUS - 4);
      ctx.lineTo(at.x, at.y + NULL_RADIUS + 4);
      ctx.stroke();
    }
  }

  /** Test hook: where the handle of null `clip` is, in page pixels, or null. */
  nullHandlePoint(clip: string): Point | null {
    const hit = this.nullHandles().find((n) => n.clip === clip);
    return hit ? windowPoint(this.canvas, hit.at.x, hit.at.y) : null;
  }

  /** Test hook: where a handle of the selected camera is, in page pixels, or null. */
  cameraHandlePoint(handle: "pan" | "zoom" | "turn"): Point | null {
    const at = this.camera.handlePoint(handle);
    return at ? windowPoint(this.canvas, at.x, at.y) : null;
  }

  /** Starts dragging a motion path's tangent handle under `point`, if there is one (S5.4). */
  private startPathDrag(e: PointerEvent, point: Point, selected: FrameLayer[]): boolean {
    const path = this.motionPath(selected);
    const p = this.picture();
    const hit = path && p ? tangentAt(path, p, point, HIT) : null;
    if (!path || !hit) return false;
    let gesture: Gesture;
    try {
      gesture = this.options.store.beginGesture("viewer:path", "keyframe.set");
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
      return true;
    }
    e.stopPropagation();
    e.preventDefault();
    if (this.options.view.get().playing) this.options.pause();
    this.canvas.setPointerCapture(e.pointerId);
    this.pathDrag = { hit, path, gesture, payload: null };
    return true;
  }

  private onMove(e: PointerEvent): void {
    const point = this.local(e);
    if (this.refused) {
      if (Math.hypot(point.x - this.refused.x, point.y - this.refused.y) < 4) return;
      this.refused = null;
      this.options.onError(t("links.error.drag"));
      return;
    }
    if (this.layout.pointerMove(e, point)) return;
    if (this.camera.pointerMove(e, point)) return;
    if (this.text.active && this.text.pointerMove(point)) return;
    if (this.maskDrag) {
      this.moveMask(e, point, this.maskDrag);
      return;
    }
    const pathDrag = this.pathDrag;
    if (pathDrag) {
      const p = this.picture();
      const payload = p && tangentPayload(pathDrag.path, pathDrag.hit, point, p, e.altKey);
      if (payload && pathDrag.gesture.preview(payload).ok) pathDrag.payload = payload;
      this.invalidate();
      return;
    }
    const drag = this.drag;
    if (!drag) {
      this.hover(point);
      return;
    }
    const p = this.picture();
    if (!p) return;
    const primary = drag.from[drag.from.length - 1];
    if (!primary) return;
    this.guides = { x: [], y: [] };
    let payload: Record<string, unknown>;
    if (drag.handle === "move") {
      let dx = (point.x - drag.start.x) / p.width;
      let dy = (point.y - drag.start.y) / p.height;
      if (!e.altKey && !drag.free) {
        // Snap the moved clips' box (edges and centre) to the frame, the guides and the other
        // clips' edges and centres (S5.5).
        const snapped = this.layout.snapMove(dx, dy);
        dx = snapped.dx;
        dy = snapped.dy;
        this.guides = snapped.lines;
      }
      payload = {
        clips: drag.clips,
        component: "transform",
        // Animated fields take the value into the key at the playhead (all of them in record mode).
        time: this.options.view.get().playhead,
        ...this.recording(),
        field: "position",
        // A parented clip (S7.3) moves in its parent's frame: the screen move taken back
        // through its parents.
        values: drag.from.map((t) => {
          const [lx, ly] = parentDelta(t, dx * p.width, dy * p.height);
          return [t.x + lx / p.width, t.y + ly / p.height];
        }),
      };
    } else if (drag.handle === "rotate") {
      const angle = (q: Point) => Math.atan2(q.y - drag.anchor.y, q.x - drag.anchor.x);
      let delta = ((angle(point) - angle(drag.start)) * 180) / Math.PI;
      let next = primary.rotation + delta;
      if (e.shiftKey) next = Math.round(next / 15) * 15;
      delta = next - primary.rotation;
      payload = {
        clips: drag.clips,
        component: "transform",
        // Animated fields take the value into the key at the playhead (all of them in record mode).
        time: this.options.view.get().playhead,
        ...this.recording(),
        field: "rotation",
        // Under a mirroring parent (S7.3) a turn on screen is the other way round in its frame.
        values: drag.from.map((t) => Math.round((t.rotation + delta * parentTurn(t)) * 10) / 10),
      };
    } else {
      // Scale in the clip's own axes: corners scale both (keeping the ratio), edges one.
      const a = (primary.rotation * Math.PI) / 180;
      const local = (q: Point) => {
        // Back through the parents and cameras around it first.
        const [x, y] = parentDelta(primary, q.x - drag.anchor.x, q.y - drag.anchor.y);
        return { x: Math.cos(a) * x + Math.sin(a) * y, y: -Math.sin(a) * x + Math.cos(a) * y };
      };
      const s = local(drag.start);
      const n = local(point);
      const outer = outerOf(primary);
      // A handle less than a pixel from the anchor cannot scale.
      const least = outer ? 1 / Math.max(1e-6, Math.hypot(outer[0], outer[3])) : 1;
      const ratio = (from: number, to: number) => (Math.abs(from) < least ? 1 : to / from);
      const side = drag.handle.slice(6);
      let fx = side.includes("e") || side.includes("w") ? ratio(s.x, n.x) : 1;
      let fy = side.includes("n") || side.includes("s") ? ratio(s.y, n.y) : 1;
      if (side.length === 2) {
        const f = Math.max(Math.abs(fx), Math.abs(fy));
        fx = f;
        fy = f;
      }
      // Snap the dragged sides to the frame, the guides and the other clips (S5.5), while the
      // clip's axes are the frame's (turned by a multiple of 180°: its box scales about the
      // anchor along the frame's axes). Corners keep the ratio: the nearer side wins.
      let snapped = false;
      const turn = ((primary.rotation % 360) + 360) % 360;
      // A frame that a parent or a camera turns or mirrors does not snap either.
      const upright =
        !outer || (Math.abs(outer[1]) + Math.abs(outer[3]) < 1e-9 && outer[0] > 0 && outer[4] > 0);
      if (!e.altKey && upright && (turn === 0 || turn === 180)) {
        const flip = turn === 180;
        const sides = {
          x: side.includes("e")
            ? flip
              ? ("left" as const)
              : ("right" as const)
            : side.includes("w")
              ? flip
                ? ("right" as const)
                : ("left" as const)
              : null,
          y: side.includes("s")
            ? flip
              ? ("top" as const)
              : ("bottom" as const)
            : side.includes("n")
              ? flip
                ? ("bottom" as const)
                : ("top" as const)
              : null,
        };
        const snap = this.layout.snapScale(drag.anchor, sides, { x: fx, y: fy });
        const pick =
          snap.x && snap.y
            ? snap.x.pixels <= snap.y.pixels
              ? "x"
              : "y"
            : snap.x
              ? "x"
              : snap.y
                ? "y"
                : null;
        if (pick) {
          const f = (pick === "x" ? snap.x : snap.y)?.factor ?? 1;
          if (side.length === 2) {
            fx = f;
            fy = f;
          } else if (pick === "x") fx = f;
          else fy = f;
          snapped = true;
          this.guides = {
            x: pick === "x" ? snap.lines.x : [],
            y: pick === "y" ? snap.lines.y : [],
          };
        }
      }
      const clampScale = (v: number) => Math.min(20, Math.max(0.01, Math.abs(v)));
      // Rounded to a thousandth, unless snapped: the snapped side lands exactly on its target.
      const tidy = (v: number) =>
        snapped ? clampScale(v) : Math.round(clampScale(v) * 1000) / 1000;
      payload = {
        clips: drag.clips,
        component: "transform",
        // Animated fields take the value into the key at the playhead (all of them in record mode).
        time: this.options.view.get().playhead,
        ...this.recording(),
        field: "scale",
        values: drag.from.map((t) => [tidy(t.scaleX * fx), tidy(t.scaleY * fy)]),
      };
    }
    if (drag.gesture.preview(payload).ok) drag.payload = payload;
    this.invalidate();
  }

  /** Record mode (S5.2): handle drags key every field they change at the playhead. */
  private recording(): { record?: true } {
    return this.options.view.get().record ? { record: true } : {};
  }

  private onUp(): void {
    this.refused = null;
    if (this.layout.pointerUp()) return;
    if (this.camera.pointerUp()) return;
    if (this.text.active && this.text.pointerUp()) return;
    const turning = this.pathDrag;
    this.pathDrag = null;
    if (turning) {
      if (turning.payload === null) turning.gesture.cancel();
      else {
        const result = turning.gesture.commit(turning.payload);
        if (!result.ok) this.options.onError(result.error.message);
      }
      this.invalidate();
      return;
    }
    const masking = this.maskDrag;
    this.maskDrag = null;
    if (masking) {
      if (masking.payload === null) masking.gesture.cancel();
      else {
        const result = masking.gesture.commit(masking.payload);
        if (!result.ok) this.options.onError(result.error.message);
      }
      this.invalidate();
      return;
    }
    const drag = this.drag;
    this.drag = null;
    this.guides = { x: [], y: [] };
    this.layout.endMove();
    if (!drag) return;
    if (drag.payload === null) drag.gesture.cancel();
    else {
      const result = drag.gesture.commit(drag.payload);
      if (!result.ok) this.options.onError(result.error.message);
    }
    this.invalidate();
  }

  /** Puts the clips back as they were before the drag. */
  cancel(): void {
    this.layout.cancel();
    this.camera.cancel();
    this.pathDrag?.gesture.cancel();
    this.pathDrag = null;
    this.maskDrag?.gesture.cancel();
    this.maskDrag = null;
    const drag = this.drag;
    this.drag = null;
    this.guides = { x: [], y: [] };
    drag?.gesture.cancel();
    this.invalidate();
  }

  private hover(point: Point): void {
    if (this.picking) {
      this.canvas.style.cursor = "crosshair";
      return;
    }
    const layoutCursor = this.layout.cursor(point);
    if (layoutCursor) {
      this.canvas.style.cursor = layoutCursor;
      return;
    }
    const cameraCursor = this.camera.cursor(point);
    if (cameraCursor) {
      this.canvas.style.cursor = cameraCursor;
      return;
    }
    const selected = this.selectedLayers();
    let cursor = "";
    const frame = selected.length === 1 && selected[0] ? this.maskFrame(selected[0]) : null;
    if (frame && this.maskHandleNear(frame, point)) {
      this.canvas.style.cursor = "pointer";
      return;
    }
    if (selected.length === 1 && selected[0]) {
      const near = this.handles(selected[0].transform).find(
        (h) => Math.hypot(h.at.x - point.x, h.at.y - point.y) <= HIT,
      );
      if (near) cursor = near.handle === "rotate" ? "grab" : "crosshair";
    }
    if (!cursor && selected.some((l) => ViewerOverlay.inside(point, this.corners(l.transform))))
      cursor = "move";
    this.canvas.style.cursor = cursor;
  }

  // --- drawing ---

  private draw(): void {
    const { ctx, dpr } = this;
    const c = colors[resolvedTheme()];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const p = this.picture();
    if (!p) return;

    if (this.thirds) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const f of [1 / 3, 2 / 3]) {
        const x = Math.round(p.x + p.width * f) + 0.5;
        const y = Math.round(p.y + p.height * f) + 0.5;
        ctx.moveTo(x, p.y);
        ctx.lineTo(x, p.y + p.height);
        ctx.moveTo(p.x, y);
        ctx.lineTo(p.x + p.width, y);
      }
      ctx.stroke();
    }
    if (this.safeArea) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
      ctx.setLineDash([4, 4]);
      for (const share of [0.9, 0.8]) {
        const w = p.width * share;
        const h = p.height * share;
        ctx.strokeRect(
          Math.round(p.x + (p.width - w) / 2) + 0.5,
          Math.round(p.y + (p.height - h) / 2) + 0.5,
          Math.round(w),
          Math.round(h),
        );
      }
      ctx.setLineDash([]);
    }

    const area = { width: this.width, height: this.height };
    this.layout.drawGuides(ctx, c, p, area);

    // Nulls (S7.3): a handle each, under the clips' handles.
    if (!this.text.active) {
      this.drawNulls(ctx, c);
      this.camera.draw(ctx, c);
    }
    // While a text is being edited, its caret and selection replace the clips' handles.
    const selected = this.text.active ? [] : this.selectedLayers();
    this.text.draw(ctx, c);
    for (const layer of selected) {
      const quad = this.corners(layer.transform);
      if (quad.length < 4) continue;
      ctx.beginPath();
      quad.forEach((q, i) => (i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y)));
      ctx.closePath();
      ctx.lineWidth = 3;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
    }
    // The motion path under the handles (S5.4).
    const path = this.motionPath(selected);
    if (path) drawMotionPath(ctx, path, p, c, this.options.view.get().playhead);
    if (selected.length === 1 && selected[0]) {
      const t = selected[0].transform;
      const handles = this.handles(t);
      const top = this.boxPoint(t, 0, -0.5);
      const rotate = handles.find((h) => h.handle === "rotate");
      if (top && rotate) {
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(rotate.at.x, rotate.at.y);
        ctx.strokeStyle = c.selection;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      for (const { handle, at } of handles) {
        ctx.beginPath();
        if (handle === "rotate") ctx.arc(at.x, at.y, HANDLE / 2 + 1, 0, Math.PI * 2);
        else ctx.rect(at.x - HANDLE / 2, at.y - HANDLE / 2, HANDLE, HANDLE);
        ctx.fillStyle = c.selection;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = c.selectionEdge;
        ctx.stroke();
      }
      // The anchor: a small cross.
      const anchor = this.toScreen(t, t.anchorX, t.anchorY);
      if (anchor) {
        ctx.beginPath();
        ctx.moveTo(anchor.x - 5, anchor.y);
        ctx.lineTo(anchor.x + 5, anchor.y);
        ctx.moveTo(anchor.x, anchor.y - 5);
        ctx.lineTo(anchor.x, anchor.y + 5);
        ctx.strokeStyle = c.selection;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    if (selected.length === 1 && selected[0]) {
      const frame = this.maskFrame(selected[0]);
      if (frame) this.drawMask(frame, c);
    }

    // Snapping guides while moving.
    ctx.strokeStyle = c.selection;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (const x of this.guides.x) {
      ctx.moveTo(Math.round(x) + 0.5, p.y);
      ctx.lineTo(Math.round(x) + 0.5, p.y + p.height);
    }
    for (const y of this.guides.y) {
      ctx.moveTo(p.x, Math.round(y) + 0.5);
      ctx.lineTo(p.x + p.width, Math.round(y) + 0.5);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // The rulers go over everything (S5.5).
    this.layout.drawRulers(ctx, c, p, area);
  }

  // --- masks ---

  /** How the selected clip's mask sits on screen, or null when it has none. */
  private maskFrame(layer: FrameLayer): MaskFrame | null {
    const mask = layer.transform.mask;
    const sequence = this.sequence;
    if (!mask || !sequence) return null;
    const t = layer.transform;
    // The share of the frame the clip's fitted picture covers, as the uploader works it out.
    const media = this.options.store.project.media.find((m) => m.id === layer.media)?.video;
    const turned = media && media.rotation % 180 !== 0;
    const box = media
      ? pictureBox(
          fitUvScale(
            {
              width: turned ? media.height : media.width,
              height: turned ? media.width : media.height,
            },
            sequence,
            t.fit,
          ),
        )
      : ([1, 1] as const);
    const size: [number, number] = [box[0] * sequence.width, box[1] * sequence.height];
    const flipX = t.flipX ? -1 : 1;
    const flipY = t.flipY ? -1 : 1;
    const toScreen = (x: number, y: number) =>
      this.toScreen(
        t,
        (0.5 - 0.5 * box[0] + (x / size[0]) * box[0] - 0.5) * flipX,
        (0.5 - 0.5 * box[1] + (y / size[1]) * box[1] - 0.5) * flipY,
      );
    const fromScreen = (point: Point): Point | null => {
      const l = this.fromScreen(t, point);
      if (!l) return null;
      const lx = l.x * flipX + 0.5;
      const ly = l.y * flipY + 0.5;
      return {
        x: ((lx - (0.5 - 0.5 * box[0])) / box[0]) * size[0],
        y: ((ly - (0.5 - 0.5 * box[1])) / box[1]) * size[1],
      };
    };
    return { layer, mask, toScreen, fromScreen, size };
  }

  /** A point in the mask's own axes (picture pixels from its centre) on screen. */
  private maskPoint(frame: MaskFrame, u: number, v: number): Point | null {
    const { mask, size } = frame;
    const a = (mask.rotation * Math.PI) / 180;
    return frame.toScreen(
      (0.5 + mask.x) * size[0] + Math.cos(a) * u - Math.sin(a) * v,
      (0.5 + mask.y) * size[1] + Math.sin(a) * u + Math.cos(a) * v,
    );
  }

  private maskHandles(frame: MaskFrame): { handle: MaskHandle; at: Point }[] {
    const { mask, size } = frame;
    const hx = (mask.width * size[0]) / 2;
    const hy = (mask.height * size[1]) / 2;
    const box = MASK_BOX_SHAPES.includes(mask.shape);
    const list: [MaskHandle, number, number][] = [["mask-move", 0, 0]];
    if (box) list.push(["mask-width", hx, 0], ["mask-size", hx, hy]);
    // A text mask's height handle sets its letter size.
    if (box || mask.shape === "mirror" || mask.shape === "text") list.push(["mask-height", 0, hy]);
    if (mask.shape === "circle") {
      // Both handles set the radius, so the circle stays round; turning it changes nothing.
      const r = circleRadius(mask, size);
      list.push(["mask-width", r, 0], ["mask-height", 0, r]);
      return list
        .map(([handle, u, v]) => ({ handle, at: this.maskPoint(frame, u, v) }))
        .filter((h): h is { handle: MaskHandle; at: Point } => h.at !== null);
    }
    const out = list
      .map(([handle, u, v]) => ({ handle, at: this.maskPoint(frame, u, v) }))
      .filter((h): h is { handle: MaskHandle; at: Point } => h.at !== null);
    // The turning handle sits beyond the top edge (or the line), along the mask's own up.
    const centre = this.maskPoint(frame, 0, 0);
    const top = this.maskPoint(frame, 0, mask.shape === "linear" ? -1 : -hy);
    if (centre && top) {
      const dx = top.x - centre.x;
      const dy = top.y - centre.y;
      const length = Math.hypot(dx, dy) || 1;
      const reach = mask.shape === "linear" ? ROTATE_OFFSET * 1.5 : length + ROTATE_OFFSET;
      out.push({
        handle: "mask-rotate",
        at: { x: centre.x + (dx / length) * reach, y: centre.y + (dy / length) * reach },
      });
    }
    return out;
  }

  private maskHandleNear(frame: MaskFrame, point: Point): MaskHandle | null {
    return (
      this.maskHandles(frame).find((h) => Math.hypot(h.at.x - point.x, h.at.y - point.y) <= HIT)
        ?.handle ?? null
    );
  }

  /** Starts a mask drag when the press is on one of its handles. */
  private startMaskDrag(e: PointerEvent, point: Point, layer: FrameLayer): boolean {
    const frame = this.maskFrame(layer);
    const handle = frame && this.maskHandleNear(frame, point);
    const start = handle && frame?.fromScreen(point);
    if (!frame || !handle || !start) return false;
    const field =
      handle === "mask-move" ? "position" : handle === "mask-rotate" ? "rotation" : "size";
    if (this.refuse(e, point, [layer.clip], "mask", [field])) return true;
    e.stopPropagation();
    e.preventDefault();
    let gesture: Gesture;
    try {
      gesture = this.options.store.beginGesture(`viewer:${handle}`, "component.setMany");
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
      return true;
    }
    if (this.options.view.get().playing) this.options.pause();
    this.canvas.setPointerCapture(e.pointerId);
    this.maskDrag = { handle, clip: layer.clip, from: frame.mask, start, gesture, payload: null };
    return true;
  }

  private moveMask(e: PointerEvent, point: Point, drag: MaskDrag): void {
    const layer = this.selectedLayers().find((l) => l.clip === drag.clip);
    const frame = layer && this.maskFrame(layer);
    const at = frame?.fromScreen(point);
    if (!frame || !at) return;
    const { size } = frame;
    const m = drag.from;
    const round = (v: number) => Math.round(v * 10000) / 10000;
    const cx = (0.5 + m.x) * size[0];
    const cy = (0.5 + m.y) * size[1];
    const a = (m.rotation * Math.PI) / 180;
    const dx = at.x - cx;
    const dy = at.y - cy;
    // The pointer in the mask's own axes.
    const u = Math.cos(a) * dx + Math.sin(a) * dy;
    const v = -Math.sin(a) * dx + Math.cos(a) * dy;
    const extent = (d: number, side: number) =>
      round(Math.min(4, Math.max(0.001, (2 * Math.abs(d)) / side)));
    let field: string;
    let value: unknown;
    if (m.shape === "circle" && drag.handle !== "mask-move" && drag.handle !== "mask-rotate") {
      // The diameter as a share of the shorter side, from the pointer's distance to the centre.
      const d = extent(Math.hypot(u, v), Math.min(size[0], size[1]));
      field = "size";
      value = [d, d];
    } else
      switch (drag.handle) {
        case "mask-move":
          field = "position";
          value = [
            round(m.x + (at.x - drag.start.x) / size[0]),
            round(m.y + (at.y - drag.start.y) / size[1]),
          ];
          break;
        case "mask-width":
          field = "size";
          value = [extent(u, size[0]), m.height];
          break;
        case "mask-height":
          field = "size";
          value = [m.width, extent(v, size[1])];
          break;
        case "mask-size":
          field = "size";
          value = [extent(u, size[0]), extent(v, size[1])];
          break;
        case "mask-rotate": {
          let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
          // Keep turning continuous from where it was (no jump at ±180°).
          angle += 360 * Math.round((m.rotation - angle) / 360);
          if (e.shiftKey) angle = Math.round(angle / 15) * 15;
          field = "rotation";
          value = Math.round(angle * 10) / 10;
          break;
        }
      }
    const payload = {
      clips: [drag.clip],
      component: "mask",
      field,
      value,
      // Animated fields take the value into the key at the playhead (all of them in record mode).
      time: this.options.view.get().playhead,
      ...this.recording(),
    };
    if (drag.gesture.preview(payload).ok) drag.payload = payload;
    this.invalidate();
  }

  private drawMask(frame: MaskFrame, c: { selection: string; selectionEdge: string }): void {
    const { ctx } = this;
    const { mask, size } = frame;
    const hx = (mask.width * size[0]) / 2;
    const hy = (mask.height * size[1]) / 2;
    const long = (size[0] + size[1]) * 2;
    const paths: [number, number][][] = [];
    if (mask.shape === "rectangle") {
      const r = mask.radius * Math.min(hx, hy);
      const path: [number, number][] = [];
      const corners: [number, number, number][] = [
        [hx - r, hy - r, 0],
        [-(hx - r), hy - r, 90],
        [-(hx - r), -(hy - r), 180],
        [hx - r, -(hy - r), 270],
      ];
      for (const [x, y, from] of corners)
        for (let i = 0; i <= 8; i++) {
          const angle = ((from + (i * 90) / 8) * Math.PI) / 180;
          path.push([x + r * Math.cos(angle), y + r * Math.sin(angle)]);
        }
      paths.push(path);
    } else if (mask.shape === "ellipse" || mask.shape === "circle") {
      const r = circleRadius(mask, size);
      const [rx, ry] = mask.shape === "circle" ? [r, r] : [hx, hy];
      paths.push(
        Array.from({ length: 65 }, (_, i) => {
          const angle = (i / 64) * Math.PI * 2;
          return [rx * Math.cos(angle), ry * Math.sin(angle)] as [number, number];
        }),
      );
    } else if (mask.shape === "star" || mask.shape === "polygon") {
      // Corners one straight up on the box's ellipse, inner corners between them.
      const n = mask.points;
      const inner = mask.shape === "star" ? mask.inner : Math.cos(Math.PI / n);
      const path: [number, number][] = [];
      for (let i = 0; i < 2 * n; i++) {
        const angle = (i * Math.PI) / n;
        const r = i % 2 === 0 ? 1 : inner;
        path.push([r * Math.sin(angle) * hx, -r * Math.cos(angle) * hy]);
      }
      paths.push(path);
    } else if (mask.shape === "heart") {
      // The edge found along rays from the centre (the heart's distance is zero there).
      paths.push(
        Array.from({ length: 97 }, (_, i) => {
          const angle = (i / 96) * Math.PI * 2;
          const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
          let lo = 0;
          let hi = 2;
          for (let k = 0; k < 24; k++) {
            const mid = (lo + hi) / 2;
            if (heartDistance(dx * mid, dy * mid) < 0) lo = mid;
            else hi = mid;
          }
          return [dx * lo * hx, dy * lo * hy] as [number, number];
        }),
      );
    } else if (mask.shape === "text") {
      // The words' line, about as wide as they are: an em tall, 0.65 em a character.
      const w = Math.max(1, mask.text.length) * 0.65 * hy;
      paths.push([
        [-w, -hy],
        [w, -hy],
        [w, hy],
        [-w, hy],
      ]);
    } else if (mask.shape === "linear") {
      paths.push([
        [-long, 0],
        [long, 0],
      ]);
    } else {
      paths.push(
        [
          [-long, -hy],
          [long, -hy],
        ],
        [
          [-long, hy],
          [long, hy],
        ],
      );
    }
    ctx.save();
    ctx.setLineDash([5, 4]);
    for (const path of paths) {
      ctx.beginPath();
      path.forEach(([u, v], i) => {
        const at = this.maskPoint(frame, u, v);
        if (!at) return;
        if (i === 0) ctx.moveTo(at.x, at.y);
        else ctx.lineTo(at.x, at.y);
      });
      if (mask.shape !== "linear" && mask.shape !== "mirror") ctx.closePath();
      ctx.lineWidth = 3;
      ctx.strokeStyle = c.selectionEdge;
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
    }
    ctx.restore();
    const handles = this.maskHandles(frame);
    const centre = this.maskPoint(frame, 0, 0);
    const rotate = handles.find((h) => h.handle === "mask-rotate");
    if (centre && rotate) {
      ctx.beginPath();
      ctx.moveTo(centre.x, centre.y);
      ctx.lineTo(rotate.at.x, rotate.at.y);
      ctx.strokeStyle = c.selection;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // Round handles, hollow, so they read apart from the clip's square ones.
    for (const { at } of handles) {
      ctx.beginPath();
      ctx.arc(at.x, at.y, HANDLE / 2 + 1, 0, Math.PI * 2);
      ctx.fillStyle = c.selectionEdge;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = c.selection;
      ctx.stroke();
    }
  }

  /** The share of the frame a text or a shape covers at the playhead; null for other clips. */
  private share(id: string): ContentShare | null {
    const sequence = this.sequence;
    const clip = sequence?.tracks.flatMap((track) => track.clips).find((c) => c.id === id);
    if (!sequence || !clip) return null;
    return isShape(clip)
      ? shapeShare(clip, sequence, this.options.view.get().playhead)
      : this.text.blockShare(id);
  }

  /** Measured shares of the frame for `clips` (S5.5: align by what shows). */
  shares(clips: readonly string[]): Record<string, ContentShare> {
    const out: Record<string, ContentShare> = {};
    for (const clip of clips) {
      const share = this.share(clip);
      if (share) out[clip] = share;
    }
    return out;
  }

  /** Test hook: where a guide is, in page pixels (S5.5). */
  guideAt(id: string): Point | null {
    const at = this.layout.guideScreen(id);
    return at ? windowPoint(this.canvas, at.x, at.y) : null;
  }

  /** Test hook: a point on the viewer (CSS pixels of the canvas from its top left), in page pixels. */
  canvasPointAt(x: number, y: number): Point {
    return windowPoint(this.canvas, x, y);
  }

  /** Test hook: where the picture is on the canvas (CSS pixels). */
  pictureRect(): { x: number; y: number; width: number; height: number } | null {
    return this.picture();
  }

  /** Test hook: where a mask handle of the one selected clip is, in page pixels. */
  maskHandleAt(handle: MaskHandle): Point | null {
    const [layer] = this.selectedLayers();
    const frame = layer && this.maskFrame(layer);
    const found = frame && this.maskHandles(frame).find((h) => h.handle === handle);
    if (!found) return null;
    return windowPoint(this.canvas, found.at.x, found.at.y);
  }

  /** The frame point under a pointer (fractions from the top left), or null off the picture. */
  framePointOf(e: { clientX: number; clientY: number }): Point | null {
    const p = this.picture();
    if (!p) return null;
    const point = this.local(e);
    const at = { x: (point.x - p.x) / p.width, y: (point.y - p.y) / p.height };
    return at.x < 0 || at.x >= 1 || at.y < 0 || at.y >= 1 ? null : at;
  }

  /** Test hook: where the frame point (fractions from the top left) is, in page pixels. */
  framePointAt(x: number, y: number): Point | null {
    const p = this.picture();
    if (!p) return null;
    return windowPoint(this.canvas, p.x + x * p.width, p.y + y * p.height);
  }

  /** Test hook: where a handle of the one selected clip is, in page pixels. */
  /** Dev checks: where a motion path's tangent handle is, in window pixels (S5.4). */
  pathHandleAt(index: number, side: "pathIn" | "pathOut"): Point | null {
    const path = this.motionPath(this.selectedLayers());
    const p = this.picture();
    if (!path || !p) return null;
    const found = tangentHandles(path, p).find((h) => h.hit.index === index && h.hit.side === side);
    return found ? windowPoint(this.canvas, found.at.x, found.at.y) : null;
  }

  handleAt(handle: Handle): Point | null {
    const [layer] = this.selectedLayers();
    if (!layer) return null;
    const found =
      handle === "move"
        ? { at: this.toScreen(layer.transform, 0, 0) }
        : this.handles(layer.transform).find((h) => h.handle === handle);
    if (!found?.at) return null;
    return windowPoint(this.canvas, found.at.x, found.at.y);
  }
}
