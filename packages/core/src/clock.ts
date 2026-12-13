// Clocks: one time as a function of another, in whole flicks (S7.2, decision 0041; mapped ones
// S9.6, decision 0056). A clock is a straight line, and for time remap a list of steps after it:
// key lists of source time and clip timings. Every step's result is a whole number of flicks, so a
// time mapped through several levels of compound clips is the same wherever it is worked out.
//
// A clock an engine run is given always runs one way over that run (remap.ts cuts remapped clips
// where their time turns), so it can be inverted by bisection over whole flicks.

import { valueAt, type Key } from "./keyframes";
import { sourceOffset, type ClipTiming } from "./timemap";

/**
 * One step of a clock: `at + rate × value`, rounded, where the value of time `n` is what the keys
 * say there, held inside 0 to `max`, or the source offset of a clip's timing.
 */
export type ClockStep =
  | { keys: readonly Key[]; max?: number; at: number; rate: number }
  | { timing: ClipTiming; at: number; rate: number };

/**
 * A clock: a clip's own time at timeline time `t` of the sequence being played is
 * `at + round(rate × (t − from))`. Speed 1 throughout gives `t − start` exactly; `rate` 0 is a
 * freeze (the time is `at` throughout). `map` then takes it through its steps in turn.
 */
export interface Clock {
  from: number;
  at: number;
  rate: number;
  map?: readonly ClockStep[];
}

/** What a remap's keys say at clip time `t`, as a source time: whole flicks inside 0 to `max`. */
export function keyedTime(keys: readonly Key[], t: number, max = Infinity): number {
  const value = valueAt(keys, t);
  const whole = Math.round(typeof value === "number" ? value : (value[0] ?? 0));
  return Math.min(Math.max(0, max), Math.max(0, whole));
}

export function clockAt(clock: Clock, t: number): number {
  let n = Math.round(clock.rate === 0 ? clock.at : clock.at + clock.rate * (t - clock.from));
  if (clock.map)
    for (const step of clock.map) {
      const value =
        "keys" in step
          ? keyedTime(step.keys, n, step.max)
          : Math.round(sourceOffset(step.timing, n));
      n = Math.round(step.at + step.rate * value);
    }
  return n;
}

/** The clock giving `at + rate × n` for what `clock` gives as `n`. */
export function thenLine(clock: Clock, rate: number, at: number): Clock {
  const last = clock.map?.[clock.map.length - 1];
  if (!clock.map || !last)
    return { from: clock.from, at: rate * clock.at + at, rate: rate * clock.rate };
  return {
    ...clock,
    map: [...clock.map.slice(0, -1), { ...last, at: rate * last.at + at, rate: rate * last.rate }],
  };
}

/** The clock that takes what `clock` gives through one more step. */
export const thenStep = (clock: Clock, step: ClockStep): Clock => ({
  ...clock,
  map: [...(clock.map ?? []), step],
});

/** What `inner` gives at the time `outer` gives. */
export function thenClock(outer: Clock, inner: Clock): Clock {
  const line =
    inner.rate === 0
      ? { from: 0, at: inner.at, rate: 0 }
      : thenLine(outer, inner.rate, inner.at - inner.rate * inner.from);
  return inner.map ? { ...line, map: [...(line.map ?? []), ...inner.map] } : line;
}

/**
 * The first whole time in [lo, hi] at which a clock that runs one way over it has come to `n`
 * (reached it, running forwards; gone below it, running backwards); `hi` when it never does.
 */
export function whenClock(
  clock: Clock,
  lo: number,
  hi: number,
  n: number,
  direction: 1 | -1 = 1,
): number {
  const there = (t: number) => (direction > 0 ? clockAt(clock, t) >= n : clockAt(clock, t) < n);
  let a = Math.ceil(lo);
  let b = Math.floor(hi);
  while (a < b) {
    const mid = Math.floor((a + b) / 2);
    if (there(mid)) b = mid;
    else a = mid + 1;
  }
  return a;
}
