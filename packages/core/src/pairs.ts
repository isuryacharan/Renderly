// Separated pairs (S5.3): the transform's position, scale and anchor are pairs [x, y] keyed
// together by default, sharing one list of keys and so one timing. A pair named in the
// transform's `separated` list (schema version 22) has a key list per axis instead, under
// "position.x" and "position.y", each with its own times and curves; an axis without keys takes
// the stored pair's element. Pure; used by the keyframe commands, `component.setMany`, the
// evaluator and the inspector.
//
// Separating writes out every derived handle first (an "auto" key's handle depends on both
// elements of its neighbours), then gives each axis a copy of the list: each axis then moves
// exactly as before. Rejoining puts both axes' keys at the union of their times (`insertKey`, which
// keeps the motion) and merges each span: exactly when the two axes share the span's shape, or one
// of them does not move in it; otherwise the axes move with different timing, which one list
// cannot hold, and the join is refused.

import {
  behaviourOf,
  curveProgress,
  insertKey,
  placeBehaviour,
  spanCurve,
  valueAt,
  type Curve,
  type Key,
} from "./keyframes";

/** Pairs that can be separated, per component type. */
export const SEPARABLE: Readonly<Record<string, readonly string[]>> = {
  transform: ["position", "scale", "anchor"],
};

export const AXES = ["x", "y"] as const;
export type Axis = (typeof AXES)[number];

/** "position.x" → { pair: "position", index: 0 }; null for anything else. */
export function axisOf(field: string): { pair: string; index: 0 | 1 } | null {
  const match = /^([A-Za-z]+)\.([xy])$/.exec(field);
  if (!match) return null;
  return { pair: match[1] as string, index: match[2] === "x" ? 0 : 1 };
}

/** The field of one axis of a pair: ("position", 1) → "position.y". */
export const axisField = (pair: string, index: number): string =>
  `${pair}.${index === 0 ? "x" : "y"}`;

/** True when `pair` can be separated on a component of `type`. */
export const isSeparable = (type: string, pair: string): boolean =>
  (SEPARABLE[type] ?? []).includes(pair);

interface Holder {
  separated?: readonly string[];
  keys?: Record<string, Key[]>;
  [field: string]: unknown;
}

/** True when the component keys `pair` per axis. */
export const isSeparated = (component: Holder, pair: string): boolean =>
  component.separated?.includes(pair) ?? false;

/**
 * The key-list names a keyframe command acts on for `field`: a separated pair named whole stands
 * for both of its axes (a section's group key keys both); everything else is itself.
 */
export function keyFields(component: Holder, field: string): string[] {
  return isSeparated(component, field) ? [axisField(field, 0), axisField(field, 1)] : [field];
}

/** The stored (unkeyed) pair a field belongs to, as [x, y]. */
function storedPair(component: Holder, pair: string): [number, number] {
  const value = component[pair];
  return Array.isArray(value) ? [Number(value[0] ?? 0), Number(value[1] ?? 0)] : [0, 0];
}

/**
 * A pair's value at clip time `t`, from its keys however they are kept (one list, or one per
 * axis), else as stored.
 */
export function pairAt(component: Holder, pair: string, t: number): [number, number] {
  const base = storedPair(component, pair);
  if (isSeparated(component, pair)) {
    const at = (index: 0 | 1) => {
      const list = component.keys?.[axisField(pair, index)];
      return list && list.length > 0 ? (valueAt(list, t) as number) : base[index];
    };
    return [at(0), at(1)];
  }
  const list = component.keys?.[pair];
  if (!list || list.length === 0) return base;
  const value = valueAt(list, t);
  return Array.isArray(value) ? [value[0] ?? base[0], value[1] ?? base[1]] : base;
}

// --- separating and joining ---

/** A copy of the keys with every handle written out, so each one reads the same alone. */
function explicit(input: readonly Key[]): Key[] {
  const keys = input.map((k) => ({ ...k }));
  // The handles every span uses, worked out on the list as it is (before any is written).
  const spans = keys.slice(0, -1).map((key, i) => {
    const right = keys[i + 1] as Key;
    if (key.ease === "hold" || key.ease === "linear") return null;
    return { curve: spanCurve(input, i), T: right.t - key.t };
  });
  spans.forEach((span, i) => {
    if (!span) return;
    const left = keys[i] as Key;
    const right = keys[i + 1] as Key;
    left.out = whole([span.curve.x1 * span.T, span.curve.y1]);
    right.in = whole([(span.curve.x2 - 1) * span.T, span.curve.y2 - 1]);
  });
  // A written handle is used whatever the key's ease: "auto" says nothing more once both are out.
  return keys;
}

const whole = (handle: [number, number]): [number, number] => [Math.round(handle[0]), handle[1]];

/** One axis of a pair's keys: the same times, eases and handles, the element's values. */
function axisKeys(keys: readonly Key[], index: 0 | 1): Key[] {
  return keys.map((key) => {
    const axis: Key = { ...key, v: Array.isArray(key.v) ? (key.v[index] ?? 0) : key.v };
    if (key.in) axis.in = [...key.in];
    if (key.out) axis.out = [...key.out];
    return axis;
  });
}

/** A pair's one list of keys as one list per axis; each axis moves exactly as before. */
export function separateKeys(keys: readonly Key[]): [Key[], Key[]] {
  const out = explicit(keys);
  return [axisKeys(out, 0), axisKeys(out, 1)];
}

/** Why two axes cannot be joined, or the joined keys (null when neither axis has keys). */
export type JoinResult = { ok: true; keys: Key[] | null } | { ok: false; at: number };

/** The shape of one span: how progress runs over it. */
type Shape = { kind: "hold" } | { kind: "linear" } | { kind: "curve"; curve: Curve };

function shapeOf(keys: readonly Key[], i: number): Shape {
  const left = keys[i] as Key;
  if (left.ease === "hold") return { kind: "hold" };
  if (left.ease === "linear") return { kind: "linear" };
  return { kind: "curve", curve: spanCurve(keys, i) };
}

/** True when two shapes move the same way (sampled, so a linear curve equals "linear"). */
function sameShape(a: Shape, b: Shape): boolean {
  if (a.kind === "hold" || b.kind === "hold") return a.kind === b.kind;
  const progress = (shape: Shape, s: number) =>
    shape.kind === "curve" ? curveProgress(shape.curve, s) : s;
  for (let k = 1; k < 16; k++) {
    const s = k / 16;
    if (Math.abs(progress(a, s) - progress(b, s)) > 1e-9) return false;
  }
  return true;
}

/**
 * Two axes' keys as one pair list, keeping the motion; `base` is the stored pair, for an axis
 * without keys. Refused (with the timeline time of the first span that differs, in clip time)
 * when both axes move in a span with different timing.
 */
export function joinKeys(
  xs: readonly Key[] | undefined,
  ys: readonly Key[] | undefined,
  base: readonly [number, number],
): JoinResult {
  const hasX = (xs?.length ?? 0) > 0;
  const hasY = (ys?.length ?? 0) > 0;
  if (!hasX && !hasY) return { ok: true, keys: null };
  const constant = (v: number, like: readonly Key[]): Key[] =>
    like.map((k) => ({ t: k.t, v, ease: "linear" }));
  // Outside the keys (S5.2) the joined list behaves as the keyed axes did. Two keyed axes that
  // behave differently, or cycle or continue from different end keys, are not one list.
  const bx = hasX ? behaviourOf(xs as Key[]) : null;
  const by = hasY ? behaviourOf(ys as Key[]) : null;
  if (bx && by) {
    const xl = xs as Key[];
    const yl = ys as Key[];
    const firstX = (xl[0] as Key).t;
    const firstY = (yl[0] as Key).t;
    const lastX = (xl[xl.length - 1] as Key).t;
    const lastY = (yl[yl.length - 1] as Key).t;
    if (bx.before !== by.before || (bx.before !== "hold" && firstX !== firstY))
      return { ok: false, at: Math.min(firstX, firstY) };
    if (bx.after !== by.after || (bx.after !== "hold" && lastX !== lastY))
      return { ok: false, at: Math.min(lastX, lastY) };
  }
  const behaviour = bx ?? by ?? { before: "hold" as const, after: "hold" as const };
  let x = hasX ? explicit(xs as Key[]) : constant(base[0], ys as Key[]);
  let y = hasY ? explicit(ys as Key[]) : constant(base[1], xs as Key[]);
  const times = [...new Set([...x, ...y].map((k) => k.t))].sort((a, b) => a - b);
  for (const t of times) {
    x = insertKey(x, t);
    y = insertKey(y, t);
  }
  // Every handle written: the merge below reads each span alone.
  x = explicit(x);
  y = explicit(y);
  const joined: Key[] = times.map((t, i) => ({
    t,
    v: [(x[i] as Key).v as number, (y[i] as Key).v as number],
    ease: "linear",
  }));
  for (let i = 0; i < times.length - 1; i++) {
    const still = (keys: Key[]) => (keys[i] as Key).v === (keys[i + 1] as Key).v;
    const sx = shapeOf(x, i);
    const sy = shapeOf(y, i);
    // An axis that does not move in a span takes the other's shape there.
    const from = still(x) ? y : still(y) ? x : sameShape(sx, sy) ? x : null;
    if (!from) return { ok: false, at: times[i] as number };
    const shape = from === x ? sx : sy;
    const left = joined[i] as Key;
    const right = joined[i + 1] as Key;
    if (shape.kind === "curve") {
      left.ease = "bezier";
      left.out = [...((from[i] as Key).out as [number, number])];
      right.in = [...((from[i + 1] as Key).in as [number, number])];
    } else left.ease = shape.kind;
  }
  return { ok: true, keys: placeBehaviour(joined, behaviour) };
}
