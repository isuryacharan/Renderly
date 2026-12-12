// Driven properties as data the evaluator can run anywhere (S7.6, decision 0044). A property with
// an expression keeps its key list; the list's first key also carries a `drive`: the parsed
// expression and a copy of every property it reads. `valueAt` runs it, so the compositor, text,
// motion blur, the mix and the inspector read a driven property exactly as they read a keyed one,
// without looking up another clip.
//
// `links.ts` makes these from a project; nothing here is ever stored. Pure and small: it runs in
// the render worker and in the AudioWorklet.

import { evaluateTree, type ExpressionFunction, type Node } from "@renderly/expr/tree";
import { undrivenAt, valueAt, type Key, type KeyValue } from "./keyframes";
import { FLICKS_PER_SECOND } from "./time";

/** A copy of one property another reads. */
export interface DriveSource {
  /** Its keys (with its own drive, when it is driven too); none: `value` throughout. */
  keys?: Key[];
  /** Which element of a pair it is, when its keys hold pairs. */
  axis?: 0 | 1;
  value: number;
  /**
   * The reader's clip time plus `shift` is the source's clip time (both starts and the link's
   * delay), clamped to the source's span, `from` to `to`.
   */
  shift: number;
  from?: number;
  to?: number;
}

export interface Drive {
  tree: Node;
  links: Record<string, DriveSource>;
  /** Flicks in a frame of the property's sequence. */
  frame: number;
  /** Added to the clip time `time`, `frame` and `wiggle` see: what a split or trim cut off. */
  offset: number;
  /** Seeds `wiggle`. */
  seed: number;
  /** The property's own range: an expression never leaves it. */
  min?: number;
  max?: number;
}

/** The names every property expression can read besides its links. */
export const EXPRESSION_VARIABLES = ["value", "time", "frame"] as const;

/** Functions only property expressions have (packs do not). */
export const PROPERTY_FUNCTIONS: readonly ExpressionFunction[] = [
  {
    name: "wiggle",
    minArgs: 2,
    maxArgs: 2,
    description:
      "wiggle(freq, amp): smooth random movement between -amp and amp, about freq times a second. Add it to value.",
  },
  {
    name: "seconds",
    minArgs: 1,
    maxArgs: 1,
    description: "seconds(frames): how long that many frames of the sequence last, in seconds.",
  },
  {
    name: "frames",
    minArgs: 1,
    maxArgs: 1,
    description: "frames(seconds): how many frames of the sequence fit in that many seconds.",
  },
];

/** The "lowbias32" integer hash, as the pack prelude's `rl_hash` (decision 0044). */
function lowbias32(x: number): number {
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** A value in [-1, 1) for a whole number and a seed: the hash's top 24 bits, as `rl_random01`. */
const lattice = (n: number, seed: number) =>
  ((lowbias32((n | 0) ^ lowbias32(seed)) >>> 8) / 16_777_216) * 2 - 1;

/** Value noise: -1 to 1, smooth, the same for the same `x` and `seed` everywhere. */
export function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const a = lattice(i, seed);
  return a + (lattice(i + 1, seed) - a) * u;
}

/** One number of a copied source at the reader's clip time `t`. */
export function readSource(source: DriveSource, t: number): number {
  let at = t + source.shift;
  if (source.from !== undefined) at = Math.max(source.from, at);
  if (source.to !== undefined) at = Math.min(source.to, at);
  if (!source.keys || source.keys.length === 0) return source.value;
  const value = valueAt(source.keys, at);
  return typeof value === "number" ? value : (value[source.axis ?? 0] ?? source.value);
}

/** A drive's result at clip time `t`; `value` is the property's own value there. */
export function driveAt(drive: Drive, value: number, t: number): number {
  const local = t + drive.offset;
  const seconds = local / FLICKS_PER_SECOND;
  const values: Record<string, number> = {
    value,
    time: seconds,
    // Whole frames: a hair under a boundary (a resampled time) still counts as on it.
    frame: Math.floor(local / drive.frame + 1e-6),
  };
  for (const name of Object.keys(drive.links))
    values[name] = readSource(drive.links[name] as DriveSource, t);
  const result = evaluateTree(drive.tree, values, (fn, args) => {
    const x = args[0] ?? 0;
    if (fn === "wiggle") return noise1(seconds * x, drive.seed) * (args[1] ?? 0);
    if (fn === "seconds") return (x * drive.frame) / FLICKS_PER_SECOND;
    if (fn === "frames") return (x * FLICKS_PER_SECOND) / drive.frame;
    return 0;
  });
  return Math.min(drive.max ?? Infinity, Math.max(drive.min ?? -Infinity, result));
}

/** A driven list's value at clip time `t`: its own value, with each driven element replaced. */
export function drivenAt(keys: readonly Key[], t: number): KeyValue {
  const own = undrivenAt(keys, t);
  const drives = keys[0]?.drive ?? [];
  if (typeof own === "number") return drives[0] ? driveAt(drives[0], own, t) : own;
  return own.map((v, i) => {
    const drive = drives[i];
    return drive ? driveAt(drive, v, t) : v;
  });
}
