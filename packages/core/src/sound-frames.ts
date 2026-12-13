// A sound as numbers on the sequence's frames (S8.5, decision 0054): how loud it is, or its beats
// as pulses, at every frame its clip plays. Pure; the editor runs it over an analysis made before
// (waveform peaks, beats) and hands the numbers to `keyframe.bake`.
//
// The sound is the clip's own, as the analysis heard the file: its volume, fades, effects, mute
// and solo do not count, so a muted clip can still lead a picture. Source times go through the
// clip's timing (timemap.ts) and, for a clip played backwards, through reversed source time.

import type { Clip } from "./schema";
import { FLICKS_PER_SECOND } from "./time";
import { clipEnd, clipTiming } from "./timeline";
import { clipOffset, sourceOffset } from "./timemap";

type SoundClip = Pick<Clip, "start" | "duration" | "in" | "speed" | "components">;

/** One number (0 to 1) for every sequence frame from `start`, a timeline time on the frame grid. */
export interface FrameValues {
  start: number;
  values: number[];
}

/** The first frame at or after a clip's start, and how many frames begin inside it. */
function framesOf(clip: SoundClip, frame: number): { start: number; count: number } {
  const start = Math.ceil(clip.start / frame) * frame;
  return { start, count: Math.max(0, Math.ceil((clipEnd(clip) - start) / frame)) };
}

/**
 * The loudest peak (0 to 1) of the source each frame plays, every peak the frame touches counted.
 * `peaks` are 0 to 255, `rate` a second of source, from its time 0. `reversed` is the file's
 * length for a clip played backwards (`reversedFrom`).
 */
export function levelOnFrames(
  clip: SoundClip,
  peaks: ArrayLike<number>,
  rate: number,
  frame: number,
  reversed?: number,
): FrameValues {
  const { start, count } = framesOf(clip, frame);
  const timing = clipTiming(clip);
  const each = FLICKS_PER_SECOND / rate;
  const sourceAt = (t: number) =>
    clip.in + Math.round(sourceOffset(timing, Math.min(clip.duration, t - clip.start)));
  const values: number[] = [];
  for (let n = 0; n < count; n++) {
    const a = sourceAt(start + n * frame);
    const b = sourceAt(start + (n + 1) * frame);
    const [x, y] = reversed === undefined ? [a, b] : [reversed - b, reversed - a];
    // A time remap (S9.6) may run backwards within the clip.
    const [from, to] = x <= y ? [x, y] : [y, x];
    const first = Math.max(0, Math.floor(from / each));
    const last = Math.min(peaks.length, Math.max(first + 1, Math.ceil(to / each)));
    let peak = 0;
    for (let i = first; i < last; i++) peak = Math.max(peak, peaks[i] as number);
    values.push(peak / 255);
  }
  return { start, values };
}

/**
 * Averages each value with those up to `reach` flicks either side, the near ones counting most (a
 * raised cosine). Looking both ways keeps a rise where it is heard instead of after it.
 */
export function smoothFrames(values: readonly number[], frame: number, reach: number): number[] {
  const w = Math.round(reach / frame);
  if (w < 1) return [...values];
  const weights = Array.from({ length: w + 1 }, (_, k) => 1 + Math.cos((Math.PI * k) / (w + 1)));
  return values.map((_, n) => {
    let sum = 0;
    let total = 0;
    for (let i = Math.max(0, n - w); i <= Math.min(values.length - 1, n + w); i++) {
      const weight = weights[Math.abs(i - n)] as number;
      sum += weight * (values[i] as number);
      total += weight;
    }
    return sum / total;
  });
}

/** Stretches values so the quietest is 0 and the loudest 1. All the same: 0 for silence, else 1. */
export function fullRange(values: readonly number[]): number[] {
  let low = Infinity;
  let high = -Infinity;
  for (const v of values) {
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  if (high === low) return values.map(() => (high > 0 ? 1 : 0));
  return values.map((v) => (v - low) / (high - low));
}

/**
 * A pulse at every beat the clip plays: 1 on the frame nearest the beat, rising to it in a
 * straight line over `attack` flicks and falling over `decay`; 0 between, the higher of two that
 * meet. `beats` are real source times, in any order.
 */
export function pulsesOnFrames(
  clip: SoundClip,
  beats: readonly number[],
  frame: number,
  { attack, decay }: { attack: number; decay: number },
  reversed?: number,
): FrameValues {
  const { start, count } = framesOf(clip, frame);
  const timing = clipTiming(clip);
  const values = new Array<number>(count).fill(0);
  const raise = (n: number, v: number) => {
    if (n >= 0 && n < count && v > (values[n] as number)) values[n] = v;
  };
  const pulse = (top: number) => {
    raise(top, 1);
    for (let k = 1; k * frame < attack; k++) raise(top - k, 1 - (k * frame) / attack);
    for (let k = 1; k * frame < decay; k++) raise(top + k, 1 - (k * frame) / decay);
  };
  if (timing.map) {
    // A remapped clip (S9.6) may play a beat several times, or never: on every frame that passes it.
    const at = (n: number) =>
      clip.in + sourceOffset(timing, Math.min(clip.duration, start + n * frame - clip.start));
    for (let n = 0; n < count; n++) {
      const [a, b] = [at(n), at(n + 1)];
      const passed = (beat: number) => (a <= b ? beat >= a && beat < b : beat <= a && beat > b);
      if (beats.some(passed)) pulse(n);
    }
    return { start, values };
  }
  for (const beat of beats) {
    const s = (reversed === undefined ? beat : reversed - beat) - clip.in;
    if (s < 0 || s >= timing.span) continue;
    const at = Math.round((clip.start + clipOffset(timing, s) - start) / frame);
    pulse(Math.min(count - 1, Math.max(0, at)));
  }
  return { start, values };
}

/** 0 to 1 onto `low` to `high` (`low` may be the larger one), never past either by rounding. */
export const ontoRange = (share: number, low: number, high: number): number =>
  share === 1
    ? high
    : Math.min(Math.max(low, high), Math.max(Math.min(low, high), low + (high - low) * share));
