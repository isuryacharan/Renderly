// The mix as both hosts run it: one ring per lane, filled by the decode service, read a block at a
// time and mixed (mix.ts). The AudioWorklet reads 128 frames a quantum; export reads 1,024 at a
// time. Pure apart from the shared rings.

import { toFrames, type AudioCut } from "./cut-frames";
import { Mixer, type MixPlan, type MixVoice } from "./mix";
import { AudioRing } from "./ring";

/** Lanes are stereo: a mono stream is written to both sides. */
export const LANE_CHANNELS = 2;

export class LaneMix {
  readonly mixer: Mixer;
  private readonly scratch: Float32Array[][];
  /** The timeline sample the next mixed frame is. */
  position: number;

  constructor(
    private readonly rings: readonly AudioRing[],
    plan: MixPlan,
    first: number,
    /** The most frames one `mix` call asks for. */
    maxFrames: number,
  ) {
    this.mixer = new Mixer(plan);
    this.position = first;
    this.scratch = rings.map(() =>
      Array.from({ length: LANE_CHANNELS }, () => new Float32Array(maxFrames)),
    );
  }

  /**
   * Frames every lane can give now. A lane whose decoding has finished never holds the others
   * back: it gives what it still has, then silence. When every lane has finished, what is left
   * is the longest of them.
   */
  available(): number {
    let least = Infinity;
    let left = 0;
    for (const ring of this.rings) {
      const readable = ring.readable;
      if (ring.complete) left = Math.max(left, readable);
      else least = Math.min(least, readable);
    }
    return Number.isFinite(least) ? least : left;
  }

  /** Every lane is finished and read. */
  get done(): boolean {
    return this.rings.every((ring) => ring.complete && ring.readable === 0);
  }

  /** Mixes up to `frames` frames into `out`; returns how many (fewer when a lane is behind). */
  mix(out: readonly Float32Array[], frames: number): number {
    const n = Math.min(frames, this.available(), this.scratch[0]?.[0]?.length ?? frames);
    if (n <= 0) return 0;
    this.rings.forEach((ring, i) => {
      const planes = this.scratch[i] as Float32Array[];
      const read = ring.read(planes, 0, n);
      for (const plane of planes) plane.fill(0, read, n);
    });
    this.mixer.process(this.scratch, this.position, n, out);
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
    const end = toFrames(cut.start + (cut.out - cut.in), rate);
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
  const end = Math.max(0, ...plan.lanes.flat().map((c) => c.start + (c.out - c.in)));
  if (duration <= end || plan.lanes.length === 0) return plan;
  const pad = { source: -1, stream: 0, in: 0, out: duration - end, start: end };
  return { ...plan, lanes: plan.lanes.map((lane, i) => (i === 0 ? [...lane, pad] : lane)) };
}
