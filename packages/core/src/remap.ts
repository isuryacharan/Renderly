// Time remap (S9.6, decision 0056): a clip whose source time is keyed over its own time.
//
// The `remap` component is then the clip's only source of timing. Its `time` keys hold absolute
// source times (of the media, or of a compound clip's nested sequence) in whole flicks, and the
// clip stores `in` 0, speed 1, no speed curve and no `reverse`. Outside the source the value is
// held at its first or last moment.
//
// The keys are never cut: trims and splits only move them with the clip, so some may lie before
// its start or after its end, and every frame stays exactly as it was.
//
// `remapPieces` cuts a clip into stretches that run one way (forwards, held, backwards). Core
// lowers each stretch as a clip of its own (evaluate.ts, evaluate-audio.ts), so nothing that reads
// footage ever meets a time that turns.

import { original, type Draft } from "immer";
import { keyedTime, type Clock, type ClockStep } from "./clock";
import { behaviourOf, spanCurve, undrivenAt, type Key } from "./keyframes";
import type { Clip, Project } from "./schema";
import { clipOffset, type ClipTiming } from "./timemap";

export interface RemapComponent {
  type: "remap";
  /** Source time shown where there are no keys: the whole clip holds it. */
  time: number;
  keys?: { time?: Key[] } & Record<string, Key[]>;
}

type WithComponents = { components: readonly unknown[] };

/** A clip's time remap, when it has one. */
export const remapOf = (clip: WithComponents): RemapComponent | undefined =>
  (clip.components as { type: string }[]).find((c) => c.type === "remap") as
    RemapComponent | undefined;

export const isRemapped = (clip: WithComponents): boolean => remapOf(clip) !== undefined;

/** The keys of a remap; one that holds its `time` when it has none. */
export function remapKeys(remap: RemapComponent): Key[] {
  const keys = remap.keys?.time;
  return keys?.length ? keys : [{ t: 0, v: remap.time, ease: "hold" }];
}

/** The source time a remapped clip shows at clip time `t`, inside a source `length` long. */
export const remapAt = (remap: RemapComponent, t: number, length = Infinity): number =>
  keyedTime(remapKeys(remap), t, length - 1);

/** A remap as one step of a clock (clip time in, source time out). */
export const remapStep = (remap: RemapComponent, length = Infinity): ClockStep => ({
  keys: remapKeys(remap),
  ...(Number.isFinite(length) ? { max: Math.max(0, length - 1) } : {}),
  at: 0,
  rate: 1,
});

/** A remapped clip's timing: its source offset from `in` (0) is its source time. */
export function remapTiming(remap: RemapComponent, duration: number): ClipTiming {
  const map: Clock = { from: 0, at: 0, rate: 1, map: [remapStep(remap)] };
  return { duration, span: Math.abs(remapAt(remap, duration) - remapAt(remap, 0)), map };
}

/** Read backwards, frame edges have a millisecond of slack (media time.ts, decision 0052). */
export const REVERSE_SLACK = 705_600;

// --- stretches ---

/** A stretch of a clip, [from, to) in clip time, whose source time runs one way. */
export interface RemapPiece {
  from: number;
  to: number;
  /** 1 forwards, 0 held, -1 backwards. */
  direction: 1 | 0 | -1;
}

/** Times inside the span from key `i` to the next where its value turns, in clip time. */
function turns(keys: readonly Key[], i: number): number[] {
  const left = keys[i] as Key;
  const right = keys[i + 1] as Key;
  if (left.ease === "hold" || left.ease === "linear") return [];
  const { x1, y1, x2, y2 } = spanCurve(keys, i);
  // Progress (0, y1, y2, 1) has slope 3 (a u² + b u + c).
  const a = 3 * y1 - 3 * y2 + 1;
  const b = 2 * y2 - 4 * y1;
  const c = y1;
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const d = b * b - 4 * a * c;
    if (d > 0) {
      // The stable form: no difference of nearly equal numbers.
      const q = -(b + (b >= 0 ? 1 : -1) * Math.sqrt(d)) / 2;
      roots.push(q / a);
      if (q !== 0) roots.push(c / q);
    }
  }
  return roots
    .filter((u) => u > 0 && u < 1)
    .map((u) => {
      const v = 1 - u;
      const x = 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u;
      return Math.round(left.t + x * (right.t - left.t));
    });
}

const number = (v: Key["v"]) => (typeof v === "number" ? v : (v[0] ?? 0));

/** Whole times in (0, duration) that cut the keys' map into stretches that run one way. */
function breaks(keys: readonly Key[], duration: number, max: number): number[] {
  const first = keys[0] as Key;
  const last = keys[keys.length - 1] as Key;
  const inside = new Set<number>();
  for (const key of keys) inside.add(key.t);
  for (let i = 0; i + 1 < keys.length; i++) for (const t of turns(keys, i)) inside.add(t);
  const found = new Set<number>([0, duration]);
  const add = (t: number) => {
    if (t > 0 && t < duration) found.add(t);
  };
  for (const t of inside) add(t);
  const period = last.t - first.t;
  const { before, after } = behaviourOf(keys);
  // A cycle's times, and the flick after each: a loop shows the last key on its boundary and starts
  // again right after it, and a hold played backwards (ping-pong) jumps right after its key.
  const cycle = (t: number) => {
    add(t);
    add(t + 1);
  };
  if (period > 0)
    for (const side of ["before", "after"] as const) {
      const behaviour = side === "before" ? before : after;
      if (behaviour !== "loop" && behaviour !== "pingPong") continue;
      const [from, to] = side === "before" ? [0, first.t] : [last.t, duration];
      for (let k = Math.floor((from - last.t) / period); k * period + first.t < to; k++) {
        if (k === 0) continue;
        const shift = k * period;
        // Ping-pong runs every other cycle the other way.
        const turned = behaviour === "pingPong" && Math.abs(k) % 2 === 1;
        for (const t of inside) cycle(turned ? first.t + last.t - t + shift : t + shift);
      }
      cycle(side === "before" ? first.t : last.t);
    }
  // Where the value meets the source's first or last moment it stops and is held.
  const sorted = [...found].sort((a, b) => a - b);
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i] as number;
    const b = (sorted[i + 1] as number) - 1;
    const va = number(undrivenAt(keys, a));
    const vb = number(undrivenAt(keys, b));
    for (const limit of [0, max]) {
      if (va > limit === vb > limit || !Number.isFinite(limit)) continue;
      let lo = a;
      let hi = b;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (number(undrivenAt(keys, mid)) > limit === va > limit) lo = mid;
        else hi = mid;
      }
      add(hi);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** A curve worked out twice may differ by this much, in flicks: not a turn. */
const NOISE = 32;

/** Samples of a stretch between keys when its speed is looked at. */
const SPEED_SAMPLES = 16;

/**
 * The stretches of a remapped clip `duration` long over a source `length` long, in order and end
 * to end. With `fastest`, stretches that pass more source than that per clip time count as held
 * (the sound is silent there, decision 0056).
 */
export function remapPieces(
  keys: readonly Key[],
  duration: number,
  length = Infinity,
  fastest = Infinity,
): RemapPiece[] {
  const max = Math.max(0, length - 1);
  const value = (t: number) => keyedTime(keys, t, max);
  const cuts = breaks(keys, duration, max);
  const out: (RemapPiece & { end: number; fast: boolean })[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i] as number;
    const to = cuts[i + 1] as number;
    const a = value(from);
    const b = value(to - 1);
    const last = out[out.length - 1];
    // A single flick (a loop's boundary) goes with the stretch before it when it carries it on.
    const step = last && to - from === 1 ? b - last.end : b - a;
    let direction: RemapPiece["direction"] = step > 0 ? 1 : step < 0 ? -1 : 0;
    if (last && to - from === 1 && direction !== last.direction) direction = 0;
    let fast = false;
    if (direction !== 0 && Number.isFinite(fastest) && to - from > 1) {
      const span = to - 1 - from;
      let at = a;
      for (let k = 1; k <= SPEED_SAMPLES && !fast; k++) {
        const next = value(from + Math.round((span * k) / SPEED_SAMPLES));
        fast = Math.abs(next - at) > (fastest * span) / SPEED_SAMPLES + NOISE;
        at = next;
      }
    }
    if (fast) direction = 0;
    const meets =
      last !== undefined &&
      last.direction === direction &&
      last.fast === fast &&
      (fast ||
        (direction > 0
          ? a >= last.end - NOISE
          : direction < 0
            ? a <= last.end + NOISE
            : a === last.end));
    if (last && meets) {
      last.to = to;
      last.end = b;
    } else out.push({ from, to, direction, end: b, fast });
  }
  // A sliver that differs from what is before it by rounding alone is no stretch of its own.
  const kept: (RemapPiece & { end: number })[] = [];
  for (const { from, to, direction, end } of out) {
    const last = kept[kept.length - 1];
    if (
      last &&
      to - from < REVERSE_SLACK &&
      Math.abs(value(from) - last.end) <= NOISE &&
      Math.abs(end - last.end) <= NOISE
    )
      last.to = to;
    else if (
      last &&
      kept.length === 1 &&
      last.to < REVERSE_SLACK &&
      Math.abs(value(0) - last.end) <= NOISE &&
      Math.abs(value(from) - last.end) <= NOISE
    )
      kept[0] = { from: 0, to, direction, end };
    else kept.push({ from, to, direction, end });
  }
  return kept.map(({ from, to, direction }) => ({ from, to, direction }));
}

/** Every clip time in [0, duration) at which a remapped clip comes to source time `s`. */
export function remapTimes(remap: RemapComponent, duration: number, s: number): number[] {
  const keys = remapKeys(remap);
  const out: number[] = [];
  for (const { from, to, direction } of remapPieces(keys, duration)) {
    const a = keyedTime(keys, from);
    const b = keyedTime(keys, to - 1);
    if (s < Math.min(a, b) || s > Math.max(a, b)) continue;
    if (direction === 0) {
      if (s === a && (out.length === 0 || out[out.length - 1] !== from)) out.push(from);
      continue;
    }
    let lo = from;
    let hi = to - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const v = keyedTime(keys, mid);
      if (direction > 0 ? v >= s : v <= s) hi = mid;
      else lo = mid + 1;
    }
    // A turning point belongs to both stretches: one time.
    if (out.length === 0 || lo - (out[out.length - 1] as number) > 1) out.push(lo);
  }
  return out;
}

/** The earliest and latest source times a remapped clip shows. */
export function remapRange(
  remap: RemapComponent,
  duration: number,
  length = Infinity,
): [number, number] {
  const keys = remapKeys(remap);
  let low = Infinity;
  let high = -Infinity;
  for (const { from, to } of remapPieces(keys, duration, length))
    for (const t of [from, to - 1]) {
      const v = keyedTime(keys, t, length - 1);
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
  return [low, high];
}

// --- played the other way ---

/**
 * How much earlier in reversed source time a stretch played against its file reads, so that at
 * source time `s` it shows the frame forwards playback shows there: just past the decoder's slack
 * for the nearest frame; one source frame when pictures are made between frames, since the pair
 * is then the same one the other way round.
 */
export const turnedLead = (interpolation: string | undefined, frame: number): number =>
  interpolation === "blend" || interpolation === "flow" ? frame : REVERSE_SLACK + 1;

// --- keys from a clip's timing ---

/**
 * Keys whose value follows `value` over [0, duration] within `tolerance` flicks: eased spans with
 * the speeds `speed` at their ends, cut in half until they fit. `at` are times that must have a
 * key (where the speed has a corner).
 */
export function fitKeys(
  value: (t: number) => number,
  speed: (t: number) => number,
  duration: number,
  at: readonly number[],
  tolerance: number,
): Key[] {
  const times = [0, ...at.map(Math.round).filter((t) => t > 0 && t < duration), duration];
  const unique = [...new Set(times)].sort((a, b) => a - b);
  const keys: Key[] = [{ t: 0, v: Math.round(value(0)), ease: "bezier" }];
  const span = (a: Key, b: Key): [Key, Key] => {
    const T = b.t - a.t;
    const change = number(b.v) - number(a.v);
    const third = Math.round(T / 3);
    if (change === 0) return [{ ...a, ease: "linear" }, b];
    // The speeds just inside the span, so a corner at a key belongs to the right side.
    return [
      { ...a, ease: "bezier", out: [third, (speed(a.t + 1) * third) / change] },
      { ...b, in: [-third, (-speed(b.t - 1) * third) / change] },
    ];
  };
  const fits = (a: Key, b: Key) => {
    const pair = span(a, b);
    for (let k = 1; k < 12; k++) {
      const t = a.t + Math.round(((b.t - a.t) * k) / 12);
      if (Math.abs(number(undrivenAt(pair, t)) - value(t)) > tolerance) return false;
    }
    return true;
  };
  const reach = (to: number, depth: number) => {
    const a = keys[keys.length - 1] as Key;
    const b: Key = { t: to, v: Math.round(value(to)), ease: "bezier" };
    const mid = Math.round((a.t + to) / 2);
    if (depth < 8 && mid > a.t && mid < to && !fits(a, b)) {
      reach(mid, depth + 1);
      reach(to, depth + 1);
      return;
    }
    const [left, right] = span(a, b);
    keys[keys.length - 1] = left;
    keys.push(right);
  };
  for (const to of unique.slice(1)) reach(to, 0);
  return keys;
}

// --- the rules a remapped clip keeps ---

/** What is wrong with a remapped clip, or null (the project check). */
export function remapProblem(
  clip: Pick<Clip, "media" | "sequence" | "in" | "speed"> & WithComponents,
): string | null {
  const remap = remapOf(clip);
  if (!remap) return null;
  const types = (clip.components as { type: string; curve?: unknown }[]).filter(
    (c) => c.type === "captions" || c.type === "reverse" || (c.type === "speed" && c.curve),
  );
  if (
    clip.media === undefined &&
    clip.sequence === undefined &&
    !types.some((c) => c.type === "captions")
  )
    return "has a time remap but no source to remap";
  if (clip.in !== 0 || clip.speed !== 1) return "has a time remap, so its in is 0 and its speed 1";
  if (types.some((c) => c.type !== "captions"))
    return "has a time remap and another timing (a speed curve or reverse)";
  for (const key of remap.keys?.time ?? [])
    if (typeof key.v !== "number" || !Number.isInteger(key.v) || key.v < 0)
      return "has a time remap whose keys are not whole source times";
  return null;
}

type DProject = Draft<Project>;

/**
 * After every command (decision 0056): the keys of a remap hold whole, positive source times, and
 * a change to one clip's keys is made on its linked partners whose keys were the same.
 */
export function settleRemaps(project: DProject, before: Project | undefined): void {
  type Found = { clip: Clip; remap: RemapComponent; group?: string };
  for (const sequence of project.sequences) {
    const found: Found[] = [];
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        const remap = remapOf(clip);
        if (!remap) continue;
        const link = (clip.components as { type: string; group?: string }[]).find(
          (c) => c.type === "link",
        );
        found.push({
          clip: clip as Clip,
          remap,
          ...(link?.group !== undefined ? { group: link.group } : {}),
        });
        const whole = (v: number) => Math.max(0, Math.round(v));
        if (whole(remap.time) !== remap.time) remap.time = whole(remap.time);
        for (const key of remap.keys?.time ?? [])
          if (typeof key.v === "number" && whole(key.v) !== key.v) key.v = whole(key.v);
      }
    if (!before || !found.some((f) => f.group !== undefined)) continue;
    const old = new Map(
      before.sequences
        .find((s) => s.id === sequence.id)
        ?.tracks.flatMap((t) => t.clips.map((c) => [c.id, c as Clip] as const)) ?? [],
    );
    const at = (clip: Clip, remap: RemapComponent) =>
      JSON.stringify(remap.keys?.time?.map((k) => ({ ...k, t: k.t + clip.start })) ?? remap.time);
    for (const { clip, remap, group } of found) {
      const was = old.get(clip.id);
      const oldRemap = was && remapOf(was);
      // Trims, splits and moves change where the clip is, not its keys' times: no key edit.
      if (!was || !oldRemap || group === undefined) continue;
      const own = at(was, oldRemap);
      if (was.start !== clip.start || own === at(clip, remap)) continue;
      for (const other of found) {
        const otherWas = old.get(other.clip.id);
        const otherRemap = otherWas && remapOf(otherWas);
        if (other.group !== group || other.clip === clip || !otherWas || !otherRemap) continue;
        const same = at(otherWas, otherRemap) === own && at(other.clip, other.remap) === own;
        if (!same) continue;
        other.remap.time = remap.time;
        const shift = clip.start - other.clip.start;
        if (remap.keys?.time)
          other.remap.keys = {
            time: (JSON.parse(JSON.stringify(remap.keys.time)) as Key[]).map((k) => ({
              ...k,
              t: k.t + shift,
            })),
          };
        else delete other.remap.keys;
      }
    }
  }
}

/** The project a draft started from. */
export const beforeOf = (project: DProject): Project | undefined =>
  original(project) as Project | undefined;

/**
 * The clip times, [from, to) each and in order, at which a clip shows source offsets from `a` to
 * `b`: one stretch for a clip that plays straight through, any number for a remapped one. Only
 * remapped clips' are kept inside the clip.
 */
export function timingSpans(timing: ClipTiming, a: number, b: number): [number, number][] {
  const step = timing.map?.map?.[0];
  if (!step || !("keys" in step))
    return [[Math.round(clipOffset(timing, a)), Math.round(clipOffset(timing, b))]];
  const { keys } = step;
  const length = (step.max ?? Infinity) + 1;
  const value = (t: number) => keyedTime(keys, t, step.max);
  const out: [number, number][] = [];
  for (const { from, to, direction } of remapPieces(keys, timing.duration, length)) {
    /** The first time in the stretch at which `there` holds, or its end. */
    const first = (there: (v: number) => boolean) => {
      let lo = from;
      let hi = to;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (there(value(mid))) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    let on: [number, number];
    if (direction > 0) on = [first((v) => v >= a), first((v) => v >= b)];
    else if (direction < 0) on = [first((v) => v < b), first((v) => v < a)];
    else on = value(from) >= a && value(from) < b ? [from, to] : [from, from];
    if (on[1] <= on[0]) continue;
    const last = out[out.length - 1];
    if (last && last[1] === on[0]) last[1] = on[1];
    else out.push(on);
  }
  return out;
}
