// Keyframes: a property's value over a clip's time. Pure; used by the evaluator (preview and
// export), the commands that edit keys, and the trims and splits that must keep motion unchanged.
//
// Keys are { t, v, ease, in?, out? } with `t` in flicks from the clip's start. The span from a key
// to the next is shaped by the first key's `ease`:
// - "hold": the value stays until the next key;
// - "linear": straight from one value to the next;
// - "bezier" and "auto": a cubic curve in *progress space*: time runs 0..1 over the span and the
//   value moves from one key's value to the next by the curve's progress (0..1, overshoot allowed),
//   so numbers, positions and colours ease the same way.
//
// A handle is [time offset in flicks, progress offset] from its key: `out` leaves a key, `in`
// arrives at it. A handle written on a key always wins. Otherwise a "bezier" key has a flat handle
// (an ease) and an "auto" key gets one derived from its neighbours (smooth through the key, like a
// Catmull-Rom curve); on other keys the arriving side is a straight line. Because written handles
// win, an insert can freeze exactly the handles it would otherwise change, and the motion stays
// identical (see `insertKey`).
//
// Before the first key and after the last (schema version 19, S5.2) a property holds its end value
// unless its list says otherwise: the first key may carry `before` and the last key `after`, one
// of "loop" (the keys repeat), "pingPong" (they run forward, then back) or "continue" (the value
// goes on at the slope it had at that end). Loop and ping-pong map the time back into the keys in
// whole flicks, so a looped property is exact at every boundary; each is a closed form of `t`.
// Keeping the behaviour on the end keys means every reader of a key list gets it with the list.

import { drivenAt, type Drive } from "./drive";
import { isCurvedSpan, pathPoint, splitPath } from "./motion-path";

export type KeyValue = number | number[];
export type Ease = "linear" | "auto" | "bezier" | "hold";
/** What a property does outside its keys; holding the end value is the default (no field). */
export type Behaviour = "loop" | "pingPong" | "continue";
export type Extend = Behaviour | "hold";

export interface Key {
  t: number;
  v: KeyValue;
  ease: Ease;
  in?: [number, number];
  out?: [number, number];
  /** Only on the first key: what happens before it. */
  before?: Behaviour;
  /** Only on the last key: what happens after it. */
  after?: Behaviour;
  /** Spatial tangents of a pair's key (S5.4, motion-path.ts): offsets in value units. */
  pathIn?: [number, number];
  pathOut?: [number, number];
  /**
   * Only on the first key, and only in the graph (never stored): the expressions driving the
   * property, one per element (S7.6, drive.ts). `valueAt` runs them over the keys' own value.
   */
  drive?: (Drive | null)[];
}

/** True when a list's property follows an expression (it may then move with one key). */
export const isDriven = (keys: readonly Key[] | undefined): boolean =>
  keys?.[0]?.drive !== undefined;

// --- values ---

// Colours (an effect's colour parameters, S3.4) are stored as "#rrggbb" or "#rrggbbaa"; their keys
// hold the components as numbers from 0 to 1, so they ease like any other list of numbers.
const HEX_COLOUR = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** True for "#rrggbb" and "#rrggbbaa". */
export const isHexColour = (value: unknown): value is string =>
  typeof value === "string" && HEX_COLOUR.test(value);

/** "#rrggbb(aa)" as components from 0 to 1, for a colour's keys. */
/** Numbers, lists of numbers and colours can be keyed; switches and choices cannot. */
export const canAnimate = (value: unknown): boolean =>
  typeof value === "number" ||
  isHexColour(value) ||
  (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "number"));

export function colourToKey(hex: string): number[] {
  const out: number[] = [];
  for (let i = 1; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16) / 255);
  return out;
}

/** A colour key's components (0 to 1) as "#rrggbb", or "#rrggbbaa" when there are four. */
export function keyToColour(values: readonly number[]): string {
  const hex = (v: number) =>
    Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${values
    .slice(0, values.length >= 4 ? 4 : 3)
    .map(hex)
    .join("")}`;
}

const asArray = (v: KeyValue): number[] => (typeof v === "number" ? [v] : v);
const like = (template: KeyValue, values: number[]): KeyValue =>
  typeof template === "number" ? (values[0] ?? 0) : values;

/** A value that shares nothing with its source (keys must never share a value's array). */
const copy = (v: KeyValue): KeyValue => (typeof v === "number" ? v : [...v]);

/** a + (b − a) × p, per component. */
export function mix(a: KeyValue, b: KeyValue, p: number): KeyValue {
  const x = asArray(a);
  const y = asArray(b);
  return like(
    a,
    x.map((value, i) => value + ((y[i] ?? value) - value) * p),
  );
}

const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);
const sub = (a: KeyValue, b: KeyValue) => {
  const y = asArray(b);
  return asArray(a).map((value, i) => value - (y[i] ?? 0));
};

// --- one span ---

/** Control points of a span's curve in normalised (time, progress) space; P0 = (0,0), P3 = (1,1). */
export interface Curve {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const LINEAR: Curve = { x1: 1 / 3, y1: 1 / 3, x2: 2 / 3, y2: 2 / 3 };

/**
 * The smooth ("auto") handle of key `i` on one side, as [time offset, progress offset]. Its slope
 * is the Catmull-Rom tangent (from the neighbours on both sides) projected on the span's change;
 * the first and last keys are flat.
 */
function autoHandle(keys: readonly Key[], i: number, side: "in" | "out"): [number, number] {
  const key = keys[i] as Key;
  const other = keys[side === "out" ? i + 1 : i - 1];
  const before = keys[i - 1];
  const after = keys[i + 1];
  if (!other) return [0, 0];
  const span = Math.abs(other.t - key.t);
  const dt = (side === "out" ? 1 : -1) * (span / 3);
  if (!before || !after) return [dt, 0];
  const tangent = sub(after.v, before.v).map((d) => d / (after.t - before.t)); // value per flick
  const change = side === "out" ? sub(other.v, key.v) : sub(key.v, other.v);
  const length = dot(change, change);
  if (length === 0) return [dt, 0];
  const slope = dot(tangent, change) / length; // progress per flick
  return [dt, slope * dt];
}

/** The curve of the span from key `i` to key `i + 1` (for "bezier" and "auto" spans). */
export function spanCurve(keys: readonly Key[], i: number): Curve {
  const left = keys[i] as Key;
  const right = keys[i + 1] as Key;
  const T = right.t - left.t;
  const out =
    left.out ??
    (left.ease === "auto" ? autoHandle(keys, i, "out") : ([T / 3, 0] as [number, number]));
  const arrive =
    right.in ??
    (right.ease === "auto"
      ? autoHandle(keys, i + 1, "in")
      : right.ease === "bezier"
        ? ([-T / 3, 0] as [number, number])
        : null);
  const x1 = out[0] / T;
  const x2 = arrive ? 1 + arrive[0] / T : LINEAR.x2;
  // Handles are kept within the span so time never runs backwards. A part of a split curve can
  // have a handle past its span and still run forward (splitting where the whole curve's time
  // stands still makes one): such a curve is used as it is, so the split keeps the motion.
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const forward = timeRunsForward(x1, x2);
  return {
    x1: forward ? x1 : clamp(x1),
    y1: out[1],
    x2: forward ? x2 : clamp(x2),
    y2: arrive ? 1 + arrive[1] : LINEAR.y2,
  };
}

/** True when the time cubic (0, x1, x2, 1) never decreases on 0..1. */
function timeRunsForward(x1: number, x2: number): boolean {
  if (x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1) return true;
  // x'(u)/3 = a u² + b u + c with a = 3x1 - 3x2 + 1, b = 2x2 - 4x1, c = x1.
  const a = 3 * x1 - 3 * x2 + 1;
  const b = 2 * x2 - 4 * x1;
  const c = x1;
  const at = (u: number) => (a * u + b) * u + c;
  // A dip of rounding size (handles a hair past the span) is still forward.
  const tolerance = -1e-6;
  if (at(0) < tolerance || at(1) < tolerance) return false;
  if (a > 0) {
    const u = -b / (2 * a);
    if (u > 0 && u < 1 && at(u) < tolerance) return false;
  }
  return true;
}

const cubic = (a: number, b: number, c: number, d: number, u: number) => {
  const v = 1 - u;
  return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d;
};

/** The curve parameter u at which the curve's time is `s` (0..1): Newton steps, then bisection. */
export function solveTime(curve: Curve, s: number): number {
  const x = (u: number) => cubic(0, curve.x1, curve.x2, 1, u);
  let u = s;
  for (let k = 0; k < 8; k++) {
    const dx =
      3 * (1 - u) * (1 - u) * curve.x1 +
      6 * (1 - u) * u * (curve.x2 - curve.x1) +
      3 * u * u * (1 - curve.x2);
    const error = x(u) - s;
    if (Math.abs(error) < 1e-12) return u;
    if (Math.abs(dx) < 1e-9) break;
    u = Math.min(1, Math.max(0, u - error / dx));
  }
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (x(mid) < s) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Progress (0..1, overshoot allowed) of a curve at normalised time `s`. */
export function curveProgress(curve: Curve, s: number): number {
  return cubic(0, curve.y1, curve.y2, 1, solveTime(curve, s));
}

// --- a property ---

/** Index of the last key at or before `t` (−1 before the first key). Keys are sorted by time. */
function spanAt(keys: readonly Key[], t: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((keys[mid] as Key).t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The value inside the keys (from the first key's time to the last's); held outside them. */
function within(keys: readonly Key[], t: number): KeyValue {
  const first = keys[0] as Key;
  const i = spanAt(keys, t);
  if (i < 0) return first.v;
  const left = keys[i] as Key;
  const right = keys[i + 1];
  if (!right || t === left.t) return left.v;
  const s = (t - left.t) / (right.t - left.t);
  if (left.ease === "hold") return left.v;
  const p = left.ease === "linear" ? s : curveProgress(spanCurve(keys, i), s);
  // A span with spatial tangents follows its path (S5.4).
  if (isCurvedSpan(left, right)) return like(left.v, pathPoint(left, right, p));
  return mix(left.v, right.v, p);
}

/**
 * Where `t` falls: the span's index (−1 before the first key, the last key's index after it) and
 * the progress through it (0 in a hold; overshoot allowed).
 */
export function progressAt(keys: readonly Key[], t: number): { i: number; p: number } {
  const i = spanAt(keys, t);
  const left = keys[i];
  const right = keys[i + 1];
  if (!left || !right) return { i, p: 0 };
  const s = (t - left.t) / (right.t - left.t);
  if (left.ease === "hold") return { i, p: 0 };
  return { i, p: left.ease === "linear" ? s : curveProgress(spanCurve(keys, i), s) };
}

/** The behaviour before the first key and after the last ("hold" when none is set). */
export function behaviourOf(keys: readonly Key[]): { before: Extend; after: Extend } {
  return { before: keys[0]?.before ?? "hold", after: keys[keys.length - 1]?.after ?? "hold" };
}

/** `a mod b` for b > 0, never negative (exact for integers). */
const modulo = (a: number, b: number) => ((a % b) + b) % b;

/**
 * The value's rate of change (per flick) at one end of the keys, for "continue": the slope the
 * end span arrives at (or leaves) its end key with. A held span has none; an eased span's handle
 * gives it, or the span's straight slope when the handle is vertical.
 */
function endSlope(keys: readonly Key[], side: "before" | "after"): number[] {
  const n = keys.length;
  const i = side === "before" ? 0 : n - 2;
  const left = keys[i] as Key;
  const right = keys[i + 1] as Key;
  const T = right.t - left.t;
  const change = sub(right.v, left.v);
  if (left.ease === "hold") return change.map(() => 0);
  let progressRate = 1; // progress per unit of normalised time at this end
  if (left.ease !== "linear") {
    const curve = spanCurve(keys, i);
    const [dx, dy] = side === "before" ? [curve.x1, curve.y1] : [1 - curve.x2, 1 - curve.y2];
    progressRate = dx > 1e-9 ? dy / dx : 1;
  }
  return change.map((d) => (d * progressRate) / T);
}

/** The value at clip time `t`: what the keys say, then the property's expression, if it has one. */
export function valueAt(keys: readonly Key[], t: number): KeyValue {
  return keys[0]?.drive ? drivenAt(keys, t) : undrivenAt(keys, t);
}

/**
 * What the keys alone say at clip time `t`. Inside the keys it follows their curve; before the first key and
 * after the last, the list's behaviour (hold when none). With one key the value is constant.
 */
export function undrivenAt(keys: readonly Key[], t: number): KeyValue {
  const first = keys[0];
  if (!first) throw new RangeError("No keyframes");
  const last = keys[keys.length - 1] as Key;
  const period = last.t - first.t;
  const outside = t < first.t ? "before" : t > last.t ? "after" : null;
  const behaviour =
    outside === null || period <= 0 ? undefined : outside === "before" ? first.before : last.after;
  if (!behaviour) return within(keys, t);
  // Each cycle is closed on the keys' side: every boundary after the keys shows the last key's
  // value (as the last key itself does), every boundary before them the first key's.
  const after = outside === "after";
  const from = after ? last.t - t : t - first.t; // flicks back from the last key, or on from the first
  if (behaviour === "loop") {
    const d = modulo(from, period);
    return within(keys, after ? last.t - d : first.t + d);
  }
  if (behaviour === "pingPong") {
    const phase = modulo(after ? t - last.t : first.t - t, 2 * period);
    const d = phase <= period ? phase : 2 * period - phase;
    return within(keys, after ? last.t - d : first.t + d);
  }
  // continue: on from the end value at the end's slope.
  const end = outside === "before" ? first : last;
  const slope = endSlope(keys, outside as "before" | "after");
  const values = asArray(end.v).map((v, k) => v + (slope[k] ?? 0) * (t - end.t));
  return like(end.v, values);
}

/**
 * Puts a list's behaviours back on its end keys after an edit that may have reordered, added or
 * removed keys (the first key carries `before`, the last `after`). Changes the list in place.
 */
export function placeBehaviour(keys: Key[], behaviour = behaviourFound(keys)): Key[] {
  for (const key of keys) {
    delete key.before;
    delete key.after;
  }
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (first && behaviour.before !== "hold") first.before = behaviour.before;
  if (last && behaviour.after !== "hold") last.after = behaviour.after;
  return keys;
}

/** The behaviours a list carries on any of its keys (an edit may have moved its end keys). */
function behaviourFound(keys: readonly Key[]): { before: Extend; after: Extend } {
  return {
    before: keys.find((k) => k.before)?.before ?? "hold",
    after: keys.find((k) => k.after)?.after ?? "hold",
  };
}

/** True when the list does something other than hold on either side. */
export const cycles = (keys: readonly Key[]): boolean => {
  const { before, after } = behaviourOf(keys);
  return before !== "hold" || after !== "hold";
};

// --- editing that keeps the motion ---

const sorted = (keys: readonly Key[]) => [...keys].sort((a, b) => a.t - b.t);

/** Handle times are whole flicks in the stored project (1 flick is about 1.4 ns). */
const whole = (handle: [number, number]): [number, number] => [Math.round(handle[0]), handle[1]];

/** Keys as stored: handle times rounded to whole flicks. */
function stored(keys: Key[]): Key[] {
  for (const key of keys) {
    if (key.in) key.in = whole(key.in);
    if (key.out) key.out = whole(key.out);
  }
  return keys;
}

/** Writes out a key's derived ("auto") handles, so changing its neighbours cannot change them. */
function freeze(keys: Key[], i: number, sides: readonly ("in" | "out")[]): void {
  const key = keys[i];
  if (!key || key.ease !== "auto") return;
  for (const side of sides)
    if (key[side] === undefined && keys[side === "out" ? i + 1 : i - 1])
      key[side] = whole(autoHandle(keys, i, side));
}

/**
 * Adds a key at `t` without changing the motion: inside an eased span the curve is split exactly
 * (de Casteljau), and the handles the new neighbour would change are written out. A key already
 * at `t` is returned unchanged. Before the first or after the last key, the new key takes the
 * value shown there (held, or from the list's behaviour); a loop, ping-pong or continue then runs
 * over the longer list, so outside the old keys the motion is the one the new key asks for.
 * Returns new keys; the input is not changed.
 */
export function insertKey(input: readonly Key[], t: number): Key[] {
  const behaviour = behaviourOf(sorted(input));
  return placeBehaviour(insertInside(input, t), behaviour);
}

function insertInside(input: readonly Key[], t: number): Key[] {
  const keys = sorted(input).map((k) => ({ ...k }));
  if (keys.some((k) => k.t === t)) return keys;
  const i = spanAt(keys, t);
  const left = keys[i];
  const right = keys[i + 1];
  if (!left || !right) {
    // Outside the keys the value is held: a new key there holds it too. The end key it joins
    // gets its derived handle written out first.
    const end = left ?? right;
    if (!end) return keys;
    const at = left ? i : 0;
    freeze(keys, at, left ? ["in"] : ["out"]);
    // The end key's unused spatial tangent on that side would shape the new span: drop it.
    Reflect.deleteProperty(keys[at] as Key, left ? "pathOut" : "pathIn");
    const added: Key = { t, v: copy(valueAt(keys, t)), ease: left ? left.ease : "linear" };
    if (left && left.ease === "auto") added.ease = "bezier";
    return stored(sorted([...keys, added]));
  }
  const s = (t - left.t) / (right.t - left.t);
  const v = copy(valueAt(keys, t));
  // The two keys around the new one get a new neighbour: freeze their derived handles first.
  freeze(keys, i, ["in", "out"]);
  freeze(keys, i + 1, ["in", "out"]);
  if (left.ease === "hold" || left.ease === "linear") {
    const added: Key = { t, v, ease: left.ease };
    // A path keeps its shape: split it where the new key sits (S5.4).
    if (left.ease === "linear" && isCurvedSpan(left, right)) splitPath(left, added, right, s);
    return stored(sorted([...keys, added]));
  }

  // Split the span's curve at s.
  const curve = spanCurve(keys, i);
  const u = solveTime(curve, s);
  const lerp = (a: number, b: number) => a + (b - a) * u;
  const p1 = { x: curve.x1, y: curve.y1 };
  const p2 = { x: curve.x2, y: curve.y2 };
  const a = { x: lerp(0, p1.x), y: lerp(0, p1.y) };
  const b = { x: lerp(p1.x, p2.x), y: lerp(p1.y, p2.y) };
  const c = { x: lerp(p2.x, 1), y: lerp(p2.y, 1) };
  const d = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  const e = { x: b.x + (c.x - b.x) * u, y: b.y + (c.y - b.y) * u };
  const m = { x: d.x + (e.x - d.x) * u, y: d.y + (e.y - d.y) * u }; // the new key: (s, progress)
  const T = right.t - left.t;
  // Back to handles: time in flicks; progress as a share of each new span's own change.
  const leftShare = m.y; // progress reached at the new key
  const rightShare = 1 - m.y;
  const share = (value: number, total: number) => (Math.abs(total) < 1e-12 ? 0 : value / total);
  left.out = [a.x * T, share(a.y, leftShare)];
  const added: Key = {
    t,
    v,
    ease: "bezier",
    in: [(d.x - m.x) * T, share(d.y - m.y, leftShare)],
    out: [(e.x - m.x) * T, share(e.y - m.y, rightShare)],
  };
  right.in = [(c.x - 1) * T, share(c.y - 1, rightShare)];
  if (isCurvedSpan(left, right)) splitPath(left, added, right, m.y);
  if (left.ease === "auto") left.ease = "bezier";
  return stored(sorted([...keys, added]));
}

/**
 * Moves every key by `by` flicks (negative is earlier) and keeps only what lies from 0 on: a key
 * is added at 0 first (as `insertKey`), so the motion from 0 on is unchanged. A list with a
 * behaviour other than hold keeps all its keys (some then lie before 0). Used when a clip's
 * start moves later over its source (trim, split).
 */
export function shiftKeys(input: readonly Key[], by: number): Key[] {
  let keys = sorted(input).map((k) => ({ ...k, t: k.t - by }));
  if (keys.length === 0) return keys;
  // A looping, ping-ponging or continuing list keeps every key, also those now before the clip's
  // start: they still shape the motion after it, which cutting them would change.
  if (cycles(keys)) return stored(keys);
  if (keys.some((k) => k.t < 0)) {
    keys = insertKey(keys, 0);
    // The key at 0 no longer has a key before it: write out its leaving handle first.
    const zero = keys.findIndex((k) => k.t === 0);
    freeze(keys, zero, ["out"]);
    keys = keys.filter((k) => k.t >= 0);
    const first = keys[0];
    if (first) delete first.in;
  }
  return stored(keys);
}

/** A key's value for one frame, at its clip time. */
export interface FrameValue {
  t: number;
  v: KeyValue;
}

/**
 * Linear keys through a value at every frame, without the ones a straight line between their
 * neighbours already gives (held stretches, the sides of a pulse). What is left out differs from
 * the line by rounding only: at most 1e-12 of the largest value. One pass (a "swinging door": the
 * range of slopes from the last kept key that pass within that of every value since).
 */
export function thinKeys(frames: readonly FrameValue[]): Key[] {
  const out: Key[] = [];
  const keep = (f: FrameValue) => out.push({ t: f.t, v: copy(f.v), ease: "linear" });
  const first = frames[0];
  if (!first) return out;
  keep(first);
  const size = asArray(first.v).length;
  let largest = 0;
  for (const f of frames) for (const x of asArray(f.v)) largest = Math.max(largest, Math.abs(x));
  const slack = largest * 1e-12;
  let anchor = first;
  let lo: number[] = new Array<number>(size).fill(-Infinity);
  let hi: number[] = new Array<number>(size).fill(Infinity);
  for (let i = 1; i < frames.length; i++) {
    const last = frames[i - 1] as FrameValue;
    const at = frames[i] as FrameValue;
    const slopes = (from: FrameValue, by = 0) =>
      asArray(at.v).map((x, k) => (x - (asArray(from.v)[k] as number) + by) / (at.t - from.t));
    if (slopes(anchor).some((m, k) => m < (lo[k] as number) || m > (hi[k] as number))) {
      keep(last);
      anchor = last;
      lo = new Array<number>(size).fill(-Infinity);
      hi = new Array<number>(size).fill(Infinity);
    }
    const least = slopes(anchor, -slack);
    const most = slopes(anchor, slack);
    lo = lo.map((m, k) => Math.max(m, least[k] as number));
    hi = hi.map((m, k) => Math.min(m, most[k] as number));
  }
  if (frames.length > 1) keep(frames[frames.length - 1] as FrameValue);
  return out;
}

/**
 * A property's keys with the stretch `frames` covers (a value for every frame, `frame` flicks
 * apart) replaced by those values, the motion of every other frame of the clip unchanged. `own`
 * are its keys (none: it holds `base`). The keys outside keep their easing; a key is added on the
 * frame either side to keep the motion up to there. A list that loops, ping-pongs or continues
 * cannot keep doing so around the new keys, so what it showed is written out, also as a value for
 * every frame. Keys left over past the clip's ends on a side the stretch reaches are dropped.
 */
export function replaceFrames(
  own: readonly Key[] | undefined,
  base: KeyValue,
  frames: readonly FrameValue[],
  frame: number,
  duration: number,
): Key[] {
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (!first || !last) return own ? [...own] : [];
  const list = own && own.length > 0 ? sorted(own).map((k) => ({ ...k })) : null;
  const left = Math.max(0, first.t - frame); // the last frame before, when there is one
  const right = last.t + frame; // the first frame after
  const before = first.t > 0;
  const after = right < duration;
  const baked = thinKeys(frames);
  if (!list)
    return [
      ...(before ? [{ t: left, v: copy(base), ease: "linear" } as Key] : []),
      ...baked,
      ...(after ? [{ t: right, v: copy(base), ease: "linear" } as Key] : []),
    ];
  const shown = (t: number): FrameValue => ({ t, v: copy(undrivenAt(list, t)) });
  if (cycles(list)) {
    const early: FrameValue[] = [];
    for (let t = first.t - frame; t > 0; t -= frame) early.unshift(shown(t));
    if (before) early.unshift(shown(0));
    const late: FrameValue[] = [];
    for (let t = right; t < duration; t += frame) late.push(shown(t));
    return [...thinKeys(early), ...baked, ...thinKeys(late)];
  }
  let head: Key[] = [];
  if (before) {
    const keys = insertKey(list, left);
    const i = keys.findIndex((k) => k.t === left);
    freeze(keys, i, ["in"]);
    const edge = keys[i] as Key;
    Reflect.deleteProperty(edge, "pathOut");
    // Straight to the first new key: its old handle was made for another span.
    if (edge.ease === "auto" || edge.ease === "bezier") edge.out = [(first.t - left) / 3, 1 / 3];
    else delete edge.out;
    head = keys.slice(0, i + 1);
  }
  let tail: Key[] = [];
  if (after) {
    const keys = insertKey(list, right);
    const i = keys.findIndex((k) => k.t === right);
    freeze(keys, i, ["out"]);
    const edge = keys[i] as Key;
    delete edge.in;
    Reflect.deleteProperty(edge, "pathIn");
    tail = keys.slice(i);
  }
  return stored([...head, ...baked, ...tail]);
}

/** The ease presets of the keyframe menu, applied to the key at index `i`. */
export type EasePreset = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "auto" | "hold";

/**
 * Applies a preset: "ease in" slows the arrival at the key, "ease out" the departure from it,
 * "ease in-out" both; "linear" and "hold" shape the span after the key; "auto" is smooth through
 * it. Returns new keys.
 */
export function applyEase(input: readonly Key[], i: number, preset: EasePreset): Key[] {
  const keys = sorted(input).map((k) => ({ ...k }));
  const key = keys[i];
  if (!key) return keys;
  const before = keys[i - 1];
  const after = keys[i + 1];
  delete key.in;
  delete key.out;
  if (preset === "linear" || preset === "hold" || preset === "auto") {
    key.ease = preset;
    return stored(keys);
  }
  key.ease = "bezier";
  const slowIn = preset === "ease-in" || preset === "ease-in-out";
  const slowOut = preset === "ease-out" || preset === "ease-in-out";
  if (before) key.in = slowIn ? [-(key.t - before.t) / 3, 0] : [-(key.t - before.t) / 3, -1 / 3];
  if (after) key.out = slowOut ? [(after.t - key.t) / 3, 0] : [(after.t - key.t) / 3, 1 / 3];
  // The span arriving here is shaped by the key before: it must ease too, not run straight.
  if (before && before.ease === "linear" && slowIn) {
    before.ease = "bezier";
    before.out = [(key.t - before.t) / 3, 1 / 3];
  }
  return stored(keys);
}

/** A cubic Bézier easing [x1, y1, x2, y2] (as CSS writes one): x in 0..1, y may overshoot. */
export type BezierCurve = readonly [number, number, number, number];

/** The named easings of pack items (transitions, animation presets) as Bézier curves. */
export const NAMED_EASINGS: Readonly<Record<string, BezierCurve>> = {
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
};

/**
 * Shapes the span after key `i` with a Bézier easing (a curve preset, S3.10): the key eases
 * "bezier" with an `out` handle and the next key gets the matching `in` handle, so progress over
 * the span follows the curve. The last key has no span after it: nothing changes.
 */
export function applyBezier(input: readonly Key[], i: number, curve: BezierCurve): Key[] {
  const keys = sorted(input).map((k) => ({ ...k }));
  const key = keys[i];
  const after = keys[i + 1];
  if (!key || !after) return keys;
  const span = after.t - key.t;
  const [x1, y1, x2, y2] = curve;
  key.ease = "bezier";
  key.out = [x1 * span, y1];
  after.in = [-(1 - x2) * span, y2 - 1];
  return stored(keys);
}
