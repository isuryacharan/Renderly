// Noise reduction (S8.3, decision 0053): the profile finds the noise under a sound, the reducer
// turns it down and leaves the rest, and any start and chunking gives the same samples.

import { NOISE_PROFILE_BANDS, type AudioGraph, type AudioVoice } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { chainLatency, EffectChain, LIMITER_LOOKAHEAD, type AudioEffectSpec } from "./effects";
import { leadsOf, planMix, sameSources } from "./mix";
import { NOISE_BANDS, NOISE_LOOKAHEAD, NoiseProfiler, NoiseReducer } from "./noise";

const RATE = 48_000;

function random(seed: number): () => number {
  let n = seed >>> 0;
  return () => {
    n = (n + 0x9e3779b9) >>> 0;
    let x = n;
    x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
    x ^= x >>> 15;
    return (x >>> 0) / 0xffffffff;
  };
}

/** White noise of `db` RMS. */
function hiss(frames: number, db: number, seed = 1): Float64Array {
  const rand = random(seed);
  const level = Math.pow(10, db / 20) * Math.sqrt(3);
  return Float64Array.from({ length: frames }, () => level * (rand() * 2 - 1));
}

/** Tone bursts half a second long, half a second apart: something over the noise. */
const bursts = (frames: number, level = 0.2) =>
  Float64Array.from({ length: frames }, (_, i) => {
    const t = i / RATE;
    const on = t % 1 < 0.5 ? Math.min(1, (t % 1) / 0.01, (0.5 - (t % 1)) / 0.01) : 0;
    return on * level * (Math.sin(2 * Math.PI * 440 * t) + 0.5 * Math.sin(2 * Math.PI * 1320 * t));
  });

const sum = (a: Float64Array, b: Float64Array) => a.map((v, i) => v + (b[i] as number));
/** Samples that differ (`toEqual` takes seconds on arrays this long). */
const differing = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let count = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) count++;
  return count;
};
const at = (x: Float64Array, share: number) => x[Math.floor(share * x.length)] as number;
const rms = (x: Float64Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return 10 * Math.log10(s / (to - from) + 1e-30);
};

function learn(x: Float64Array, chunk = x.length): number[] | null {
  const profiler = new NoiseProfiler();
  for (let i = 0; i < x.length; i += chunk) {
    const part = x.subarray(i, i + chunk);
    profiler.push([part, part], part.length);
  }
  return profiler.finish();
}

/** The reducer's output lined up with its input, from `first`, in runs of `chunks`. */
function reduce(
  x: Float64Array,
  profile: number[] | null,
  values = { reduction: 12, sensitivity: 0 },
  first = 0,
  chunks = [1024],
): Float64Array {
  const frames = x.length - first;
  const left = new Float64Array(frames + NOISE_LOOKAHEAD);
  left.set(x.subarray(first));
  const right = left.slice();
  const reducer = new NoiseReducer();
  for (let n = 0, c = 0; n < left.length;) {
    const to = Math.min(left.length, n + (chunks[c++ % chunks.length] as number));
    reducer.prepare(profile, values);
    reducer.run(left, right, n, to, first + n);
    n = to;
  }
  // Like channels stay alike to rounding: they go through one transform together.
  expect(
    Math.max(...[0, 0.3, 0.6, 0.9].map((f) => Math.abs(at(right, f) - at(left, f)))),
  ).toBeLessThan(1e-12);
  return left.subarray(NOISE_LOOKAHEAD);
}

describe("the noise profile", () => {
  it("has the bands the project stores", () => {
    expect(NOISE_BANDS).toBe(NOISE_PROFILE_BANDS);
  });

  it("finds the noise under a sound that comes and goes, within 1.5 dB on average", () => {
    const noise = hiss(10 * RATE, -50);
    const levels = learn(sum(bursts(10 * RATE), noise)) as number[];
    const errors = levels.map((v) => Math.abs(v - -50));
    expect(errors.reduce((a, b) => a + b) / errors.length).toBeLessThan(1.5);
    expect(Math.max(...errors)).toBeLessThan(4);
  });

  it("is the same in any chunks, skips digital silence and says when there is too little", () => {
    const x = sum(bursts(3 * RATE), hiss(3 * RATE, -45));
    expect(learn(x, 777)).toEqual(learn(x));
    const gapped = new Float64Array(6 * RATE);
    gapped.set(x, 3 * RATE);
    const errors = (learn(gapped) as number[]).map((v) => Math.abs(v - -45));
    expect(errors.reduce((a, b) => a + b) / errors.length).toBeLessThan(2);
    expect(learn(new Float64Array(5 * RATE))).toBeNull();
    expect(learn(hiss(RATE / 4, -40))).toBeNull();
  });
});

describe("the noise reducer", () => {
  const clean = bursts(6 * RATE);
  const noise = hiss(6 * RATE, -50);
  const x = sum(clean, noise);
  const profile = learn(x);

  it("turns the noise down by what is asked and leaves the sound", () => {
    for (const reduction of [6, 12, 20]) {
      const y = reduce(x, profile, { reduction, sensitivity: 0 });
      // Between the bursts only noise is left.
      const gap = [127_200, 139_200] as const;
      const down = rms(x, ...gap) - rms(y, ...gap);
      expect(down).toBeGreaterThan(reduction * 0.85);
      expect(down).toBeLessThan(reduction + 0.5);
      // Inside a burst the tone keeps its level, and what differs from it is less than before.
      const on = [98_400, 117_600] as const;
      expect(Math.abs(rms(y, ...on) - rms(clean, ...on))).toBeLessThan(0.1);
      const left = y.map((v, i) => v - (clean[i] as number));
      expect(rms(left, ...on)).toBeLessThan(rms(noise, ...on) - Math.min(4, reduction / 2));
    }
  });

  it("gives the sound back unchanged with no profile, or at 0 dB", () => {
    expect(differing(reduce(x, null), x)).toBe(0);
    expect(differing(reduce(x, profile, { reduction: 0, sensitivity: 0 }), x)).toBe(0);
  });

  it("gives the same samples in any chunks", () => {
    const whole = reduce(x, profile, undefined, 0, [x.length * 2]);
    expect(differing(reduce(x, profile, undefined, 0, [128]), whole)).toBe(0);
    expect(differing(reduce(x, profile, undefined, 0, [1, 300, 77, 4096]), whole)).toBe(0);
  });

  it("gives exactly the same samples from a later start, 43 ms after it", () => {
    const whole = reduce(x, profile);
    const first = 2 * RATE + 333;
    const late = reduce(x, profile, undefined, first, [128]);
    expect(differing(late.subarray(NOISE_LOOKAHEAD), whole.subarray(first + NOISE_LOOKAHEAD))).toBe(
      0,
    );
  });
});

describe("noise reduction in a chain", () => {
  const profile = Array.from({ length: NOISE_BANDS }, () => -40);
  const node = (over: Partial<AudioEffectSpec> = {}): AudioEffectSpec => ({
    type: "audioNoise",
    id: "n",
    enabled: true,
    values: { reduction: 12, sensitivity: 0 },
    profile,
    ...over,
  });
  const voice = (effects: AudioEffectSpec[]): AudioVoice => ({
    clip: "c",
    track: 0,
    media: "m",
    stream: 0,
    in: 0,
    start: 0,
    end: 705_600_000,
    gain: 0,
    pan: 0,
    channels: "stereo",
    fadeIn: 0,
    fadeOut: 0,
    fadeInCurve: "linear",
    fadeOutCurve: "linear",
    effects,
  });
  const plan = (effects: AudioEffectSpec[], master?: AudioEffectSpec[]) =>
    planMix(
      {
        sequence: "s",
        tracks: [{ id: "t", name: "", kind: "audio" }],
        voices: [voice(effects)],
        duration: 705_600_000,
        ...(master ? { masterEffects: master } : {}),
      } satisfies AudioGraph,
      () => 0,
      RATE,
    );

  it("declares its lookahead, on or off, with the limiters'", () => {
    const limiter: AudioEffectSpec = { type: "audioLimiter", id: "l", enabled: true, values: {} };
    expect(chainLatency([node(), limiter])).toBe(NOISE_LOOKAHEAD + LIMITER_LOOKAHEAD);
    expect(chainLatency([node({ enabled: false })])).toBe(NOISE_LOOKAHEAD);
    expect(leadsOf(plan([node()], [node()])).lookahead).toBe(2 * NOISE_LOOKAHEAD);
    // Values, the profile and the switch reach a playing mix; adding the node restarts it.
    expect(sameSources(plan([node()]), plan([node({ enabled: false })]))).toBe(true);
    expect(sameSources(plan([node()]), plan([node({ values: { reduction: 3 } })]))).toBe(true);
    expect(sameSources(plan([node()]), plan([]))).toBe(false);
  });

  it("only delays when it is off, and follows keyed values in any chunks", () => {
    const x = hiss(20_000, -40);
    const run = (spec: AudioEffectSpec, chunks: number[]) => {
      const chain = new EffectChain([spec], RATE);
      const left = x.slice();
      const right = x.slice();
      for (let n = 0, c = 0; n < x.length;) {
        const to = Math.min(x.length, n + (chunks[c++ % chunks.length] as number));
        chain.process(left, right, n, to - n, n);
        n = to;
      }
      return left;
    };
    const off = run(node({ enabled: false }), [1024]);
    expect(off.subarray(NOISE_LOOKAHEAD)).toEqual(x.subarray(0, x.length - NOISE_LOOKAHEAD));
    const keyed = node({
      keys: {
        reduction: [
          { t: 0, v: 0, ease: "linear" },
          { t: 300_000_000, v: 24, ease: "linear" },
        ],
      },
    });
    expect(run(keyed, [128])).toEqual(run(keyed, [5000, 3, 999]));
    expect(run(keyed, [128])).not.toEqual(run(node(), [128]));
    // The keys are read for the sound that comes out, not the sound going in 43 ms later.
    const step = node({
      keys: {
        reduction: [
          { t: 0, v: 0, ease: "hold" },
          { t: (9600 * 705_600_000) / RATE, v: 24, ease: "hold" },
        ],
      },
    });
    const y = run(step, [512]);
    const until = NOISE_LOOKAHEAD + 9600 - 1024;
    expect(y.subarray(NOISE_LOOKAHEAD, until)).toEqual(x.subarray(0, until - NOISE_LOOKAHEAD));
    const late = NOISE_LOOKAHEAD + 9600 + 1024;
    expect(rms(y, late)).toBeLessThan(rms(x) - 15);
  });
});
