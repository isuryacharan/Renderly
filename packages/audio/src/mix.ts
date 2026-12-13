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
//
// Audio effects (S8.2, decision 0047) run in chains: per voice after the channel mapping and
// before the trim, volume, fades and pan; per track on the sum of its voices; on the master after
// its loudness gain. They keep state, processed sample by sample in order, so chunking still
// never matters. A limiter looks ahead: instead of delaying the output, every stage reads its
// input as far ahead of the output as the limiters after it need (its "lead"), so the lanes are
// given LOOKAHEAD samples past the chunk and the output stays on the timeline's grid.

import type { AudioGraph, AudioVoice, ChannelMap, FadeCurve } from "@renderly/core";
import { clockAt, type Clock } from "@renderly/core/clock";
import { valueAt, type Key } from "@renderly/core/keyframes";
import { toFrames, type AudioCut } from "./cut-frames";
import { chainLatency, EffectChain, PREROLL_SECONDS, type AudioEffectSpec } from "./effects";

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
  /** The clip this voice plays (keeps its effects' state across plan updates). */
  clip?: string;
  /**
   * The voice's own id inside compounds (S7.2): the compound ids down to the clip, `C1/C2/clip`, so
   * one nested clip playing in two compounds keeps two effect states; absent, `clip`.
   */
  id?: string;
  /** The clip's audio effects (S8.2), in order; absent for none. */
  effects?: AudioEffectSpec[];
  /** Clip time is `(t − clipStart) × keyRate` flicks (S7.2: inside a compound at another speed). */
  keyRate?: number;
  /** Timeline samples its fades are measured from, when a compound cut its edges off (S7.2). */
  fadeStart?: number;
  fadeEnd?: number;
  /**
   * Inside a remapped compound (S9.6): the time, in flicks, that `clipStart`, the keys and the
   * fades are counted in, at a timeline time.
   */
  clock?: Clock;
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
  /** As `MixVoice.clock`. */
  clock?: Clock;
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
  /** Track ids by index (keep track effects' state across plan updates); absent: by index. */
  trackIds?: string[];
  /** Per track, its audio effects (S8.2); absent or null for none. */
  trackEffects?: (AudioEffectSpec[] | null)[];
  /** The master's audio effects (S8.2), after its loudness gain. */
  masterEffects?: AudioEffectSpec[];
  /**
   * Samples of declared history (decision 0047): both hosts start the mix this far before where
   * they were asked to and discard what comes before. 0 or absent without audio effects.
   */
  preroll?: number;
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
      ...(voice.reverse !== undefined ? { reverse: voice.reverse } : {}),
      ...(voice.timing ? { timing: voice.timing, keepPitch: voice.keepPitch ?? true } : {}),
    });
    voices[lane]?.push(toMixVoice(voice, lane, start, end, rate));
  }
  const trackEffects = graph.tracks.map((t) => (t.effects?.length ? t.effects : null));
  const hasEffects =
    voices.some((lane) => lane.some((v) => v.effects)) ||
    trackEffects.some((e) => e !== null) ||
    (graph.masterEffects?.length ?? 0) > 0;
  return {
    rate,
    tracks: graph.tracks.length,
    lanes,
    voices,
    ...(graph.master ? { master: Math.pow(10, graph.master / 20) } : {}),
    trackIds: graph.tracks.map((t) => t.id),
    ...(trackEffects.some((e) => e !== null) ? { trackEffects } : {}),
    ...(graph.masterEffects?.length ? { masterEffects: graph.masterEffects } : {}),
    ...(hasEffects ? { preroll: Math.round(PREROLL_SECONDS * rate) } : {}),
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
    ...(voice.clock ? { clock: voice.clock } : {}),
    ...(voice.outer?.length
      ? {
          outer: voice.outer.map((st) => ({
            gain: st.gain,
            ...(st.gainKeys ? { gainKeys: st.gainKeys } : {}),
            pan: st.pan,
            ...(st.panKeys ? { panKeys: st.panKeys } : {}),
            keyStart: st.keyStart,
            keyRate: st.keyRate,
            ...(st.clock ? { clock: st.clock } : {}),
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
    clip: voice.clip,
    ...(voice.id ? { id: voice.id } : {}),
    ...(voice.effects?.length ? { effects: voice.effects } : {}),
  };
}

/**
 * The lead of every stage (decision 0047): how many samples ahead of the output each reads its
 * input. The master's is its limiters' lookahead; a track's adds its own; a voice's adds its own.
 */
export interface Leads {
  master: number;
  tracks: number[];
  /** The largest lead: how far past each chunk the lanes must be given. */
  lookahead: number;
}

export function leadsOf(plan: MixPlan): Leads {
  const master = chainLatency(plan.masterEffects ?? []);
  const tracks = Array.from(
    { length: Math.max(1, plan.tracks) },
    (_, t) => master + chainLatency(plan.trackEffects?.[t] ?? []),
  );
  let lookahead = Math.max(master, ...tracks);
  for (const lane of plan.voices)
    for (const v of lane)
      lookahead = Math.max(lookahead, (tracks[v.track] ?? master) + chainLatency(v.effects ?? []));
  return { master, tracks, lookahead };
}

/**
 * True when two plans read the same samples, from the same start and as far ahead (only levels,
 * pans, fades and effect values differ), so a playing mix can take the new one.
 */
export function sameSources(a: MixPlan, b: MixPlan): boolean {
  return (
    a.rate === b.rate &&
    JSON.stringify(a.lanes) === JSON.stringify(b.lanes) &&
    (a.preroll ?? 0) === (b.preroll ?? 0) &&
    JSON.stringify(leadsOf(a)) === JSON.stringify(leadsOf(b)) &&
    JSON.stringify(a.voices.map((l) => l.map((v) => chainLatency(v.effects ?? [])))) ===
      JSON.stringify(b.voices.map((l) => l.map((v) => chainLatency(v.effects ?? []))))
  );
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

const voiceKey = (voice: MixVoice) =>
  `${voice.id ?? voice.clip ?? `lane${voice.lane}`}:${voice.start}`;

/**
 * Mixes a plan, chunk by chunk. `process` takes each lane's samples for timeline samples
 * [first, first + frames + lookahead) and adds the mix of [first, first + frames) into `out`
 * (cleared first). Chunks must follow one another.
 */
export class Mixer {
  private plan: MixPlan;
  /** Per lane, the index of the voice the last chunk ended in (voices are in order). */
  private cursors: number[];
  private readonly flicksPerSample: number;
  readonly levels: MixLevels;
  /** Fixed for the mixer's life: a plan with other leads needs a new mixer (sameSources). */
  readonly leads: Leads;
  private readonly voiceChains = new Map<string, EffectChain>();
  private readonly trackChains = new Map<string, EffectChain>();
  private masterChain: EffectChain | null = null;
  /** True once the stages have been fed their leads (the first chunk). */
  private warm = false;
  private scratch: Float64Array[] = [];
  private trackBuffers: Float64Array[][] = [];
  private masterBuffer: Float64Array[] = [];

  constructor(plan: MixPlan) {
    this.plan = plan;
    this.cursors = plan.voices.map(() => 0);
    this.flicksPerSample = 705_600_000 / plan.rate;
    this.levels = { tracks: new Float32Array(Math.max(1, plan.tracks)), master: [0, 0] };
    this.leads = leadsOf(plan);
    this.updateChains();
  }

  get lanes(): number {
    return this.plan.lanes.length;
  }

  /** How far past each chunk the lanes must be given. */
  get lookahead(): number {
    return this.leads.lookahead;
  }

  /** Takes new levels, pans, fades and effect values without touching what is decoded. */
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
    this.updateChains();
  }

  /** Gives existing chains their new specs (state kept by node id); new ones start when used. */
  private updateChains(): void {
    const plan = this.plan;
    for (const lane of plan.voices)
      for (const voice of lane) {
        const chain = this.voiceChains.get(voiceKey(voice));
        if (chain && voice.effects)
          chain.update(voice.effects, voice.clipStart, voice.keyRate, voice.clock);
      }
    plan.trackEffects?.forEach((effects, t) => {
      const key = plan.trackIds?.[t] ?? `${t}`;
      const chain = this.trackChains.get(key);
      if (chain && effects) chain.update(effects);
      else if (!chain && effects) this.trackChains.set(key, new EffectChain(effects, plan.rate));
    });
    const master = plan.masterEffects;
    if (master?.length) {
      if (this.masterChain) this.masterChain.update(master);
      else this.masterChain = new EffectChain(master, plan.rate);
    }
  }

  /** Resets the measured levels (the meters read them, then reset). */
  resetLevels(): void {
    this.levels.tracks.fill(0);
    this.levels.master[0] = 0;
    this.levels.master[1] = 0;
  }

  /** Gain reduction of every compressor (dB) and limiter (gain) by node id, for meters. */
  reductions(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const chain of [...this.voiceChains.values(), ...this.trackChains.values()])
      Object.assign(out, chain.reductions());
    if (this.masterChain) Object.assign(out, this.masterChain.reductions());
    return out;
  }

  private buffers(frames: number): void {
    const tracks = Math.max(1, this.plan.tracks);
    if ((this.scratch[0]?.length ?? 0) < frames || this.trackBuffers.length < tracks) {
      const size = Math.max(frames, this.scratch[0]?.length ?? 0);
      this.scratch = [new Float64Array(size), new Float64Array(size)];
      this.trackBuffers = Array.from({ length: tracks }, () => [
        new Float64Array(size),
        new Float64Array(size),
      ]);
      this.masterBuffer = [new Float64Array(size), new Float64Array(size)];
    }
  }

  process(
    lanes: readonly (readonly Float32Array[])[],
    first: number,
    frames: number,
    out: readonly Float32Array[],
  ): void {
    if (!this.warm) this.warmUp(lanes, first);
    const left = out[0] as Float32Array;
    const right = (out[1] ?? out[0]) as Float32Array;
    this.buffers(frames);
    const tracks = Math.max(1, this.plan.tracks);
    for (let t = 0; t < tracks; t++)
      for (const plane of this.trackBuffers[t] as Float64Array[]) plane.fill(0, 0, frames);
    const leads = this.leads;
    this.plan.voices.forEach((list, lane) => {
      const input = lanes[lane];
      if (!input) return;
      let i = this.cursors[lane] ?? 0;
      // Voices are in order: move back if a seek went earlier, forward past finished ones.
      while (i > 0 && (list[i - 1]?.end ?? 0) + leads.lookahead > first) i--;
      while (i < list.length && (list[i]?.end ?? 0) + leads.lookahead <= first) i++;
      this.cursors[lane] = i;
      for (let v = i; v < list.length; v++) {
        const voice = list[v] as MixVoice;
        if (voice.start >= first + frames + leads.lookahead) break;
        this.voice(voice, input, first, frames);
      }
    });
    // Tracks: their chains, their meters, into the master (all at the master's lead).
    const [masterL, masterR] = this.masterBuffer as [Float64Array, Float64Array];
    masterL.fill(0, 0, frames);
    masterR.fill(0, 0, frames);
    for (let t = 0; t < tracks; t++) {
      const [tl, tr] = this.trackBuffers[t] as [Float64Array, Float64Array];
      const effects = this.plan.trackEffects?.[t];
      if (effects) {
        const chain = this.trackChains.get(this.plan.trackIds?.[t] ?? `${t}`);
        chain?.process(tl, tr, 0, frames, first + (leads.tracks[t] ?? leads.master));
      }
      let peak = 0;
      for (let k = 0; k < frames; k++) {
        const l = tl[k] as number;
        const r = tr[k] as number;
        masterL[k] = (masterL[k] as number) + l;
        masterR[k] = (masterR[k] as number) + r;
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
      }
      const levels = this.levels.tracks;
      if (peak > 0) levels[t] = Math.max(levels[t] ?? 0, peak);
    }
    const master = this.plan.master;
    if (master !== undefined && master !== 1)
      for (let k = 0; k < frames; k++) {
        masterL[k] = (masterL[k] as number) * master;
        masterR[k] = (masterR[k] as number) * master;
      }
    if (this.masterChain && this.plan.masterEffects?.length)
      this.masterChain.process(masterL, masterR, 0, frames, first + leads.master);
    for (let k = 0; k < frames; k++) {
      left[k] = masterL[k] as number;
      if (right !== left) right[k] = masterR[k] as number;
      else left[k] = ((masterL[k] as number) + (masterR[k] as number)) / 2;
    }
    for (let i = 0; i < frames; i++) {
      this.levels.master[0] = Math.max(this.levels.master[0], Math.abs(left[i] ?? 0));
      this.levels.master[1] = Math.max(this.levels.master[1], Math.abs(right[i] ?? 0));
    }
  }

  /**
   * Before the first chunk, every stage is fed what lies inside its lead: the lookahead before
   * `first` is mixed from silence followed by the lanes' first samples, and its output dropped.
   * Without it, the stages after a limiter would start `lead` samples late, from nothing.
   */
  private warmUp(lanes: readonly (readonly Float32Array[])[], first: number): void {
    this.warm = true;
    const ahead = this.leads.lookahead;
    if (ahead === 0) return;
    const early = lanes.map((planes) =>
      planes.map((plane) => {
        const lane = new Float32Array(2 * ahead);
        lane.set(plane.subarray(0, ahead), ahead);
        return lane;
      }),
    );
    this.process(early, first - ahead, ahead, [new Float32Array(ahead), new Float32Array(ahead)]);
    this.cursors = this.plan.voices.map(() => 0);
    this.resetLevels();
  }

  /** The time, in flicks, a voice's or stage's times are counted in at timeline sample `n`. */
  private timeOf(clock: Clock | undefined, n: number): number {
    const t = n * this.flicksPerSample;
    return clock ? clockAt(clock, t) : t;
  }

  /** The value of a keyed field at timeline sample `n`. */
  private at(voice: MixVoice, keys: Key[] | undefined, plain: number, n: number): number {
    if (!keys) return plain;
    const t = this.timeOf(voice.clock, n) - voice.clipStart;
    const value = valueAt(keys, voice.keyRate === undefined ? t : t * voice.keyRate);
    return typeof value === "number" ? value : plain;
  }

  /** A compound stage's value at timeline sample `n` (S7.2). */
  private stageAt(stage: MixStage, keys: Key[] | undefined, plain: number, n: number): number {
    if (!keys) return plain;
    const value = valueAt(keys, (this.timeOf(stage.clock, n) - stage.keyStart) * stage.keyRate);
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

  /**
   * One voice for the chunk at `first`: its chain reads the lane at the voice's lead and hands
   * back samples at its track's lead, where volume, fades and pan apply and the track sums.
   */
  private voice(
    voice: MixVoice,
    input: readonly Float32Array[],
    first: number,
    frames: number,
  ): void {
    const trackLead = this.leads.tracks[voice.track] ?? this.leads.master;
    const latency = voice.effects ? chainLatency(voice.effects) : 0;
    const base = first + trackLead; // timeline sample of output index 0
    const inBase = base + latency; // timeline sample of input index 0
    // Input run: inside the voice (and its chain's tail), within this chunk.
    const inFrom = Math.max(inBase, voice.start);
    const inTo = Math.min(inBase + frames, voice.end + latency);
    if (inFrom >= inTo) return;
    const inL = input[0] as Float32Array;
    const inR = (input[1] ?? input[0]) as Float32Array;
    const [sl, sr] = this.scratch as [Float64Array, Float64Array];
    for (let n = inFrom; n < inTo; n++) {
      const j = n - inBase;
      if (n >= voice.end) {
        sl[j] = sr[j] = 0;
        continue;
      }
      const w = n - first;
      let l = inL[w] ?? 0;
      let r = inR[w] ?? 0;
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
      sl[j] = l;
      sr[j] = r;
    }
    if (voice.effects) {
      const key = voiceKey(voice);
      let chain = this.voiceChains.get(key);
      if (!chain) {
        chain = new EffectChain(
          voice.effects,
          this.plan.rate,
          voice.clipStart,
          voice.keyRate,
          voice.clock,
        );
        this.voiceChains.set(key, chain);
      }
      chain.process(sl, sr, inFrom - inBase, inTo - inFrom, inFrom);
      if (inTo >= voice.end + latency) this.voiceChains.delete(key);
    }
    // Output run: inside the voice, within this chunk.
    const from = Math.max(base, voice.start, inFrom - latency);
    const to = Math.min(base + frames, voice.end, inTo - latency);
    const [tl, tr] = this.trackBuffers[voice.track] ?? (this.trackBuffers[0] as Float64Array[]);
    const outL = tl as Float64Array;
    const outR = tr as Float64Array;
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
      // Where the fades are counted from inside a remapped compound, in samples at the block's
      // edges: between them it is as good as straight.
      const along = (clock: Clock | undefined): [number, number] | null =>
        clock
          ? [
              this.timeOf(clock, a) / this.flicksPerSample,
              this.timeOf(clock, edge) / this.flicksPerSample,
            ]
          : null;
      const own = along(voice.clock);
      const outer = voice.outer?.map((st) => along(st.clock));
      for (let n = blockStart; n < blockEnd; n++) {
        const k = n - base;
        const f = (n - a) / BLOCK;
        let gain = gainA + (gainB - gainA) * f;
        if (outerA && outerB) gain *= outerA[0] + (outerB[0] - outerA[0]) * f;
        const m = own ? own[0] + (own[1] - own[0]) * f : n;
        if (voice.fadeIn > 0 && m < fadeFrom + voice.fadeIn)
          gain *= fadeShape(voice.fadeInCurve, (m - fadeFrom) / voice.fadeIn);
        if (voice.fadeOut > 0 && m >= fadeTo - voice.fadeOut)
          gain *= fadeShape(voice.fadeOutCurve, (fadeTo - m) / voice.fadeOut);
        if (voice.outer)
          for (let o = 0; o < voice.outer.length; o++) {
            const st = voice.outer[o] as MixStage;
            const at = outer?.[o];
            const p = at ? at[0] + (at[1] - at[0]) * f : n;
            if (st.fadeIn > 0 && p < st.start + st.fadeIn)
              gain *= fadeShape(st.fadeInCurve, (p - st.start) / st.fadeIn);
            if (st.fadeOut > 0 && p >= st.end - st.fadeOut)
              gain *= fadeShape(st.fadeOutCurve, (st.end - p) / st.fadeOut);
          }
        outL[k] =
          (outL[k] as number) + (sl[k] as number) * gain * (panA[0] + (panB[0] - panA[0]) * f);
        outR[k] =
          (outR[k] as number) + (sr[k] as number) * gain * (panA[1] + (panB[1] - panA[1]) * f);
      }
      blockStart = blockEnd;
    }
  }
}
