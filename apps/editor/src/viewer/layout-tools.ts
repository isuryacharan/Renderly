// Layout tools in the viewer (S5.5): rulers along the viewer's top and left edges, the sequence's
// guides over the picture, and snapping a moved clip to the frame, the guides and the other
// clips' edges and centres.
//
// Everything is measured in CSS pixels of the overlay canvas from the picture's rectangle, so it
// works at every viewer zoom and interface scale (decision 0025: pointer positions come through
// `localPoint`, already in the canvas's own pixels). Clip boxes come from core `clipBox` in frame
// fractions (the same boxes align and distribute use); texts are measured by the text tool.
//
// Dragging from a ruler makes a guide, dragging a guide moves it, and dropping it off the picture
// (or back on a ruler) removes it: each is one store gesture, so one undo step; Escape cancels.

import {
  clipBox,
  type ContentShare,
  drivenClip,
  createId,
  evaluateSequence,
  frameAt,
  isCaptionTrack,
  type Box,
  type Clip,
  type Gesture,
  type ProjectStore,
  type Sequence,
  type SequenceGuide,
  type ViewStore,
} from "@renderly/core";
import { fonts, size, textStyles } from "@renderly/ui/tokens";

type Point = { x: number; y: number };
type Rect = { x: number; y: number; width: number; height: number };
type Colours = {
  selection: string;
  selectionEdge: string;
  surface: string;
  border: string;
  textSecondary: string;
  textTertiary: string;
};

/** CSS pixels within which a moved clip snaps (the overlay's own snapping distance). */
export const SNAP = 6;
/** CSS pixels from a guide within which it can be grabbed. */
const GUIDE_HIT = 4;
const RULER = size.ruler;

/** Where a clip snaps: targets per axis in frame fractions, and the moving box's edges. */
export interface SnapTargets {
  x: number[];
  y: number[];
}

/**
 * The offset (frame fractions) that brings the nearest of `moving`'s points to a target within
 * `threshold` CSS pixels, per axis; and the target it met, if any.
 */
export function snapOffset(
  moving: { x: readonly number[]; y: readonly number[] },
  targets: SnapTargets,
  picture: { width: number; height: number },
  threshold = SNAP,
): { dx: number; dy: number; x: number | null; y: number | null } {
  const best = (points: readonly number[], list: readonly number[], pixels: number) => {
    let found: { d: number; target: number } | null = null;
    for (const at of points)
      for (const target of list) {
        const d = target - at;
        if (Math.abs(d) * pixels > threshold) continue;
        if (!found || Math.abs(d) < Math.abs(found.d)) found = { d, target };
      }
    return found;
  };
  const bx = best(moving.x, targets.x, picture.width);
  const by = best(moving.y, targets.y, picture.height);
  return { dx: bx?.d ?? 0, dy: by?.d ?? 0, x: bx?.target ?? null, y: by?.target ?? null };
}

/**
 * Snaps a scale about `anchor` (frame fractions). A side of `box` (the box at the start of the
 * drag) moves as `anchor + (side - anchor) * factor`, so the factor that puts it on a target is
 * `(target - anchor) / (side - anchor)`. Per axis, for the dragged side (null: that axis does not
 * scale), the factor that brings it to the nearest target within `threshold` CSS pixels, and the
 * target; null when nothing is near, or the side is (nearly) on the anchor.
 */
export function snapScale(
  box: Box,
  anchor: { x: number; y: number },
  sides: { x: "left" | "right" | null; y: "top" | "bottom" | null },
  factor: { x: number; y: number },
  targets: SnapTargets,
  picture: { width: number; height: number },
  threshold = SNAP,
): {
  x: { factor: number; target: number; pixels: number } | null;
  y: { factor: number; target: number; pixels: number } | null;
} {
  const axis = (side: number, at: number, f: number, list: readonly number[], pixels: number) => {
    const span = side - at;
    if (Math.abs(span) * pixels < 1) return null;
    const now = at + span * f;
    let found: { factor: number; target: number; pixels: number } | null = null;
    for (const target of list) {
      const d = Math.abs(target - now) * pixels;
      if (d > threshold || (found && d >= found.pixels)) continue;
      const next = (target - at) / span;
      // A target on the anchor's other side would mirror the clip: not a snap.
      if (next <= 0) continue;
      found = { factor: next, target, pixels: d };
    }
    return found;
  };
  return {
    x: sides.x ? axis(box[sides.x], anchor.x, factor.x, targets.x, picture.width) : null,
    y: sides.y ? axis(box[sides.y], anchor.y, factor.y, targets.y, picture.height) : null,
  };
}

/** Left, centre and right (or top, middle, bottom) of a box. */
export const boxPoints = (box: Box) => ({
  x: [box.left, (box.left + box.right) / 2, box.right],
  y: [box.top, (box.top + box.bottom) / 2, box.bottom],
});

/**
 * Ruler ticks: a labelled step in sequence pixels at least `minLabel` CSS pixels apart, and the
 * minor step between them (a fifth or a half of it, when there is room).
 */
export function rulerSteps(cssPerPixel: number, minLabel = 64): { major: number; minor: number } {
  let major = 1;
  for (let k = 0; k < 12 && major * cssPerPixel < minLabel;) {
    for (const f of [1, 2, 5]) {
      major = f * 10 ** k;
      if (major * cssPerPixel >= minLabel) break;
    }
    if (major * cssPerPixel >= minLabel) break;
    k++;
  }
  const fifth = major / 5;
  const minor = fifth * cssPerPixel >= 6 && Number.isInteger(fifth) ? fifth : major / 2;
  return { major, minor: minor * cssPerPixel >= 6 ? minor : major };
}

const RULERS_KEY = "renderly:rulers:v1";
const rulerListeners = new Set<() => void>();
let rulersShown = (() => {
  try {
    return localStorage.getItem(RULERS_KEY) === "on";
  } catch {
    return false;
  }
})();

/** Whether rulers and guides are shown: this browser's choice, kept across reloads. */
export const rulersSetting = {
  get: (): boolean => rulersShown,
  set(on: boolean): void {
    rulersShown = on;
    try {
      localStorage.setItem(RULERS_KEY, on ? "on" : "off");
    } catch {
      // Storage may be off: the choice lasts this session.
    }
    for (const listener of rulerListeners) listener();
  },
  subscribe(listener: () => void): () => void {
    rulerListeners.add(listener);
    return () => rulerListeners.delete(listener);
  },
};

export interface LayoutHost {
  canvas: HTMLCanvasElement;
  store: ProjectStore;
  view: ViewStore;
  sequence(): Sequence | undefined;
  /** The picture's rectangle in CSS pixels. */
  picture(): Rect | null;
  /** Measured shares of the frame for clips core cannot measure (texts, shapes). */
  share(clip: string): ContentShare | undefined;
  readOnly(): boolean;
  onError(message: string): void;
  pause(): void;
  invalidate(): void;
}

interface GuideDrag {
  gesture: Gesture;
  /** The guide being moved, or null for a new one from a ruler. */
  id: string;
  existing: boolean;
  axis: "x" | "y";
  at: number;
  /** Off the picture: dropping removes it (or makes nothing). */
  off: boolean;
  targets: SnapTargets;
}

export class LayoutLayer {
  /** Rulers and guides are shown (and guides snap). */
  get rulers(): boolean {
    return rulersSetting.get();
  }
  private drag: GuideDrag | null = null;
  /** What a clip move snaps to, from the moment it started. */
  private move: { box: Box | null; targets: SnapTargets } | null = null;

  constructor(private readonly host: LayoutHost) {}

  get dragging(): boolean {
    return this.drag !== null;
  }

  private guides(): readonly SequenceGuide[] {
    return this.host.sequence()?.guides ?? [];
  }

  /** The clips in the picture at the playhead (captions have no place of their own). */
  private visibleClips(sequence: Sequence): Clip[] {
    const captions = new Set(sequence.tracks.filter(isCaptionTrack).map((t) => t.id));
    const graph = evaluateSequence(this.host.store.project, sequence.id);
    const ids = new Set(
      frameAt(graph, this.host.view.get().playhead)
        .layers.filter((l) => !captions.has(l.track))
        .map((l) => l.clip),
    );
    const clips: Clip[] = [];
    for (const track of sequence.tracks)
      for (const clip of track.clips) if (ids.has(clip.id)) clips.push(clip);
    return clips;
  }

  /** A clip's box at the playhead, in frame fractions. */
  box(sequence: Sequence, clip: Clip): Box {
    return clipBox(
      this.host.store.project,
      sequence,
      // As drawn, numbers that follow expressions (S7.6) included.
      drivenClip<Clip>(sequence, clip.id) ?? clip,
      this.host.view.get().playhead,
      this.host.share(clip.id),
    );
  }

  /** The frame's edges and centre, the shown guides, and the edges and centres of other clips. */
  private targets(sequence: Sequence, exclude: ReadonlySet<string>): SnapTargets {
    const targets: SnapTargets = { x: [0, 0.5, 1], y: [0, 0.5, 1] };
    if (this.rulers) for (const guide of sequence.guides) targets[guide.axis].push(guide.at);
    for (const clip of this.visibleClips(sequence)) {
      if (exclude.has(clip.id)) continue;
      const points = boxPoints(this.box(sequence, clip));
      targets.x.push(...points.x);
      targets.y.push(...points.y);
    }
    return targets;
  }

  // --- moving clips ---

  /** A move of these clips starts: what they snap to is worked out now, before any preview. */
  beginMove(clips: readonly string[]): void {
    const sequence = this.host.sequence();
    if (!sequence) return;
    const moving = new Set(clips);
    let box: Box | null = null;
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        if (!moving.has(clip.id)) continue;
        const b = this.box(sequence, clip);
        box = box
          ? {
              left: Math.min(box.left, b.left),
              top: Math.min(box.top, b.top),
              right: Math.max(box.right, b.right),
              bottom: Math.max(box.bottom, b.bottom),
            }
          : b;
      }
    this.move = { box, targets: this.targets(sequence, moving) };
  }

  /** A scale of one clip starts: its box and what its sides snap to, from before any preview. */
  beginScale(clip: string): void {
    const sequence = this.host.sequence();
    const found = sequence?.tracks.flatMap((t) => t.clips).find((c) => c.id === clip);
    if (!sequence || !found) return;
    this.move = {
      box: this.box(sequence, found),
      targets: this.targets(sequence, new Set([clip])),
    };
  }

  /**
   * Snaps a scale of the clip given to `beginScale`, about `anchor` (CSS pixels of the canvas):
   * the dragged sides (in the frame's axes) to the nearest target. Returns the snapped factors
   * (null for an axis that did not snap) and the lines to draw.
   */
  snapScale(
    anchor: Point,
    sides: { x: "left" | "right" | null; y: "top" | "bottom" | null },
    factor: { x: number; y: number },
  ): {
    x: { factor: number; pixels: number } | null;
    y: { factor: number; pixels: number } | null;
    lines: { x: number[]; y: number[] };
  } {
    const p = this.host.picture();
    const box = this.move?.box;
    if (!p || !box || !this.move) return { x: null, y: null, lines: { x: [], y: [] } };
    const at = { x: (anchor.x - p.x) / p.width, y: (anchor.y - p.y) / p.height };
    const snap = snapScale(box, at, sides, factor, this.move.targets, p);
    return {
      x: snap.x,
      y: snap.y,
      lines: {
        x: snap.x ? [p.x + snap.x.target * p.width] : [],
        y: snap.y ? [p.y + snap.y.target * p.height] : [],
      },
    };
  }

  /** The start box of the clip being scaled (frame fractions). */
  get scaleBox(): Box | null {
    return this.move?.box ?? null;
  }

  endMove(): void {
    this.move = null;
  }

  /**
   * Snaps a move of (dx, dy) frame fractions: the moved clips' box (its edges and centre) to the
   * nearest target per axis. Returns the snapped move and the lines to draw (CSS pixels).
   */
  snapMove(
    dx: number,
    dy: number,
  ): { dx: number; dy: number; lines: { x: number[]; y: number[] } } {
    const p = this.host.picture();
    const box = this.move?.box;
    if (!p || !box || !this.move) return { dx, dy, lines: { x: [], y: [] } };
    const moved = {
      left: box.left + dx,
      right: box.right + dx,
      top: box.top + dy,
      bottom: box.bottom + dy,
    };
    const snap = snapOffset(boxPoints(moved), this.move.targets, p);
    return {
      dx: dx + snap.dx,
      dy: dy + snap.dy,
      lines: {
        x: snap.x === null ? [] : [p.x + snap.x * p.width],
        y: snap.y === null ? [] : [p.y + snap.y * p.height],
      },
    };
  }

  // --- guides ---

  /** Which band a point is on: the top ruler makes y guides, the left ruler x guides. */
  private onRuler(point: Point): "x" | "y" | null {
    if (!this.rulers) return null;
    if (point.y < RULER && point.x >= RULER) return "y";
    if (point.x < RULER && point.y >= RULER) return "x";
    return null;
  }

  private guideNear(point: Point, p: Rect): SequenceGuide | null {
    if (!this.rulers) return null;
    let found: { guide: SequenceGuide; d: number } | null = null;
    for (const guide of this.guides()) {
      const d =
        guide.axis === "x"
          ? Math.abs(point.x - (p.x + guide.at * p.width))
          : Math.abs(point.y - (p.y + guide.at * p.height));
      if (d <= GUIDE_HIT && (!found || d < found.d)) found = { guide, d };
    }
    return found?.guide ?? null;
  }

  /** The cursor over a point, when the layout tools have one there. */
  cursor(point: Point): string | null {
    const p = this.host.picture();
    if (!p) return null;
    const ruler = this.onRuler(point);
    if (ruler) return ruler === "x" ? "ew-resize" : "ns-resize";
    const guide = this.guideNear(point, p);
    if (guide) return guide.axis === "x" ? "ew-resize" : "ns-resize";
    return null;
  }

  /** A press on a ruler or a guide starts a guide drag; true when it was taken. */
  pointerDown(e: PointerEvent, point: Point): boolean {
    if (e.button !== 0 || this.host.readOnly()) return false;
    const sequence = this.host.sequence();
    const p = this.host.picture();
    if (!sequence || !p) return false;
    const ruler = this.onRuler(point);
    const guide = ruler ? null : this.guideNear(point, p);
    if (!ruler && !guide) return false;
    e.stopPropagation();
    e.preventDefault();
    let gesture: Gesture;
    try {
      gesture = this.host.store.beginGesture(
        guide ? "viewer:guide" : "viewer:new-guide",
        guide ? "guide.move" : "guide.add",
      );
    } catch (error) {
      this.host.onError(error instanceof Error ? error.message : String(error));
      return true;
    }
    if (this.host.view.get().playing) this.host.pause();
    this.host.canvas.setPointerCapture(e.pointerId);
    const axis = guide ? guide.axis : (ruler as "x" | "y");
    this.drag = {
      gesture,
      id: guide ? guide.id : createId(),
      existing: guide !== null,
      axis,
      at: guide ? guide.at : 0,
      off: !guide,
      targets: this.targets(sequence, new Set()),
    };
    this.pointerMove(e, point);
    return true;
  }

  /** Moves the guide being dragged; true while there is one. */
  pointerMove(e: PointerEvent, point: Point): boolean {
    const drag = this.drag;
    if (!drag) return false;
    const sequence = this.host.sequence();
    const p = this.host.picture();
    if (!sequence || !p) return true;
    const along = drag.axis === "x" ? (point.x - p.x) / p.width : (point.y - p.y) / p.height;
    const onRuler = drag.axis === "x" ? point.x < RULER : point.y < RULER;
    drag.off = onRuler || along < 0 || along > 1;
    let at = Math.min(1, Math.max(0, along));
    if (!e.altKey) {
      const snapped = snapOffset(
        drag.axis === "x" ? { x: [at], y: [] } : { x: [], y: [at] },
        { x: drag.axis === "x" ? drag.targets.x : [], y: drag.axis === "y" ? drag.targets.y : [] },
        p,
      );
      at += drag.axis === "x" ? snapped.dx : snapped.dy;
    }
    // On a whole pixel of the sequence, so the ruler reads it exactly.
    const pixels = drag.axis === "x" ? sequence.width : sequence.height;
    drag.at = Math.min(1, Math.max(0, Math.round(at * pixels) / pixels));
    const payload = drag.existing
      ? { sequence: sequence.id, id: drag.id, at: drag.at }
      : { sequence: sequence.id, id: drag.id, axis: drag.axis, at: drag.at };
    drag.gesture.preview(payload);
    this.host.invalidate();
    return true;
  }

  /** Ends a guide drag: kept where it is, or removed when dropped off the picture. */
  pointerUp(): boolean {
    const drag = this.drag;
    if (!drag) return false;
    this.drag = null;
    const sequence = this.host.sequence();
    if (!sequence) {
      drag.gesture.cancel();
      return true;
    }
    if (drag.off) {
      drag.gesture.cancel();
      if (drag.existing) {
        const result = this.host.store.dispatch({
          type: "guide.remove",
          payload: { sequence: sequence.id, ids: [drag.id] },
        });
        if (!result.ok) this.host.onError(result.error.message);
      }
    } else {
      const payload = drag.existing
        ? { sequence: sequence.id, id: drag.id, at: drag.at }
        : { sequence: sequence.id, id: drag.id, axis: drag.axis, at: drag.at };
      const result = drag.gesture.commit(payload);
      if (!result.ok) this.host.onError(result.error.message);
    }
    this.host.invalidate();
    return true;
  }

  /** Puts a guide back as it was before the drag (Escape). */
  cancel(): void {
    this.drag?.gesture.cancel();
    this.drag = null;
    this.move = null;
    this.host.invalidate();
  }

  // --- drawing ---

  /** The guides, under the clips' outlines. */
  drawGuides(
    ctx: CanvasRenderingContext2D,
    c: Colours,
    p: Rect,
    area: { width: number; height: number },
  ): void {
    if (!this.rulers) return;
    const drag = this.drag;
    ctx.save();
    for (const guide of this.guides()) {
      const removing = drag?.id === guide.id && drag.off;
      const line = (stroke: string, width: number) => {
        ctx.beginPath();
        if (guide.axis === "x") {
          const x = Math.round(p.x + guide.at * p.width) + 0.5;
          ctx.moveTo(x, 0);
          ctx.lineTo(x, area.height);
        } else {
          const y = Math.round(p.y + guide.at * p.height) + 0.5;
          ctx.moveTo(0, y);
          ctx.lineTo(area.width, y);
        }
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.stroke();
      };
      ctx.globalAlpha = removing ? 0.35 : 1;
      line(c.selectionEdge, 3);
      line(c.selection, 1);
    }
    ctx.restore();
  }

  /** The rulers, over everything, and the dragged guide's position in sequence pixels. */
  drawRulers(
    ctx: CanvasRenderingContext2D,
    c: Colours,
    p: Rect,
    area: { width: number; height: number },
  ): void {
    const sequence = this.host.sequence();
    if (!this.rulers || !sequence) return;
    const scale = p.width / sequence.width;
    const { major, minor } = rulerSteps(scale);
    const caption = textStyles.caption;
    ctx.save();
    ctx.font = `${caption.fontWeight} ${caption.fontSize - 1}px ${fonts.sans}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = c.surface;
    ctx.fillRect(0, 0, area.width, RULER);
    ctx.fillRect(0, 0, RULER, area.height);
    ctx.strokeStyle = c.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(RULER, RULER - 0.5);
    ctx.lineTo(area.width, RULER - 0.5);
    ctx.moveTo(RULER - 0.5, RULER);
    ctx.lineTo(RULER - 0.5, area.height);
    ctx.stroke();
    // Ticks: on the top ruler across the frame's x, on the left one down its y, from the
    // picture's top left (0) outwards both ways, as far as the viewer reaches.
    const ticks = (horizontal: boolean) => {
      const origin = horizontal ? p.x : p.y;
      const length = horizontal ? area.width : area.height;
      const first = Math.ceil((RULER - origin) / scale / minor) * minor;
      const last = Math.floor((length - origin) / scale / minor) * minor;
      ctx.beginPath();
      for (let v = first; v <= last; v += minor) {
        const at = Math.round(origin + v * scale) + 0.5;
        const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-9;
        const reach = isMajor ? RULER - 1 : RULER / 3;
        if (horizontal) {
          ctx.moveTo(at, RULER - reach);
          ctx.lineTo(at, RULER);
        } else {
          ctx.moveTo(RULER - reach, at);
          ctx.lineTo(RULER, at);
        }
        if (!isMajor) continue;
        const label = String(Math.round(v));
        ctx.fillStyle = c.textSecondary;
        if (horizontal) ctx.fillText(label, at + 3, 3);
        else {
          // Read from the bottom up, beside the tick.
          ctx.save();
          ctx.translate(2, at + 3);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "right";
          ctx.fillText(label, 0, 0);
          ctx.restore();
        }
      }
      ctx.strokeStyle = c.textTertiary;
      ctx.stroke();
    };
    ticks(true);
    ticks(false);
    // Where each guide meets its ruler: a short mark in the selection colour.
    for (const guide of this.guides()) {
      ctx.fillStyle = c.selection;
      if (guide.axis === "x") ctx.fillRect(Math.round(p.x + guide.at * p.width) - 1, 0, 3, RULER);
      else ctx.fillRect(0, Math.round(p.y + guide.at * p.height) - 1, RULER, 3);
    }
    // The corner square.
    ctx.fillStyle = c.surface;
    ctx.fillRect(0, 0, RULER, RULER);
    // The dragged guide's place, in sequence pixels, beside the pointer's end of the line.
    const drag = this.drag;
    if (drag && !drag.off) {
      const value = Math.round(drag.at * (drag.axis === "x" ? sequence.width : sequence.height));
      const text = `${drag.axis === "x" ? "X" : "Y"} ${value}`;
      const width = ctx.measureText(text).width + 8;
      const x = drag.axis === "x" ? p.x + drag.at * p.width + 6 : RULER + 6;
      const y = drag.axis === "y" ? p.y + drag.at * p.height + 6 : RULER + 6;
      ctx.fillStyle = c.selectionEdge;
      ctx.fillRect(x, y, width, caption.lineHeight + 2);
      ctx.fillStyle = c.selection;
      ctx.fillText(text, x + 4, y + 2);
    }
    ctx.restore();
  }

  /** Test hook: a guide's place on screen (CSS pixels of the canvas). */
  guideScreen(id: string): Point | null {
    const p = this.host.picture();
    const guide = this.guides().find((g) => g.id === id);
    if (!p || !guide) return null;
    return guide.axis === "x"
      ? { x: p.x + guide.at * p.width, y: p.y + p.height / 2 }
      : { x: p.x + p.width / 2, y: p.y + guide.at * p.height };
  }
}
