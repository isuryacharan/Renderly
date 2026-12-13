// Speed (S2.5): how a clip's timeline time maps to its source time, exactly and both ways.
//
// A clip covers `span` flicks of source in `duration` flicks of timeline. At a constant speed the
// map is a straight line. A speed curve gives the speed at each point of the source span (x from
// 0 to 1); between its points the speed changes at a constant rate in log space (0.25× to 1× takes
// as long as 1× to 4×), so the time spent on a stretch of source, the integral of 1 / speed, has a
// closed form and so does its inverse: no tables, no iteration, and preview, export and the audio
// read the same map.
//
// Interpolating in log space along x is the same function on any part of the curve, so cutting a
// curve at a point (a split, a trim) and keeping each part as its own curve does not change the
// motion. The map is scaled by duration / (span × curve length) so that its ends land exactly on
// the clip's frame-aligned duration; that factor is within half a frame of 1.
//
// Outside [0, 1] the curve holds its end speeds, which is what extending a trimmed clip reads.

import { clockAt, whenClock, type Clock } from "./clock";

/** A point of a speed curve: `x` is a fraction of the clip's source span, `v` the speed there. */
export interface CurvePoint {
  x: number;
  v: number;
}

/** Speeds a curve or a constant speed may take. */
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 10;

/** How a clip's time runs: `span` source flicks in `duration` timeline flicks, maybe curved. */
export interface ClipTiming {
  duration: number;
  span: number;
  curve?: CurvePoint[];
  /**
   * Time remap (S9.6, decision 0056): the source offset at clip time `t` is this clock's, whole
   * flicks; `span` is then only what it covers from start to end. Outside the clip it goes on at
   * the speed it has at that end. Only a map that runs forwards throughout has an inverse.
   */
  map?: Clock;
}

export interface SpeedPreset {
  id: string;
  label: string;
  points: CurvePoint[];
}

const P = (...pairs: [number, number][]): CurvePoint[] => pairs.map(([x, v]) => ({ x, v }));

/** Curve presets. Each starts and ends where its shape needs; edit them like any curve. */
export const SPEED_PRESETS: readonly SpeedPreset[] = [
  {
    id: "montage",
    label: "Montage",
    points: P([0, 1], [0.2, 1], [0.3, 0.35], [0.5, 0.35], [0.6, 3], [0.85, 3], [1, 1]),
  },
  {
    id: "hero",
    label: "Hero",
    points: P([0, 2.5], [0.3, 2.5], [0.4, 0.2], [0.6, 0.2], [0.7, 2.5], [1, 2.5]),
  },
  {
    id: "bullet",
    label: "Bullet",
    points: P([0, 1.5], [0.25, 1.5], [0.35, 0.12], [0.65, 0.12], [0.75, 1.5], [1, 1.5]),
  },
  { id: "flashIn", label: "Flash in", points: P([0, 6], [0.25, 6], [0.45, 1], [1, 1]) },
  { id: "flashOut", label: "Flash out", points: P([0, 1], [0.55, 1], [0.75, 6], [1, 6]) },
];

export function presetCurve(id: string): CurvePoint[] | undefined {
  return SPEED_PRESETS.find((p) => p.id === id)?.points.map((p) => ({ ...p }));
}

/** The closest two points of a curve may be, as a fraction of its span. */
export const MIN_GAP = 1e-6;
/** Below this the log-ratio of a segment counts as flat (constant speed). */
const FLAT = 1e-9;

/** Unit-span output time of one segment of width `dx` from speed `a` to speed `b`. */
function segmentTime(dx: number, a: number, b: number): number {
  const k = Math.log(b / a);
  if (Math.abs(k) < FLAT) return dx / a;
  return (dx / (a * k)) * (1 - a / b);
}

/** Within a segment: output time spent reaching `x` (0..dx). */
function timeTo(x: number, dx: number, a: number, b: number): number {
  const k = Math.log(b / a);
  if (Math.abs(k) < FLAT) return x / a;
  return (dx / (a * k)) * (1 - Math.exp((-k * x) / dx));
}

/** Within a segment: the source position reached after output time `tau`. */
function positionAt(tau: number, dx: number, a: number, b: number): number {
  const k = Math.log(b / a);
  if (Math.abs(k) < FLAT) return tau * a;
  return (-dx / k) * Math.log(1 - (tau * a * k) / dx);
}

/** The output time a whole curve takes per unit of source span: its mean of 1 / speed. */
export function curveLength(points: readonly CurvePoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1] as CurvePoint;
    const p1 = points[i] as CurvePoint;
    total += segmentTime(p1.x - p0.x, p0.v, p1.v);
  }
  return total;
}

/** The speed at source position `x` (0..1), held beyond the ends. */
export function speedAt(points: readonly CurvePoint[], x: number): number {
  const first = points[0] as CurvePoint;
  const last = points[points.length - 1] as CurvePoint;
  if (x <= first.x) return first.v;
  if (x >= last.x) return last.v;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i] as CurvePoint;
    if (x <= p1.x) {
      const p0 = points[i - 1] as CurvePoint;
      const f = (x - p0.x) / (p1.x - p0.x);
      return p0.v * Math.pow(p1.v / p0.v, f);
    }
  }
  return last.v;
}

/** Unit-span output time from x = 0 to `x`, any x (the end speeds held outside [0, 1]). */
function unitTimeAt(points: readonly CurvePoint[], x: number): number {
  const first = points[0] as CurvePoint;
  const last = points[points.length - 1] as CurvePoint;
  if (x <= 0) return x / first.v;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1] as CurvePoint;
    const p1 = points[i] as CurvePoint;
    const dx = p1.x - p0.x;
    if (x <= p1.x) return total + timeTo(x - p0.x, dx, p0.v, p1.v);
    total += segmentTime(dx, p0.v, p1.v);
  }
  return total + (x - last.x) / last.v;
}

/** Inverse of `unitTimeAt`. */
function unitPositionAt(points: readonly CurvePoint[], u: number): number {
  const first = points[0] as CurvePoint;
  const last = points[points.length - 1] as CurvePoint;
  if (u <= 0) return u * first.v;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1] as CurvePoint;
    const p1 = points[i] as CurvePoint;
    const dx = p1.x - p0.x;
    const seg = segmentTime(dx, p0.v, p1.v);
    if (u <= total + seg) return p0.x + Math.min(dx, positionAt(u - total, dx, p0.v, p1.v));
    total += seg;
  }
  return last.x + (u - total) * last.v;
}

/** The stretch at each end of a mapped clip whose speed is held beyond it: five milliseconds. */
const MAP_EDGE = 3_528_000;

function mappedOffset(map: Clock, duration: number, t: number): number {
  if (t >= 0 && t < duration) return clockAt(map, t);
  const last = Math.max(0, duration - 1);
  const edge = Math.max(1, Math.min(last, MAP_EDGE));
  const end = t < 0 ? 0 : last;
  const value = clockAt(map, end);
  const inner = clockAt(map, t < 0 ? edge : last - edge);
  return value + ((t - end) * (t < 0 ? inner - value : value - inner)) / edge;
}

/** Timeline flicks per unit of curve output time: makes the map end exactly on `duration`. */
function scale(timing: ClipTiming & { curve: CurvePoint[] }): number {
  return timing.duration / curveLength(timing.curve);
}

/**
 * Source offset (flicks from the clip's `in`, not rounded) at clip time `t` (flicks from its
 * start). Exact at both ends: 0 at 0 and `span` at `duration`. Beyond them the end speeds hold.
 */
export function sourceOffset(timing: ClipTiming, t: number): number {
  const { duration, span, curve } = timing;
  if (timing.map) return mappedOffset(timing.map, duration, t);
  if (span === duration && !curve) return t;
  if (duration === 0 || span === 0) return 0;
  if (!curve) return (t * span) / duration;
  if (t === duration) return span;
  return unitPositionAt(curve, t / scale({ ...timing, curve })) * span;
}

/** Clip time at source offset `s`: the inverse of `sourceOffset`. */
export function clipOffset(timing: ClipTiming, s: number): number {
  const { duration, span, curve } = timing;
  if (timing.map) return whenClock(timing.map, 0, duration, s);
  if (span === duration && !curve) return s;
  if (span === 0) return 0;
  if (!curve) return (s * duration) / span;
  if (s === span) return duration;
  return unitTimeAt(curve, s / span) * scale({ ...timing, curve });
}

/** Speed (source per timeline) at clip time `t`. */
export function speedAtTime(timing: ClipTiming, t: number): number {
  const { duration, span, curve } = timing;
  if (duration === 0) return 0;
  if (timing.map) {
    const edge = Math.max(1, Math.min(duration, MAP_EDGE));
    const from = Math.min(Math.max(0, t - edge / 2), duration - edge);
    return (sourceOffset(timing, from + edge) - sourceOffset(timing, from)) / edge;
  }
  if (!curve) return span / duration;
  const x = span === 0 ? 0 : sourceOffset(timing, t) / span;
  // d(source)/d(timeline) = v(x) × (span × curve length / duration).
  return (speedAt(curve, x) * span * curveLength(curve)) / duration;
}

/**
 * The part [x0, x1] of a curve (fractions of its span, possibly beyond 0 and 1, where the end
 * speeds hold) as a curve of its own over 0..1. The motion along it is unchanged.
 */
export function sliceCurve(points: readonly CurvePoint[], x0: number, x1: number): CurvePoint[] {
  const width = x1 - x0;
  if (!(width > 0)) throw new RangeError("A curve slice must have a width");
  const out: CurvePoint[] = [{ x: 0, v: speedAt(points, x0) }];
  for (const p of points) {
    const x = (p.x - x0) / width;
    // Points closer than MIN_GAP to their neighbours (rounding) are dropped: x stays increasing.
    if (x - (out[out.length - 1] as CurvePoint).x > MIN_GAP && 1 - x > MIN_GAP)
      out.push({ x, v: p.v });
  }
  out.push({ x: 1, v: speedAt(points, x1) });
  return out;
}

/** True when every speed of a curve is the same (it is a constant speed). */
export function isFlat(points: readonly CurvePoint[]): boolean {
  const first = (points[0] as CurvePoint).v;
  return points.every((p) => p.v === first);
}

/** A problem with a curve's points, or null when they are valid. */
export function curveProblem(points: readonly CurvePoint[]): string | null {
  if (points.length < 2) return "needs at least two points";
  if ((points[0] as CurvePoint).x !== 0) return "must start at x 0";
  if ((points[points.length - 1] as CurvePoint).x !== 1) return "must end at x 1";
  for (let i = 0; i < points.length; i++) {
    const p = points[i] as CurvePoint;
    if (!(p.v >= MIN_SPEED && p.v <= MAX_SPEED))
      return `speeds must be ${MIN_SPEED} to ${MAX_SPEED}`;
    if (i > 0 && !(p.x - (points[i - 1] as CurvePoint).x >= MIN_GAP))
      return `x must increase by at least ${MIN_GAP}`;
  }
  return null;
}
