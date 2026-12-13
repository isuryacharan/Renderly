// The graph editor's model (S5.3): pure functions from a key list to what the value graph and the
// speed graph draw, and from a pointer position back to a key's handle. No DOM.
//
// A key list's spans move from one key's value to the next by a progress curve (core
// keyframes.ts): a handle is [time offset in flicks, progress offset], progress being a share of
// the span's change. In the value graph a handle of the span from A (value a) to B (value b) sits
// at value a + progress × (b − a) (the out handle) or b + progress × (b − a) (the in handle), so
// dragging it to a value gives its progress back. In the speed graph a handle sits at the speed
// it gives its key: progress ÷ time × the change (per second); dragging it vertically changes that
// speed, horizontally how far its influence reaches. The curves themselves are drawn from
// `valueAt`, the function the evaluator uses, so the graph always shows what plays.
//
// Pairs keyed as one list (an unseparated position) share their handles: the value graph draws
// both elements but only a one-value list has handles there; the speed graph draws the pair's
// speed (the length of its velocity, in display units) and can drag its handles.

import { FLICKS_PER_SECOND, spanCurve, valueAt, type Key } from "@renderly/core";

export type Side = "in" | "out";
export type Handle = [number, number];

/** How a key list's elements map to what the person reads (pixels, percent): per element. */
export type Scale = readonly number[];

const elements = (key: Key): number[] => (Array.isArray(key.v) ? key.v : [key.v]);

/** The change of the span after key `i`, per element, in display units. */
export function change(keys: readonly Key[], i: number, scale: Scale): number[] {
  const a = elements(keys[i] as Key);
  const b = elements(keys[i + 1] as Key);
  return a.map((v, k) => ((b[k] ?? v) - v) * (scale[k] ?? 1));
}

const length = (v: readonly number[]) => Math.hypot(...v);

/** True when the span after key `i` follows a curve (and so has handles). */
export function curved(keys: readonly Key[], i: number): boolean {
  const key = keys[i];
  return !!key && !!keys[i + 1] && (key.ease === "bezier" || key.ease === "auto");
}

/**
 * The handles a key shows, as used now (written, or derived from its ease): `out` when the span
 * after it is curved, `in` when the span before it is.
 */
export function handlesOf(keys: readonly Key[], i: number): { in?: Handle; out?: Handle } {
  const out: { in?: Handle; out?: Handle } = {};
  const key = keys[i] as Key;
  if (curved(keys, i)) {
    const curve = spanCurve(keys, i);
    const T = (keys[i + 1] as Key).t - key.t;
    out.out = [curve.x1 * T, curve.y1];
  }
  if (i > 0 && curved(keys, i - 1)) {
    const curve = spanCurve(keys, i - 1);
    const T = key.t - (keys[i - 1] as Key).t;
    out.in = [(curve.x2 - 1) * T, curve.y2 - 1];
  }
  return out;
}

/** The span a handle shapes: the one after the key (out) or before it (in). */
const spanOf = (i: number, side: Side) => (side === "out" ? i : i - 1);

/** The length of a handle's span, in flicks. */
function spanLength(keys: readonly Key[], i: number, side: Side): number {
  const s = spanOf(i, side);
  return (keys[s + 1] as Key).t - (keys[s] as Key).t;
}

// --- the value graph ---

/** A point of the value graph: clip time (flicks) and value (display units). */
export interface Point {
  t: number;
  v: number;
}

/** Where a handle of a one-value list sits in the value graph. */
export function valueHandlePoint(
  keys: readonly Key[],
  i: number,
  side: Side,
  handle: Handle,
  scale = 1,
): Point {
  const key = keys[i] as Key;
  const s = spanOf(i, side);
  const [delta] = change(keys, s, [scale]);
  const v = (key.v as number) * scale;
  return { t: key.t + handle[0], v: v + handle[1] * (delta ?? 0) };
}

/**
 * The handle that puts a one-value list's handle at a point of the value graph: its time stays
 * within its span on its own side of the key, as a whole number of flicks; its progress is the
 * point's share of the span's change (unchanged when the span does not change).
 */
export function handleFromValuePoint(
  keys: readonly Key[],
  i: number,
  side: Side,
  point: Point,
  current: Handle,
  scale = 1,
): Handle {
  const key = keys[i] as Key;
  const T = spanLength(keys, i, side);
  const [delta] = change(keys, spanOf(i, side), [scale]);
  const dt = clampTime(point.t - key.t, T, side);
  const progress =
    !delta || Math.abs(delta) < 1e-12 ? current[1] : (point.v - (key.v as number) * scale) / delta;
  return [dt, progress];
}

/** A handle's time offset: whole flicks, on its side of the key, within its span. */
function clampTime(dt: number, T: number, side: Side): number {
  const reach = Math.round(Math.min(T, Math.max(0, side === "out" ? dt : -dt)));
  return side === "out" ? reach : -reach;
}

// --- the speed graph ---

/** Speed of a one-value list (signed) or a pair (the velocity's length), per second, at `t`. */
export function speedAt(keys: readonly Key[], t: number, scale: Scale): number {
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return 0;
  if ((t < first.t || t >= last.t) && (first.before || last.after)) {
    // Outside keys that repeat or go on, the speed of what plays there, over a thousandth second.
    const step = FLICKS_PER_SECOND / 2000;
    const delta = scale.map((s, d) => elementAt(keys, t + step, d, s) - elementAt(keys, t, d, s));
    return (delta.length === 1 ? (delta[0] as number) : length(delta)) * 2000;
  }
  let i = -1;
  for (let k = 0; k < keys.length - 1; k++) if ((keys[k] as Key).t <= t) i = k;
  if (i < 0 || t >= last.t) return 0;
  const left = keys[i] as Key;
  const right = keys[i + 1] as Key;
  const T = right.t - left.t;
  const delta = change(keys, i, scale);
  let rate: number; // progress per flick
  if (left.ease === "hold") rate = 0;
  else if (left.ease === "linear") rate = 1 / T;
  else {
    const curve = spanCurve(keys, i);
    const s = (t - left.t) / T;
    const u = solve(curve, s);
    const dx = bezierSlope(0, curve.x1, curve.x2, 1, u);
    const dy = bezierSlope(0, curve.y1, curve.y2, 1, u);
    rate = Math.abs(dx) < 1e-12 ? 0 : dy / dx / T;
  }
  const perSecond = rate * FLICKS_PER_SECOND;
  return delta.length === 1 ? (delta[0] as number) * perSecond : length(delta) * perSecond;
}

const bezierSlope = (a: number, b: number, c: number, d: number, u: number) =>
  3 * (1 - u) * (1 - u) * (b - a) + 6 * (1 - u) * u * (c - b) + 3 * u * u * (d - c);

/** The curve parameter at normalised time `s` (bisection; the curve's time never runs back). */
function solve(curve: { x1: number; x2: number }, s: number): number {
  const x = (u: number) => {
    const v = 1 - u;
    return 3 * v * v * u * curve.x1 + 3 * v * u * u * curve.x2 + u * u * u;
  };
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (x(mid) < s) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The speed a handle gives its key (per second), signed for one value, a length for a pair. */
export function handleSpeed(
  keys: readonly Key[],
  i: number,
  side: Side,
  handle: Handle,
  scale: Scale,
): number {
  const delta = change(keys, spanOf(i, side), scale);
  if (handle[0] === 0) return 0;
  const rate = (handle[1] / handle[0]) * FLICKS_PER_SECOND;
  return delta.length === 1
    ? (delta[0] as number) * rate
    : length(delta) * rate * Math.sign(handle[1] / handle[0]);
}

/** Where a handle sits in the speed graph: its reach in time, the speed it gives its key. */
export function speedHandlePoint(
  keys: readonly Key[],
  i: number,
  side: Side,
  handle: Handle,
  scale: Scale,
): Point {
  return { t: (keys[i] as Key).t + handle[0], v: handleSpeed(keys, i, side, handle, scale) };
}

/**
 * The handle that puts a handle at a point of the speed graph: the point's time is its reach
 * (at least a hundredth of the span, so the speed stays finite), the point's value the speed it
 * gives its key.
 */
export function handleFromSpeedPoint(
  keys: readonly Key[],
  i: number,
  side: Side,
  point: Point,
  current: Handle,
  scale: Scale,
): Handle {
  const T = spanLength(keys, i, side);
  const key = keys[i] as Key;
  const minimum = Math.max(1, Math.round(T / 100));
  let dt = clampTime(point.t - key.t, T, side);
  if (Math.abs(dt) < minimum) dt = side === "out" ? minimum : -minimum;
  return [dt, progressFor(keys, i, side, dt, point.v, current, scale)];
}

/** The progress offset that gives a handle reaching `dt` the speed `speed`. */
function progressFor(
  keys: readonly Key[],
  i: number,
  side: Side,
  dt: number,
  speed: number,
  current: Handle,
  scale: Scale,
): number {
  const delta = change(keys, spanOf(i, side), scale);
  const size = delta.length === 1 ? (delta[0] as number) : length(delta);
  if (Math.abs(size) < 1e-12) return current[1];
  return ((speed / FLICKS_PER_SECOND) * dt) / size;
}

/**
 * The handle on the key's other side that keeps the motion smooth through it: the same speed as
 * `handle` gives, with the other handle's own reach. Null when the key has no other handle or its
 * span does not change.
 */
export function mirrored(
  keys: readonly Key[],
  i: number,
  side: Side,
  handle: Handle,
  scale: Scale,
): Handle | null {
  const other: Side = side === "out" ? "in" : "out";
  const current = handlesOf(keys, i)[other];
  if (!current) return null;
  const delta = change(keys, spanOf(i, other), scale);
  const size = delta.length === 1 ? (delta[0] as number) : length(delta);
  if (Math.abs(size) < 1e-12 || current[0] === 0) return null;
  const speed = handleSpeed(keys, i, side, handle, scale);
  return [Math.round(current[0]), progressFor(keys, i, other, current[0], speed, current, scale)];
}

// --- sampling ---

/** Times to sample a curve at over [from, to], key times included so corners stay sharp. */
export function sampleTimes(
  keys: readonly Key[],
  from: number,
  to: number,
  steps: number,
): number[] {
  const times = new Set<number>();
  for (let k = 0; k <= steps; k++) times.add(from + ((to - from) * k) / steps);
  for (const key of keys) if (key.t >= from && key.t <= to) times.add(key.t);
  return [...times].sort((a, b) => a - b);
}

/** One element of a key list's value at `t`, in display units. */
export function elementAt(keys: readonly Key[], t: number, index: number, scale = 1): number {
  const value = valueAt(keys, t);
  return (Array.isArray(value) ? (value[index] ?? 0) : value) * scale;
}

/** The range [low, high] a list of numbers spans, widened when it is a single value. */
export function extent(values: readonly number[]): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  for (const v of values)
    if (Number.isFinite(v)) {
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
  if (!Number.isFinite(low)) return [-1, 1];
  if (high - low < 1e-9) return [low - 1, high + 1];
  const pad = (high - low) * 0.08;
  return [low - pad, high + pad];
}
