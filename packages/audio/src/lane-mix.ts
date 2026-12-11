// The mix as both hosts run it: one ring per lane, filled by the decode service, read a block at a
// time and mixed (mix.ts). The AudioWorklet reads 128 frames a quantum; export reads 1,024 at a
// time. Pure apart from the shared rings.

import { cutEnd, toFrames, type AudioCut } from "./cut-frames";
import { Mixer, type MixPlan, type MixVoice } from "./mix";
import { AudioRing } from "./ring";

/** Lanes are stereo: a mono stream is written to both sides. */
export const LANE_CHANNELS = 2;

/**
 * The timeline sample both hosts start filling the lanes from to play or export from `first`:
 * the plan's declared history before it (decision 0047), so audio effects reach `first` in the
 * same state whoever asks. Without effects it is `first`.
 */
export function mixStart(plan: MixPlan, first: number): number {
  return Math.max(0, first - (plan.preroll ?? 0));
}

/** Frames mixed per step while running through the pre-roll. */
const PRIME_STEP = 1024;

export class LaneMix {
  readonly mixer: Mixer;
  /** Per lane, its samples from `position` on: `window` frames read from the ring so far. */
  private readonly scratch: Float32Array[][];
  private readonly discard: Float32Array[];
  private window = 0;
  /** Frames of the window that came from lanes still holding sound (not padding after the end). */
  private real = 0;
  private readonly maxFrames: number;
  /** The timeline sample the next mixed frame is. */
  position: number;
  /** Where the mix is asked to start; frames before it are pre-roll, mixed and dropped. */
  readonly first: number;

  constructor(
    private readonly rings: readonly AudioRing[],
    plan: MixPlan,
    first: number,
    /** The most frames one `mix` call asks for. */
    maxFrames: number,
  ) {
    this.mixer = new Mixer(plan);
    this.first = first;
    this.position = mixStart(plan, first);
    this.maxFrames = Math.max(maxFrames, PRIME_STEP);
    const size = this.maxFrames + this.mixer.lookahead;
    this.scratch = rings.map(() =>
      Array.from({ length: LANE_CHANNELS }, () => new Float32Array(size)),
    );
    this.discard = [new Float32Array(this.maxFrames), new Float32Array(this.maxFrames)];
  }

  /** True once the pre-roll has been mixed away. */
  get primed(): boolean {
    return this.position >= this.first;
  }

  /**
   * Frames every lane can give now, past the lookahead. A lane whose decoding has finished never
   * holds the others back: it gives what it still has, then silence. When every lane has
   * finished, what is left is the longest of them.
   */
  private ready(): number {
    let least = Infinity;
    let left = 0;
    for (const ring of this.rings) {
      const readable = ring.readable;
      if (ring.complete) left = Math.max(left, readable);
      else least = Math.min(least, readable);
    }
    if (Number.isFinite(least)) return Math.max(0, least + this.window - this.mixer.lookahead);
    return left + this.real;
  }

  /** Frames that can be mixed now from `first` on (0 while the pre-roll is still to be mixed). */
  available(): number {
    return this.primed ? this.ready() : 0;
  }

  /** Every lane is finished and read. */
  get done(): boolean {
    return this.real === 0 && this.rings.every((ring) => ring.complete && ring.readable === 0);
  }

  /** Mixes up to `limit` frames of the pre-roll; returns true once it is all mixed. */
  prime(limit = Infinity): boolean {
    let budget = limit;
    while (!this.primed && budget > 0) {
      const n = this.step(this.discard, Math.min(PRIME_STEP, budget, this.first - this.position));
      if (n === 0) break;
      budget -= n;
    }
    return this.primed;
  }

  /**
   * Mixes up to `frames` frames into `out`; returns how many (fewer when a lane is behind). Runs
   * through what is left of the pre-roll first, as far as the lanes allow.
   */
  mix(out: readonly Float32Array[], frames: number): number {
    if (!this.prime()) return 0;
    return this.step(out, frames);
  }

  private step(out: readonly Float32Array[], frames: number): number {
    const n = Math.min(frames, this.ready(), this.maxFrames);
    if (n <= 0) return 0;
    const need = n + this.mixer.lookahead;
    let complete = true;
    let real = 0;
    this.rings.forEach((ring, i) => {
      const planes = this.scratch[i] as Float32Array[];
      if (this.window < need) {
        const read = ring.read(planes, this.window, need - this.window);
        for (const plane of planes) plane.fill(0, this.window + read, need);
        real = Math.max(real, read);
      }
      if (!ring.complete) complete = false;
    });
    const added = Math.max(0, need - this.window);
    this.real = Math.min(need, this.real + (complete ? real : added));
    this.window = need;
    this.mixer.process(this.scratch, this.position, n, out);
    // Keep the lookahead for the next step.
    for (const planes of this.scratch) for (const plane of planes) plane.copyWithin(0, n, need);
    this.window -= n;
    this.real = Math.max(0, this.real - n);
    this.position += n;
    return n;
  }
}

/** Ring size per lane: enough to ride out a busy decode worker, small enough to stay cheap. */
export const LANE_RING_SECONDS = 2;

/** One stereo ring per lane of `plan`. */
export function laneRings(plan: MixPlan, rate: number): AudioRing[] {
  const capacity = LANE_RING_SECONDS * rate;
  return plan.lanes.map(() => AudioRing.create(LANE_CHANNELS, capacity));
}

/**
 * A plan with one voice per cut, at full volume, centred: the sound of an edit list given as
 * cuts (the benchmark's and the spike's), as playback had it before the mixer.
 */
export function planFromCuts(cuts: readonly AudioCut[], rate: number): MixPlan {
  const lanes: (AudioCut & { stream: number })[][] = [];
  const voices: MixVoice[][] = [];
  const ends: number[] = [];
  for (const cut of [...cuts].sort((a, b) => a.start - b.start)) {
    const start = toFrames(cut.start, rate);
    const end = toFrames(cutEnd(cut), rate);
    if (end <= start) continue;
    let lane = ends.findIndex((e) => e <= start);
    if (lane < 0) {
      lane = ends.length;
      ends.push(0);
      lanes.push([]);
      voices.push([]);
    }
    ends[lane] = end;
    lanes[lane]?.push({ ...cut, stream: 0 });
    voices[lane]?.push({
      lane,
      track: 0,
      start,
      end,
      clipStart: cut.start,
      gain: 0,
      pan: 0,
      channels: "stereo",
      fadeIn: 0,
      fadeOut: 0,
      fadeInCurve: "linear",
      fadeOutCurve: "linear",
    });
  }
  return { rate, tracks: 1, lanes, voices };
}

/**
 * Adds silence to the end of lane 0 so the lanes run to `duration` (flicks): the audio clock then
 * keeps going while pictures play past the last sound.
 */
export function padTo(plan: MixPlan, duration: number): MixPlan {
  const end = Math.max(0, ...plan.lanes.flat().map(cutEnd));
  if (duration <= end || plan.lanes.length === 0) return plan;
  const pad = { source: -1, stream: 0, in: 0, out: duration - end, start: end };
  return { ...plan, lanes: plan.lanes.map((lane, i) => (i === 0 ? [...lane, pad] : lane)) };
}
