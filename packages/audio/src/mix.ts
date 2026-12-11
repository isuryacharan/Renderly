// The mix (S2.4): one DSP graph, run by the AudioWorklet for preview and by the export worker, in
// chunks of any size. Pure: no Web Audio, no workers.
//
// The plan puts every voice (a clip that sounds) on a lane: a lane plays its voices one after
// another, never two at once, so each lane is one stream of decoded samples on the timeline's
// sample grid, the way a single ring has always been filled (cut-frames.ts). The mixer reads one
// block of every lane and sums the voices: channel mapping, then volume (with its keys) and the
// fades, then pan, into stereo, per track for the meters and for the master.
//
// Chunk sizes do not change the result: fades are worked out per sample from their position on
// the timeline, and volume and pan keys are evaluated at fixed points every BLOCK samples of the
// timeline (not of the chunk) and interpolated between, so the worklet's 128-sample quanta and
// export's 1,024-sample chunks give the same samples, bit for bit.

import type { AudioGraph, AudioVoice, ChannelMap, FadeCurve } from "@renderly/core";
import { valueAt, type Key } from "@renderly/core/keyframes";
import { toFrames, type AudioCut } from "./cut-frames";

/** Volume and pan keys are evaluated every BLOCK timeline samples and interpolated between. */
export const BLOCK = 128;
/** Volumes at or below this are silence. */
export const SILENT_DB = -60;

export interface MixVoice {
  lane: number;
  track: number;
  /** Timeline samples [start, end). */
  start: number;
  end: number;
  /** Clip start in flicks: keys are in clip time. */
  clipStart: number;
  gain: number;
  gainKeys?: Key[];
  pan: number;
  panKeys?: Key[];
  channels: ChannelMap;
  fadeIn: number;
  fadeOut: number;
  fadeInCurve: FadeCurve;
  fadeOutCurve: FadeCurve;
  /** The clip's loudness normalisation as a linear gain (S8.1); absent for 1. */
  trim?: number;
  /** Clip time is `(t − clipStart) × keyRate` flicks (S7.2: inside a compound at another speed). */
  keyRate?: number;
  /** Timeline samples its fades are measured from, when a compound cut its edges off (S7.2). */
  fadeStart?: number;
  fadeEnd?: number;
  /** The compounds it plays inside (S7.2): their volume, balance and fades over it. */
  outer?: MixStage[];
}

/** A compound's volume, balance and fades over the voices inside it (S7.2), in samples. */
export interface MixStage {
  gain: number;
  gainKeys?: Key[];
  pan: number;
  panKeys?: Key[];
  /** Flicks: keys at `(t − keyStart) × keyRate`. */
  keyStart: number;
  keyRate: number;
  start: number;
  end: number;
  fadeIn: number;
  fadeOut: number;
  fadeInCurve: FadeCurve;
  fadeOutCurve: FadeCurve;
  /** Linear; absent for 1. */
  trim?: number;
}

/** A lane's decode list: the voices' source ranges, in timeline order, never overlapping. */
export interface LaneCut extends AudioCut {
  stream: number;
}

export interface MixPlan {
  rate: number;
  tracks: number;
  /** One decode list per lane. */
  lanes: LaneCut[][];
  /** Per lane, its voices in timeline order. */
  voices: MixVoice[][];
  /** The master's loudness normalisation as a linear gain (S8.1); absent for 1. */
  master?: number;
}

/**
 * Lowers an evaluated audio graph to lanes and voices at `rate`. `source` gives a media item's
 * index in the loaded source list, or null to leave its voices out. A voice goes on the first lane
 * free at its start, so lanes are as few as the most voices sounding at once.
 */
export function planMix(
  graph: AudioGraph,
  source: (media: string) => number | null,
  rate: number,
): MixPlan {
  const lanes: LaneCut[][] = [];
  const voices: MixVoice[][] = [];
  const laneEnds: number[] = [];
  for (const voice of graph.voices) {
    const index = source(voice.media);
    if (index === null) continue;
    const start = toFrames(voice.start, rate);
    const end = toFrames(voice.end, rate);
    if (end <= start) continue;
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(0);
      lanes.push([]);
      voices.push([]);
    }
    laneEnds[lane] = end;
    lanes[lane]?.push({
      source: index,
      stream: voice.stream,
      in: voice.in,
      out: voice.in + (voice.timing ? voice.timing.span : voice.end - voice.start),
      start: voice.start,
      ...(voice.timing ? { timing: voice.timing, keepPitch: voice.keepPitch ?? true } : {}),
    });
    voices[lane]?.push(toMixVoice(voice, lane, start, end, rate));
  }
  return {
    rate,
    tracks: graph.tracks.length,
    lanes,
    voices,
    ...(graph.master ? { master: Math.pow(10, graph.master / 20) } : {}),
  };
}

function toMixVoice(
  voice: AudioVoice,
  lane: number,
  start: number,
  end: number,
  rate: number,
): MixVoice {
  return {
    lane,
    track: voice.track,
    start,
    end,
    clipStart: voice.keyStart ?? voice.start,
    ...(voice.keyRate !== undefined && voice.keyRate !== 1 ? { keyRate: voice.keyRate } : {}),
    ...(voice.fadeStart !== undefined ? { fadeStart: toFrames(voice.fadeStart, rate) } : {}),
    ...(voice.fadeEnd !== undefined ? { fadeEnd: toFrames(voice.fadeEnd, rate) } : {}),
    ...(voice.outer?.length
      ? {
          outer: voice.outer.map((st) => ({
            gain: st.gain,
            ...(st.gainKeys ? { gainKeys: st.gainKeys } : {}),
            pan: st.pan,
            ...(st.panKeys ? { panKeys: st.panKeys } : {}),
            keyStart: st.keyStart,
            keyRate: st.keyRate,
            start: toFrames(st.start, rate),
            end: toFrames(st.end, rate),
            fadeIn: toFrames(st.fadeIn, rate),
            fadeOut: toFrames(st.fadeOut, rate),
            fadeInCurve: st.fadeInCurve,
            fadeOutCurve: st.fadeOutCurve,
            ...(st.trim ? { trim: Math.pow(10, st.trim / 20) } : {}),
          })),
        }
      : {}),
    gain: voice.gain,
    ...(voice.gainKeys ? { gainKeys: voice.gainKeys } : {}),
    pan: voice.pan,
    ...(voice.panKeys ? { panKeys: voice.panKeys } : {}),
    channels: voice.channels,
    fadeIn:
      voice.fadeStart !== undefined
        ? toFrames(voice.fadeIn, rate)
        : Math.min(end - start, toFrames(voice.fadeIn, rate)),
    fadeOut:
      voice.fadeEnd !== undefined
        ? toFrames(voice.fadeOut, rate)
        : Math.min(end - start, toFrames(voice.fadeOut, rate)),
    fadeInCurve: voice.fadeInCurve,
    fadeOutCurve: voice.fadeOutCurve,
    ...(voice.trim ? { trim: Math.pow(10, voice.trim / 20) } : {}),
  };
}

/** True when two plans read the same samples (only levels, pans and fades differ). */
export function sameSources(a: MixPlan, b: MixPlan): boolean {
  return a.rate === b.rate && JSON.stringify(a.lanes) === JSON.stringify(b.lanes);
}

/** A fade's gain at progress x (0 silent, 1 full). */
export function fadeShape(curve: FadeCurve, x: number): number {
  const p = Math.min(1, Math.max(0, x));
  switch (curve) {
    case "equalPower":
      return Math.sin((p * Math.PI) / 2);
    case "slow":
      return p * p;
    case "fast":
      return 1 - (1 - p) * (1 - p);
    case "sCurve":
      return p * p * (3 - 2 * p);
    default:
      return p;
  }
}

export const dbToGain = (db: number) => (db <= SILENT_DB ? 0 : Math.pow(10, db / 20));

/**
 * Left and right gains for a pan from -1 to 1. Mono content (left, right or mono mapping) pans
 * with equal power, scaled so the centre is unchanged; stereo content is balanced: the far side
 * is turned down and the near side left as it is.
 */
export function panGains(channels: ChannelMap, pan: number): [number, number] {
  const p = Math.min(1, Math.max(-1, pan));
  if (channels === "stereo" || channels === "swap") return [p > 0 ? 1 - p : 1, p < 0 ? 1 + p : 1];
  const angle = ((p + 1) * Math.PI) / 4;
  return [Math.cos(angle) * Math.SQRT2, Math.sin(angle) * Math.SQRT2];
}

/** Levels measured over the samples last mixed: peak magnitude per track and per master side. */
export interface MixLevels {
  tracks: Float32Array;
  master: [number, number];
}

/**
 * Mixes a plan, chunk by chunk. `process` takes each lane's samples for timeline samples
 * [first, first + frames) and adds the mix into `out` (cleared first).
 */
export class Mixer {
  private plan: MixPlan;
  /** Per lane, the index of the voice the last chunk ended in (voices are in order). */
  private cursors: number[];
  private readonly flicksPerSample: number;
  readonly levels: MixLevels;

  constructor(plan: MixPlan) {
    this.plan = plan;
    this.cursors = plan.voices.map(() => 0);
    this.flicksPerSample = 705_600_000 / plan.rate;
    this.levels = { tracks: new Float32Array(Math.max(1, plan.tracks)), master: [0, 0] };
  }

  get lanes(): number {
    return this.plan.lanes.length;
  }

  /** Takes new levels, pans and fades without touching what is decoded (see `sameSources`). */
  update(plan: MixPlan): void {
    this.plan = plan;
    this.cursors = plan.voices.map((_, i) =>
      Math.min(this.cursors[i] ?? 0, plan.voices[i]?.length ?? 0),
    );
    if (plan.tracks > this.levels.tracks.length)
      (this as { levels: MixLevels }).levels = {
        tracks: new Float32Array(plan.tracks),
        master: [0, 0],
      };
  }

  /** Resets the measured levels (the meters read them, then reset). */
  resetLevels(): void {
    this.levels.tracks.fill(0);
    this.levels.master[0] = 0;
    this.levels.master[1] = 0;
  }

  process(
    lanes: readonly (readonly Float32Array[])[],
    first: number,
    frames: number,
    out: readonly Float32Array[],
  ): void {
    const left = out[0] as Float32Array;
    const right = (out[1] ?? out[0]) as Float32Array;
    left.fill(0, 0, frames);
    if (right !== left) right.fill(0, 0, frames);
    const end = first + frames;
    this.plan.voices.forEach((list, lane) => {
      const input = lanes[lane];
      if (!input) return;
      let i = this.cursors[lane] ?? 0;
      // Voices are in order: move back if a seek went earlier, forward past finished ones.
      while (i > 0 && (list[i - 1]?.end ?? 0) > first) i--;
      while (i < list.length && (list[i]?.end ?? 0) <= first) i++;
      this.cursors[lane] = i;
      for (let v = i; v < list.length; v++) {
        const voice = list[v] as MixVoice;
        if (voice.start >= end) break;
        const from = Math.max(first, voice.start);
        const to = Math.min(end, voice.end);
        this.voice(voice, input, from, to, first, left, right);
      }
    });
    const master = this.plan.master;
    if (master !== undefined && master !== 1)
      for (let i = 0; i < frames; i++) {
        left[i] = (left[i] ?? 0) * master;
        if (right !== left) right[i] = (right[i] ?? 0) * master;
      }
    for (let i = 0; i < frames; i++) {
      this.levels.master[0] = Math.max(this.levels.master[0], Math.abs(left[i] ?? 0));
      this.levels.master[1] = Math.max(this.levels.master[1], Math.abs(right[i] ?? 0));
    }
  }

  /** The value of a keyed field at timeline sample `n`. */
  private at(voice: MixVoice, keys: Key[] | undefined, plain: number, n: number): number {
    if (!keys) return plain;
    const t = n * this.flicksPerSample - voice.clipStart;
    const value = valueAt(keys, voice.keyRate === undefined ? t : t * voice.keyRate);
    return typeof value === "number" ? value : plain;
  }

  /** A compound stage's value at timeline sample `n` (S7.2). */
  private stageAt(stage: MixStage, keys: Key[] | undefined, plain: number, n: number): number {
    if (!keys) return plain;
    const value = valueAt(keys, (n * this.flicksPerSample - stage.keyStart) * stage.keyRate);
    return typeof value === "number" ? value : plain;
  }

  /** The compounds' gain at sample `n`, without fades, and their balance [left, right]. */
  private outerAt(stages: readonly MixStage[], n: number): [number, number, number] {
    let gain = 1;
    let l = 1;
    let r = 1;
    for (const st of stages) {
      gain *= dbToGain(this.stageAt(st, st.gainKeys, st.gain, n)) * (st.trim ?? 1);
      const [pl, pr] = panGains("stereo", this.stageAt(st, st.panKeys, st.pan, n));
      l *= pl;
      r *= pr;
    }
    return [gain, l, r];
  }

  private voice(
    voice: MixVoice,
    input: readonly Float32Array[],
    from: number,
    to: number,
    first: number,
    left: Float32Array,
    right: Float32Array,
  ): void {
    const inL = input[0] as Float32Array;
    const inR = (input[1] ?? input[0]) as Float32Array;
    let peak = 0;
    // Block by block on the timeline's grid; volume and pan are interpolated inside a block.
    for (let blockStart = from; blockStart < to;) {
      const edge = (Math.floor(blockStart / BLOCK) + 1) * BLOCK;
      const blockEnd = Math.min(to, edge);
      const a = edge - BLOCK;
      const trim = voice.trim ?? 1;
      const gainA = dbToGain(this.at(voice, voice.gainKeys, voice.gain, a)) * trim;
      const gainB = voice.gainKeys
        ? dbToGain(this.at(voice, voice.gainKeys, voice.gain, edge)) * trim
        : gainA;
      let panA = panGains(voice.channels, this.at(voice, voice.panKeys, voice.pan, a));
      let panB = voice.panKeys
        ? panGains(voice.channels, this.at(voice, voice.panKeys, voice.pan, edge))
        : panA;
      let outerA: [number, number, number] | null = null;
      let outerB: [number, number, number] | null = null;
      if (voice.outer) {
        outerA = this.outerAt(voice.outer, a);
        outerB = this.outerAt(voice.outer, edge);
        panA = [panA[0] * outerA[1], panA[1] * outerA[2]];
        panB = [panB[0] * outerB[1], panB[1] * outerB[2]];
      }
      const fadeFrom = voice.fadeStart ?? voice.start;
      const fadeTo = voice.fadeEnd ?? voice.end;
      for (let n = blockStart; n < blockEnd; n++) {
        const k = n - first;
        const f = (n - a) / BLOCK;
        let l = inL[k] ?? 0;
        let r = inR[k] ?? 0;
        switch (voice.channels) {
          case "left":
            r = l;
            break;
          case "right":
            l = r;
            break;
          case "mono":
            l = r = (l + r) / 2;
            break;
          case "swap":
            [l, r] = [r, l];
            break;
        }
        let gain = gainA + (gainB - gainA) * f;
        if (outerA && outerB) gain *= outerA[0] + (outerB[0] - outerA[0]) * f;
        if (voice.fadeIn > 0 && n < fadeFrom + voice.fadeIn)
          gain *= fadeShape(voice.fadeInCurve, (n - fadeFrom) / voice.fadeIn);
        if (voice.fadeOut > 0 && n >= fadeTo - voice.fadeOut)
          gain *= fadeShape(voice.fadeOutCurve, (fadeTo - n) / voice.fadeOut);
        if (voice.outer)
          for (const st of voice.outer) {
            if (st.fadeIn > 0 && n < st.start + st.fadeIn)
              gain *= fadeShape(st.fadeInCurve, (n - st.start) / st.fadeIn);
            if (st.fadeOut > 0 && n >= st.end - st.fadeOut)
              gain *= fadeShape(st.fadeOutCurve, (st.end - n) / st.fadeOut);
          }
        const outL = l * gain * (panA[0] + (panB[0] - panA[0]) * f);
        const outR = r * gain * (panA[1] + (panB[1] - panA[1]) * f);
        left[k] = (left[k] ?? 0) + outL;
        right[k] = (right[k] ?? 0) + outR;
        peak = Math.max(peak, Math.abs(outL), Math.abs(outR));
      }
      blockStart = blockEnd;
    }
    const tracks = this.levels.tracks;
    tracks[voice.track] = Math.max(tracks[voice.track] ?? 0, peak);
  }
}
