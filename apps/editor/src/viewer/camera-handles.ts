// The handles of the selected camera in the viewer (S7.4, decision 0043). The picture already is
// what the camera sees, so its handles move the picture as the hand does: dragging inside the box
// pulls the picture along, a corner pulled outwards brings it closer, and the round handle turns
// it. The viewfinder takes the opposite change. A drag is one gesture on the `camera` component:
// one undo step, Escape cancels.

import {
  applyMatrix,
  camerasByTrack,
  componentDefaults,
  invertMatrix,
  isCamera,
  parentLinks,
  parentPlacements,
  valueAt,
  viewAt,
  withOuter,
  type Clip,
  type Gesture,
  type Key,
  type Mat3,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import type { colors } from "@renderly/ui/tokens";

type Point = { x: number; y: number };
type Picture = { x: number; y: number; width: number; height: number };
type Palette = { readonly [K in keyof (typeof colors)["dark"]]: string };

export type CameraHandle = "pan" | "zoom" | "turn";

/** The viewfinder's fields at a time. */
export interface Viewfinder {
  position: [number, number];
  scale: [number, number];
  rotation: number;
  anchor: [number, number];
}

const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** The box the handles sit on: this share of the frame, so they stay on the picture. */
const BOX = 0.8;
const HANDLE = 8;
const HIT = 10;
const TURN_OFFSET = 28;

/** A camera clip's viewfinder at `t` of its own time. */
export function viewfinderValues(clip: Clip, t: number): Viewfinder {
  const stored = {
    ...componentDefaults("camera"),
    ...(clip.components.find((c) => (c as { type: string }).type === "camera") as object),
  } as unknown as Viewfinder & { keys?: Record<string, Key[]> };
  const at = <T>(field: keyof Viewfinder) => {
    const keys = stored.keys?.[field];
    return (keys && keys.length > 0 ? valueAt(keys, t) : stored[field]) as T;
  };
  return {
    position: at("position"),
    scale: at("scale"),
    rotation: at("rotation"),
    anchor: at("anchor"),
  };
}

/**
 * The viewfinder's position once the picture it shows has been pulled by (dx, dy), in pixels of a
 * `width` × `height` frame: its own view moves the other way, in its own axes.
 */
export function pannedPosition(
  v: Viewfinder,
  dx: number,
  dy: number,
  width: number,
  height: number,
): [number, number] {
  const a = (v.rotation * Math.PI) / 180;
  const x = -dx * v.scale[0];
  const y = -dy * v.scale[1];
  return [
    v.position[0] + (Math.cos(a) * x - Math.sin(a) * y) / width,
    v.position[1] + (Math.sin(a) * x + Math.cos(a) * y) / height,
  ];
}

export interface CameraHandlesHost {
  canvas: HTMLCanvasElement;
  store: ProjectStore;
  view: ViewStore;
  sequence: () => Sequence | undefined;
  picture: () => Picture | null;
  onError: (message: string) => void;
  pause: () => void;
  invalidate: () => void;
}

interface Found {
  clip: Clip;
  /** The frame as the camera shows it (sequence pixels) to the output: the cameras above it. */
  above: Mat3;
  now: Viewfinder;
  /** -1 when its parents mirror it, so a turn goes the other way. */
  turn: number;
}

interface CameraDrag {
  handle: CameraHandle;
  start: Point;
  from: Found;
  gesture: Gesture;
  payload: unknown;
}

export class CameraHandles {
  private drag: CameraDrag | null = null;

  constructor(private readonly host: CameraHandlesHost) {}

  get dragging(): boolean {
    return this.drag !== null;
  }

  /** The one selected camera, while the playhead is on it. */
  private find(): Found | null {
    const { selection, playhead, source } = this.host.view.get();
    const sequence = this.host.sequence();
    if (source || !sequence || selection.length !== 1) return null;
    const index = sequence.tracks.findIndex((t) => t.clips.some((c) => c.id === selection[0]));
    const track = sequence.tracks[index];
    const clip = track?.clips.find((c) => c.id === selection[0]);
    if (!track || !clip || !isCamera(clip) || track.hidden || !clip.enabled) return null;
    if (playhead < clip.start || playhead >= clip.start + clip.duration) return null;
    const links = parentLinks(sequence, clip);
    const parents = links ? withOuter(IDENTITY, parentPlacements(links, playhead), 1, 1) : null;
    return {
      clip,
      above: viewAt(camerasByTrack(sequence)[index], playhead) ?? IDENTITY,
      now: viewfinderValues(clip, playhead - clip.start),
      turn: parents && parents[0] * parents[4] - parents[1] * parents[3] < 0 ? -1 : 1,
    };
  }

  /** A point of what the camera shows (shares of the frame from its centre) on the canvas. */
  private at(found: Found, x: number, y: number): Point | null {
    const p = this.host.picture();
    const s = this.host.sequence();
    if (!p || !s) return null;
    const [fx, fy] = applyMatrix(found.above, (0.5 + x) * s.width, (0.5 + y) * s.height);
    return { x: p.x + (fx / s.width) * p.width, y: p.y + (fy / s.height) * p.height };
  }

  private corners(found: Found): Point[] {
    const h = BOX / 2;
    return (
      [
        [-h, -h],
        [h, -h],
        [h, h],
        [-h, h],
      ] as const
    ).flatMap(([x, y]) => this.at(found, x, y) ?? []);
  }

  private turnHandle(found: Found): { top: Point; at: Point } | null {
    const top = this.at(found, 0, -BOX / 2);
    const centre = this.at(found, 0, 0);
    if (!top || !centre) return null;
    const length = Math.hypot(top.x - centre.x, top.y - centre.y) || 1;
    // Inwards: above the box it could leave the picture.
    const k = -TURN_OFFSET / length;
    return {
      top,
      at: { x: top.x + (top.x - centre.x) * k, y: top.y + (top.y - centre.y) * k },
    };
  }

  private hit(found: Found, point: Point): CameraHandle | null {
    const near = (p: Point) => Math.hypot(p.x - point.x, p.y - point.y) <= HIT;
    const turn = this.turnHandle(found);
    if (turn && near(turn.at)) return "turn";
    const quad = this.corners(found);
    if (quad.some(near)) return "zoom";
    // Inside the box: on the same side of every edge.
    const sides = quad.map((a, i) => {
      const b = quad[(i + 1) % quad.length] as Point;
      return Math.sign((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x));
    });
    return quad.length === 4 && sides.every((s) => s === sides[0]) ? "pan" : null;
  }

  cursor(point: Point): string | null {
    const found = this.find();
    const handle = found && this.hit(found, point);
    return handle ? { pan: "move", zoom: "crosshair", turn: "grab" }[handle] : null;
  }

  pointerDown(e: PointerEvent, point: Point): boolean {
    const found = this.find();
    const handle = found && this.hit(found, point);
    if (!found || !handle) return false;
    e.stopPropagation();
    e.preventDefault();
    let gesture: Gesture;
    try {
      gesture = this.host.store.beginGesture(`viewer:camera-${handle}`, "component.setMany");
    } catch (error) {
      this.host.onError(error instanceof Error ? error.message : String(error));
      return true;
    }
    if (this.host.view.get().playing) this.host.pause();
    this.host.canvas.setPointerCapture(e.pointerId);
    this.drag = { handle, start: point, from: found, gesture, payload: null };
    return true;
  }

  pointerMove(e: PointerEvent, point: Point): boolean {
    const drag = this.drag;
    if (!drag) return false;
    const p = this.host.picture();
    const s = this.host.sequence();
    if (!p || !s) return true;
    const { now, above } = drag.from;
    const pivot = this.at(drag.from, now.anchor[0], now.anchor[1]) ?? drag.start;
    const round = (v: number, places: number) => Math.round(v * places) / places;
    let field: "position" | "scale" | "rotation";
    let value: unknown;
    if (drag.handle === "pan") {
      // The pull on screen, taken back through the cameras above this one.
      const inverse = invertMatrix(above);
      if (!inverse) return true;
      const dx = ((point.x - drag.start.x) / p.width) * s.width;
      const dy = ((point.y - drag.start.y) / p.height) * s.height;
      field = "position";
      value = pannedPosition(
        now,
        inverse[0] * dx + inverse[1] * dy,
        inverse[3] * dx + inverse[4] * dy,
        s.width,
        s.height,
      );
    } else if (drag.handle === "zoom") {
      const reach = (q: Point) => Math.hypot(q.x - pivot.x, q.y - pivot.y);
      const factor = Math.max(0.01, reach(point) / Math.max(1, reach(drag.start)));
      const size = (v: number) => Math.min(20, Math.max(0.01, round(v / factor, 10000)));
      field = "scale";
      value = [size(now.scale[0]), size(now.scale[1])];
    } else {
      const angle = (q: Point) => Math.atan2(q.y - pivot.y, q.x - pivot.x);
      const delta = ((angle(point) - angle(drag.start)) * 180) / Math.PI;
      const next = now.rotation - delta * drag.from.turn;
      field = "rotation";
      value = e.shiftKey ? Math.round(next / 15) * 15 : round(next, 10);
    }
    const view = this.host.view.get();
    const payload = {
      clips: [drag.from.clip.id],
      component: "camera",
      field,
      value,
      time: view.playhead,
      ...(view.record ? { record: true } : {}),
    };
    if (drag.gesture.preview(payload).ok) drag.payload = payload;
    this.host.invalidate();
    return true;
  }

  pointerUp(): boolean {
    const drag = this.drag;
    if (!drag) return false;
    this.drag = null;
    if (drag.payload === null) drag.gesture.cancel();
    else {
      const result = drag.gesture.commit(drag.payload);
      if (!result.ok) this.host.onError(result.error.message);
    }
    this.host.invalidate();
    return true;
  }

  cancel(): void {
    this.drag?.gesture.cancel();
    this.drag = null;
  }

  draw(ctx: CanvasRenderingContext2D, c: Palette): void {
    const found = this.find();
    if (!found) return;
    const quad = this.corners(found);
    if (quad.length < 4) return;
    const line = (width: number, colour: string) => {
      ctx.lineWidth = width;
      ctx.strokeStyle = colour;
      ctx.stroke();
    };
    // A viewfinder: brackets at the corners, not a clip's whole outline.
    ctx.beginPath();
    quad.forEach((q, i) => {
      const toward = (b: Point) => ({ x: q.x + (b.x - q.x) * 0.12, y: q.y + (b.y - q.y) * 0.12 });
      const a = toward(quad[(i + 3) % 4] as Point);
      const b = toward(quad[(i + 1) % 4] as Point);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(q.x, q.y);
      ctx.lineTo(b.x, b.y);
    });
    const anchor = this.at(found, found.now.anchor[0], found.now.anchor[1]);
    if (anchor) {
      ctx.moveTo(anchor.x - 8, anchor.y);
      ctx.lineTo(anchor.x + 8, anchor.y);
      ctx.moveTo(anchor.x, anchor.y - 8);
      ctx.lineTo(anchor.x, anchor.y + 8);
    }
    line(4, c.selectionEdge);
    line(2, c.selection);
    const turn = this.turnHandle(found);
    if (turn) {
      ctx.beginPath();
      ctx.moveTo(turn.top.x, turn.top.y);
      ctx.lineTo(turn.at.x, turn.at.y);
      line(3, c.selectionEdge);
      line(1, c.selection);
    }
    const spot = (path: () => void) => {
      ctx.beginPath();
      path();
      ctx.fillStyle = c.selection;
      ctx.fill();
      line(1, c.selectionEdge);
    };
    for (const q of quad) spot(() => ctx.rect(q.x - HANDLE / 2, q.y - HANDLE / 2, HANDLE, HANDLE));
    if (turn) spot(() => ctx.arc(turn.at.x, turn.at.y, HANDLE / 2 + 1, 0, Math.PI * 2));
  }

  /** Test hook: where a handle is on the canvas. */
  handlePoint(handle: CameraHandle): Point | null {
    const found = this.find();
    if (!found) return null;
    if (handle === "turn") return this.turnHandle(found)?.at ?? null;
    if (handle === "zoom") return this.corners(found)[2] ?? null;
    return this.at(found, 0.1, 0.1);
  }
}
