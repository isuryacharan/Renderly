// Audio effects (S8.2, decision 0047): an equaliser, a compressor and a lookahead limiter, run in
// chains on clips, tracks and the master by the mix (mix.ts), in the AudioWorklet and in export
// alike. Pure: no Web Audio, no DOM.
//
// Every node keeps state (filter memories, an envelope, a delay line), so it is processed sample by
// sample, in order, on the timeline's sample grid: how the run is cut into chunks never changes a
// sample. Keyed values are read at the start of each BLOCK of the timeline (the chain's input
// position, not the chunk's), and coefficients stay constant within a block.

import { valueAt, type Key } from "@renderly/core/keyframes";
import { TRUE_PEAK_PHASES, TRUE_PEAK_TAPS } from "./loudness";

/** Sample planes the effects run on: the mix works in doubles, tests may give floats. */
export type Samples = Float32Array | Float64Array;

/** Keyed values are evaluated every BLOCK timeline samples (as the mix's volume and pan). */
export const EFFECT_BLOCK = 128;

/** The limiter's lookahead in samples, fixed so a plan's latency is known (1.33 ms at 48 kHz). */
export const LIMITER_LOOKAHEAD = 64;

/**
 * Declared history (AGENTS rule 4): a mix with audio effects starts every node empty this many
 * seconds before where it was asked to start, and discards what it makes before then.
 */
export const PREROLL_SECONDS = 1;

export const AUDIO_EFFECT_TYPES = ["audioEq", "audioCompressor", "audioLimiter"] as const;
export type AudioEffectType = (typeof AUDIO_EFFECT_TYPES)[number];

/** One node of a chain as the mix plan carries it: its stored values and, on clips, keys. */
export interface AudioEffectSpec {
  type: AudioEffectType;
  id: string;
  enabled: boolean;
  values: Readonly<Record<string, number | boolean>>;
  /** Keys in clip time by field (clip chains only). */
  keys?: Readonly<Record<string, Key[]>>;
}

// --- biquads (R. Bristow-Johnson, "Cookbook formulae for audio EQ biquad filter coefficients") ---

/** [b0, b1, b2, a1, a2], normalised by a0. */
export type Coefficients = [number, number, number, number, number];

export type BiquadKind = "lowShelf" | "highShelf" | "peak" | "lowPass" | "highPass";

/** The coefficients of one cookbook section at `rate`. Shelves use slope S = 1. */
export function biquad(
  kind: BiquadKind,
  frequency: number,
  rate: number,
  gainDb = 0,
  q = Math.SQRT1_2,
): Coefficients {
  const w0 = (2 * Math.PI * Math.min(frequency, rate * 0.49)) / rate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (kind) {
    case "peak": {
      const alpha = sin / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    }
    case "lowShelf":
    case "highShelf": {
      // alpha = sin/2 · sqrt((A + 1/A)(1/S − 1) + 2) with S = 1.
      const twoRootAAlpha = 2 * Math.sqrt(A) * (sin / 2) * Math.SQRT2;
      const s = kind === "lowShelf" ? 1 : -1;
      b0 = A * (A + 1 - s * (A - 1) * cos + twoRootAAlpha);
      b1 = s * 2 * A * (A - 1 - s * (A + 1) * cos);
      b2 = A * (A + 1 - s * (A - 1) * cos - twoRootAAlpha);
      a0 = A + 1 + s * (A - 1) * cos + twoRootAAlpha;
      a1 = -s * 2 * (A - 1 + s * (A + 1) * cos);
      a2 = A + 1 + s * (A - 1) * cos - twoRootAAlpha;
      break;
    }
    case "lowPass":
    case "highPass": {
      const alpha = sin / (2 * q);
      const k = kind === "lowPass" ? 1 - cos : 1 + cos;
      b0 = k / 2;
      b1 = kind === "lowPass" ? k : -k;
      b2 = k / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    }
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** |H| in dB of sections in series at `frequency` (tests and the interface's curve). */
export function responseDb(sections: readonly Coefficients[], frequency: number, rate: number) {
  const w = (2 * Math.PI * frequency) / rate;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  let db = 0;
  for (const [b0, b1, b2, a1, a2] of sections) {
    const nr = b0 + b1 * c1 + b2 * c2;
    const ni = -(b1 * s1 + b2 * s2);
    const dr = 1 + a1 * c1 + a2 * c2;
    const di = -(a1 * s1 + a2 * s2);
    db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  return db;
}

/** The sections an EQ node's values make, in its fixed order; bands that change nothing are left out. */
export function eqSections(
  values: Readonly<Record<string, number | boolean>>,
  rate: number,
  /** Keyed fields: a keyed band stays in even where its gain passes 0, so its memory goes on. */
  keyed?: ReadonlySet<string>,
) {
  const num = (key: string, fallback: number) => {
    const v = values[key];
    return typeof v === "number" ? v : fallback;
  };
  const sections: Coefficients[] = [];
  if (values["lowCut"] === true)
    sections.push(biquad("highPass", num("lowCutFrequency", 80), rate));
  const bands: [BiquadKind, string, number, string | null, number][] = [
    ["lowShelf", "lowShelf", 100, null, 0],
    ["peak", "peak1", 400, "peak1Q", 1],
    ["peak", "peak2", 3000, "peak2Q", 1],
    ["highShelf", "highShelf", 8000, null, 0],
  ];
  for (const [kind, name, frequency, qKey, q] of bands) {
    const gain = num(`${name}Gain`, 0);
    if (gain === 0 && !keyed?.has(`${name}Gain`)) continue;
    sections.push(
      biquad(kind, num(`${name}Frequency`, frequency), rate, gain, qKey ? num(qKey, q) : undefined),
    );
  }
  if (values["highCut"] === true)
    sections.push(biquad("lowPass", num("highCutFrequency", 16000), rate));
  return sections;
}

/** Which of an EQ's sections are in use, as a string. */
function eqLayout(
  values: Readonly<Record<string, number | boolean>>,
  keyed?: ReadonlySet<string>,
): string {
  const band = (name: string) =>
    keyed?.has(`${name}Gain`) === true ||
    (values[`${name}Gain`] !== 0 && values[`${name}Gain`] !== undefined);
  return [
    values["lowCut"] === true,
    band("lowShelf"),
    band("peak1"),
    band("peak2"),
    band("highShelf"),
    values["highCut"] === true,
  ]
    .map((on) => (on ? 1 : 0))
    .join("");
}

// --- compressor (Giannoulis, Massberg, Reiss, JAES 2012) ---

export interface CompressorCurve {
  threshold: number;
  ratio: number;
  knee: number;
}

/** The static curve: output level in dB for input level `x` dB, with a soft knee (their eq. 4). */
export function compressorCurve(x: number, { threshold: T, ratio: R, knee: W }: CompressorCurve) {
  const over = x - T;
  if (2 * over < -W) return x;
  if (W > 0 && 2 * Math.abs(over) <= W) return x + ((1 / R - 1) * (over + W / 2) ** 2) / (2 * W);
  return T + over / R;
}

// --- nodes ---

type Values = Record<string, number | boolean>;

interface Node {
  readonly type: AudioEffectType;
  readonly latency: number;
  /** New values for the next block (and whether the node is on). */
  prepare(values: Values, enabled: boolean, keyed?: ReadonlySet<string>): void;
  /** Processes samples [from, to) of both channels in place. */
  run(left: Samples, right: Samples, from: number, to: number): void;
}

class EqNode implements Node {
  readonly type = "audioEq";
  readonly latency = 0;
  private sections: Coefficients[] = [];
  private key = "";
  private layout = "";
  private enabled = true;
  /** Per section: left z1, z2, right z1, z2. */
  private state: Float64Array[] = [];

  constructor(private readonly rate: number) {}

  prepare(values: Values, enabled: boolean, keyed?: ReadonlySet<string>): void {
    if (!enabled) {
      if (this.enabled) this.state = this.state.map(() => new Float64Array(4));
      this.enabled = false;
      return;
    }
    this.enabled = true;
    const key = JSON.stringify(values) + (keyed ? [...keyed].join() : "");
    if (key === this.key) return;
    this.key = key;
    this.sections = eqSections(values, this.rate, keyed);
    // A band coming in or going out starts every section empty; while the bands in use stay the
    // same, sections keep their memories (a keyed frequency or gain moves smoothly).
    const layout = eqLayout(values, keyed);
    if (layout !== this.layout) this.state = this.sections.map(() => new Float64Array(4));
    this.layout = layout;
  }

  run(left: Samples, right: Samples, from: number, to: number): void {
    if (!this.enabled) return;
    this.sections.forEach(([b0, b1, b2, a1, a2], s) => {
      const z = this.state[s] as Float64Array;
      let l1 = z[0] as number;
      let l2 = z[1] as number;
      let r1 = z[2] as number;
      let r2 = z[3] as number;
      for (let i = from; i < to; i++) {
        const xl = left[i] as number;
        const yl = b0 * xl + l1;
        l1 = b1 * xl - a1 * yl + l2;
        l2 = b2 * xl - a2 * yl;
        left[i] = yl;
        const xr = right[i] as number;
        const yr = b0 * xr + r1;
        r1 = b1 * xr - a1 * yr + r2;
        r2 = b2 * xr - a2 * yr;
        right[i] = yr;
      }
      z[0] = l1;
      z[1] = l2;
      z[2] = r1;
      z[3] = r2;
    });
  }
}

class CompressorNode implements Node {
  readonly type = "audioCompressor";
  readonly latency = 0;
  private curve: CompressorCurve = { threshold: -18, ratio: 4, knee: 6 };
  private attack = 0;
  private release = 0;
  private makeup = 0;
  private enabled = true;
  /** Smoothed gain reduction in dB. */
  private reduction = 0;
  /** Gain reduction of the last sample (the interface's meter). */
  lastReduction = 0;

  constructor(private readonly rate: number) {}

  prepare(values: Values, enabled: boolean): void {
    if (!enabled) {
      this.enabled = false;
      this.reduction = 0;
      return;
    }
    this.enabled = true;
    const num = (key: string, fallback: number) =>
      typeof values[key] === "number" ? (values[key] as number) : fallback;
    this.curve = {
      threshold: num("threshold", -18),
      ratio: Math.max(1, num("ratio", 4)),
      knee: Math.max(0, num("knee", 6)),
    };
    this.attack = Math.exp(-1 / ((num("attack", 10) / 1000) * this.rate));
    this.release = Math.exp(-1 / ((num("release", 150) / 1000) * this.rate));
    this.makeup = num("makeup", 0);
  }

  run(left: Samples, right: Samples, from: number, to: number): void {
    if (!this.enabled) return;
    const curve = this.curve;
    const attack = this.attack;
    const release = this.release;
    const makeup = this.makeup;
    let y = this.reduction;
    for (let i = from; i < to; i++) {
      const l = left[i] as number;
      const r = right[i] as number;
      const level = Math.max(Math.abs(l), Math.abs(r));
      const x = level > 1e-10 ? 20 * Math.log10(level) : -200;
      const target = x - compressorCurve(x, curve);
      const a = target > y ? attack : release;
      y = a * y + (1 - a) * target;
      const gain = Math.pow(10, (makeup - y) / 20);
      left[i] = l * gain;
      right[i] = r * gain;
    }
    this.reduction = y;
    this.lastReduction = y;
  }
}

/**
 * The limiter aims this far under its ceiling: the gain changes a little between neighbouring
 * samples, so an interpolated peak of the output can sit a hair above the gain times the input's
 * (measured up to 0.0002 dB on loud noise onsets).
 */
export const LIMITER_MARGIN_DB = 0.01;

/** Interpolated points are attributed to the sample TP_DELAY back from the newest. */
const TP_DELAY = 7;
/**
 * Each output sample's gain is held no larger than the gain every sample within SPREAD of it needs,
 * so the interpolated peaks between output samples (whose gains differ a little) stay under the
 * ceiling too: the minimum runs over HOLD needed gains, the average over BOX of them.
 */
const SPREAD = TRUE_PEAK_TAPS / 2;
const BOX = LIMITER_LOOKAHEAD - TP_DELAY - SPREAD + 1;
const HOLD = BOX + 2 * SPREAD;

class LimiterNode implements Node {
  readonly type = "audioLimiter";
  readonly latency = LIMITER_LOOKAHEAD;
  private ceiling = Math.pow(10, -1 / 20);
  private release = 0;
  private enabled = true;
  /** Input delayed by the lookahead, per channel (newest at `at`). */
  private readonly delayL = new Float64Array(LIMITER_LOOKAHEAD + 1);
  private readonly delayR = new Float64Array(LIMITER_LOOKAHEAD + 1);
  private at = 0;
  /** True-peak interpolator history per channel, and the last three arrivals' interpolated peaks. */
  private readonly pastL = new Float64Array(TRUE_PEAK_TAPS);
  private readonly pastR = new Float64Array(TRUE_PEAK_TAPS);
  private tpAt = 0;
  private tp1 = 0;
  private tp2 = 0;
  /** Monotone deque of the window's needed gains (index, value), for its minimum. */
  private readonly dequeIndex = new Float64Array(HOLD);
  private readonly dequeValue = new Float64Array(HOLD);
  private head = 0;
  private size = 0;
  private count = 0;
  private released = 1;
  /** The released gains of the window, and their sum. */
  private readonly box = new Float64Array(BOX).fill(1);
  private boxAt = 0;
  private boxSum = BOX;
  /** Smallest gain applied in the last run (the interface's meter). */
  lastGain = 1;

  constructor(private readonly rate: number) {}

  prepare(values: Values, enabled: boolean): void {
    if (!enabled && this.enabled) this.resetDetection();
    this.enabled = enabled;
    const ceiling = typeof values["ceiling"] === "number" ? values["ceiling"] : -1;
    const release = typeof values["release"] === "number" ? values["release"] : 50;
    this.ceiling = Math.pow(10, (ceiling - LIMITER_MARGIN_DB) / 20);
    this.release = Math.exp(-1 / ((release / 1000) * this.rate));
  }

  private resetDetection(): void {
    this.pastL.fill(0);
    this.pastR.fill(0);
    this.tp1 = this.tp2 = 0;
    this.size = 0;
    this.released = 1;
    this.box.fill(1);
    this.boxSum = BOX;
  }

  run(left: Samples, right: Samples, from: number, to: number): void {
    const n = LIMITER_LOOKAHEAD + 1;
    let smallest = 1;
    for (let i = from; i < to; i++) {
      const l = left[i] as number;
      const r = right[i] as number;
      // The delay line: write the newest, read the one LIMITER_LOOKAHEAD back.
      this.at = this.at === n - 1 ? 0 : this.at + 1;
      this.delayL[this.at] = l;
      this.delayR[this.at] = r;
      const out = this.at === n - 1 ? 0 : this.at + 1;
      const outL = this.delayL[out] as number;
      const outR = this.delayR[out] as number;
      if (!this.enabled) {
        left[i] = outL;
        right[i] = outR;
        continue;
      }
      // True peak of the newest arrival: the interpolator's phases over the history.
      this.tpAt = this.tpAt === 0 ? TRUE_PEAK_TAPS - 1 : this.tpAt - 1;
      this.pastL[this.tpAt] = l;
      this.pastR[this.tpAt] = r;
      let tp = 0;
      for (let p = 0; p < TRUE_PEAK_PHASES.length; p++) {
        const phase = TRUE_PEAK_PHASES[p] as Float64Array;
        let sumL = 0;
        let sumR = 0;
        let j = this.tpAt;
        for (let t = 0; t < TRUE_PEAK_TAPS; t++) {
          const h = phase[t] as number;
          sumL += h * (this.pastL[j] as number);
          sumR += h * (this.pastR[j] as number);
          j = j === TRUE_PEAK_TAPS - 1 ? 0 : j + 1;
        }
        tp = Math.max(tp, Math.abs(sumL), Math.abs(sumR));
      }
      // The sample TP_DELAY back, with the interpolated peaks of the three arrivals around it.
      const back = (this.at - TP_DELAY + n) % n;
      const peak = Math.max(
        Math.abs(this.delayL[back] as number),
        Math.abs(this.delayR[back] as number),
        tp,
        this.tp1,
        this.tp2,
      );
      this.tp2 = this.tp1;
      this.tp1 = tp;
      const needed = peak > this.ceiling ? this.ceiling / peak : 1;
      // Minimum over the last HOLD needed gains.
      const index = this.count++;
      while (this.size > 0) {
        const last = (this.head + this.size - 1) % HOLD;
        if ((this.dequeValue[last] as number) < needed) break;
        this.size--;
      }
      const tail = (this.head + this.size) % HOLD;
      this.dequeIndex[tail] = index;
      this.dequeValue[tail] = needed;
      this.size++;
      if ((this.dequeIndex[this.head] as number) <= index - HOLD) {
        this.head = (this.head + 1) % HOLD;
        this.size--;
      }
      const hold = this.dequeValue[this.head] as number;
      // Instant attack, exponential release toward the hold.
      this.released = hold < this.released ? hold : hold + (this.released - hold) * this.release;
      // Average over the window.
      this.boxSum += this.released - (this.box[this.boxAt] as number);
      this.box[this.boxAt] = this.released;
      this.boxAt = this.boxAt === BOX - 1 ? 0 : this.boxAt + 1;
      const gain = Math.min(1, this.boxSum / BOX);
      if (gain < smallest) smallest = gain;
      left[i] = outL * gain;
      right[i] = outR * gain;
    }
    this.lastGain = smallest;
  }
}

function makeNode(type: AudioEffectType, rate: number): Node {
  switch (type) {
    case "audioEq":
      return new EqNode(rate);
    case "audioCompressor":
      return new CompressorNode(rate);
    case "audioLimiter":
      return new LimiterNode(rate);
  }
}

const keyedFields = (spec: AudioEffectSpec) =>
  spec.keys ? new Set(Object.keys(spec.keys)) : undefined;

/** Latency of a chain in samples: the lookahead of every limiter in it, on or off. */
export function chainLatency(specs: readonly AudioEffectSpec[]): number {
  return specs.filter((s) => s.type === "audioLimiter").length * LIMITER_LOOKAHEAD;
}

/**
 * A chain of nodes with its state. `process` runs a contiguous run of samples in place; the
 * caller gives each run's timeline position (the sample its first input is), and runs must follow
 * one another. `update` takes new specs, keeping the state of nodes with the same id and type.
 */
export class EffectChain {
  private specs: readonly AudioEffectSpec[];
  private nodes: Node[];
  private keyed: (ReadonlySet<string> | undefined)[];
  private readonly flicksPerSample: number;

  constructor(
    specs: readonly AudioEffectSpec[],
    private readonly rate: number,
    /** Where clip time starts, in flicks, for keys; 0 for tracks and the master (never keyed). */
    private clipStart = 0,
  ) {
    this.specs = specs;
    this.nodes = specs.map((s) => makeNode(s.type, rate));
    this.keyed = specs.map(keyedFields);
    this.flicksPerSample = 705_600_000 / rate;
  }

  get latency(): number {
    return chainLatency(this.specs);
  }

  get length(): number {
    return this.specs.length;
  }

  update(specs: readonly AudioEffectSpec[], clipStart = this.clipStart): void {
    const old = new Map(this.specs.map((s, i) => [`${s.type}:${s.id}`, this.nodes[i] as Node]));
    this.nodes = specs.map((s) => old.get(`${s.type}:${s.id}`) ?? makeNode(s.type, this.rate));
    this.specs = specs;
    this.keyed = specs.map(keyedFields);
    this.clipStart = clipStart;
  }

  /** The values of a node at timeline sample `n`: stored values with keyed ones evaluated there. */
  private valuesAt(spec: AudioEffectSpec, n: number): Values {
    if (!spec.keys) return spec.values as Values;
    const values: Values = { ...spec.values };
    const t = n * this.flicksPerSample - this.clipStart;
    for (const [field, keys] of Object.entries(spec.keys)) {
      const v = valueAt(keys, t);
      if (typeof v === "number") values[field] = v;
    }
    return values;
  }

  process(left: Samples, right: Samples, offset: number, count: number, position: number): void {
    if (this.nodes.length === 0) return;
    for (let done = 0; done < count;) {
      const n = position + done;
      const blockStart = Math.floor(n / EFFECT_BLOCK) * EFFECT_BLOCK;
      const run = Math.min(count - done, blockStart + EFFECT_BLOCK - n);
      this.nodes.forEach((node, i) => {
        const spec = this.specs[i] as AudioEffectSpec;
        node.prepare(this.valuesAt(spec, blockStart), spec.enabled, this.keyed[i]);
        node.run(left, right, offset + done, offset + done + run);
      });
      done += run;
    }
  }

  /** Gain reduction of each compressor (dB) and limiter (as a gain), for meters; by node id. */
  reductions(): Record<string, number> {
    const out: Record<string, number> = {};
    this.nodes.forEach((node, i) => {
      const id = this.specs[i]?.id ?? "";
      if (node instanceof CompressorNode) out[id] = node.lastReduction;
      if (node instanceof LimiterNode) out[id] = node.lastGain;
    });
    return out;
  }
}
