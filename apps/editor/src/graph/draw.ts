// Canvas drawing shared by the graph editor and the curve lane on timeline clips (S5.3): curves
// sampled from the key lists (what the evaluator plays), keyframe diamonds, handles. Colours come
// from the design tokens; marks on clips use the selection colour with its edge.

import type { Key } from "@renderly/core";
import type { colors } from "@renderly/ui/tokens";
import { elementAt, extent, sampleTimes, speedAt } from "./model";

/** Either theme's colours. */
export type Palette = { readonly [K in keyof (typeof colors)["dark"]]: string };

/** A drawing area and how clip time and values map onto it. */
export interface Frame {
  toX: (t: number) => number;
  toY: (v: number) => number;
}

/** A keyframe diamond centred on (x, y). */
export function drawDiamond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  fill: string,
  edge: string,
): void {
  ctx.beginPath();
  ctx.moveTo(x, y - size / 2);
  ctx.lineTo(x + size / 2, y);
  ctx.lineTo(x, y + size / 2);
  ctx.lineTo(x - size / 2, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = edge;
  ctx.stroke();
}

/** A handle: a line from its key to a small circle. */
export function drawHandle(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
  c: Palette,
  active: boolean,
): void {
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.lineWidth = 1;
  ctx.strokeStyle = c.textSecondary;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(to.x, to.y, active ? 4.5 : 3.5, 0, 2 * Math.PI);
  ctx.fillStyle = active ? c.selection : c.thumb;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = active ? c.selectionEdge : c.borderStrong;
  ctx.stroke();
}

/** Strokes one curve of `value(t)` over [from, to], sampled about every 2 px. */
export function strokeCurve(
  ctx: CanvasRenderingContext2D,
  keys: readonly Key[],
  from: number,
  to: number,
  frame: Frame,
  value: (t: number) => number,
  steps: number,
): void {
  ctx.beginPath();
  sampleTimes(keys, from, to, Math.max(2, steps)).forEach((t, i) => {
    const x = frame.toX(t);
    const y = frame.toY(value(t));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

/**
 * The curve lane on a timeline clip: one property's value over the clip, fitted to the lane's
 * height, in the selection colour with its edge beneath (so it reads on any clip colour). A pair
 * keyed as one list draws both of its values.
 */
export function drawLane(
  ctx: CanvasRenderingContext2D,
  keys: readonly Key[],
  dims: number,
  clipStart: number,
  timeToX: (t: number) => number,
  rect: { x: number; y: number; width: number; height: number },
  c: Palette,
  speed = false,
  scale: readonly number[] = [1],
): void {
  if (rect.width < 4 || rect.height < 8) return;
  const first = keys[0];
  if (!first) return;
  const xToTime = (x: number) => {
    // Inverse of timeToX by two samples (it is linear).
    const a = timeToX(0);
    const b = timeToX(1_000_000_000);
    return ((x - a) / (b - a)) * 1_000_000_000;
  };
  const from = xToTime(rect.x) - clipStart;
  const to = xToTime(rect.x + rect.width) - clipStart;
  const steps = Math.ceil(rect.width / 2);
  const times = sampleTimes(keys, from, to, steps);
  const series = speed
    ? [(t: number) => speedAt(keys, t, scale)]
    : Array.from({ length: dims }, (_, i) => (t: number) => elementAt(keys, t, i));
  const [low, high] = extent(times.flatMap((t) => series.map((f) => f(t))));
  const frame: Frame = {
    toX: (t) => timeToX(clipStart + t),
    toY: (v) => rect.y + rect.height - ((v - low) / (high - low)) * rect.height,
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.lineJoin = "round";
  for (const [width, colour] of [
    [3, c.selectionEdge],
    [1.5, c.selection],
  ] as const) {
    ctx.lineWidth = width;
    ctx.strokeStyle = colour;
    for (const f of series) strokeCurve(ctx, keys, from, to, frame, f, steps);
  }
  ctx.restore();
}
