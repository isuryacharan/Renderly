// Speech-like test signals with known spans (S8.3), for the unit tests and the browser check:
// phrases of syllables (a pulse train through three formants, with fricative noise before some),
// pauses of any length, over hiss. Deterministic: the same options give the same samples.

export interface SpeechSignal {
  samples: Float32Array;
  rate: number;
  /** Where the phrases are, s. */
  phrases: { from: number; to: number }[];
}

/** A small seeded generator (lowbias32 over a counter), 0 to 1. */
export function random(seed: number): () => number {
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

/** First three formants (Hz) of a few vowels. */
const VOWELS = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [300, 870, 2240],
  [530, 1840, 2480],
  [570, 840, 2410],
] as const;
const BANDWIDTHS = [90, 110, 170] as const;

/** One voice saying `phrases` (from, to in seconds), `seconds` long, peaking near `level`. */
export function speechLike(
  seconds: number,
  phrases: readonly (readonly [number, number])[],
  options: { rate?: number; seed?: number; pitch?: number; level?: number; hiss?: number } = {},
): SpeechSignal {
  const rate = options.rate ?? 48_000;
  const rand = random(options.seed ?? 1);
  const level = options.level ?? 0.3;
  const samples = new Float32Array(Math.round(seconds * rate));
  for (const [from, to] of phrases) {
    let t = from;
    while (t < to - 0.02) {
      // Syllables of 120-240 ms fill the phrase; the last takes what is left.
      let length = 0.12 + 0.12 * rand();
      if (to - t - length < 0.12) length = to - t;
      const fricative = rand() < 0.4 && length > 0.15 ? 0.06 : 0;
      syllable(samples, rate, t, length, fricative, level * (0.6 + 0.4 * rand()), rand, {
        pitch: (options.pitch ?? 130) * (0.9 + 0.3 * rand()),
        vowel: VOWELS[Math.floor(rand() * VOWELS.length) % VOWELS.length] as readonly number[],
      });
      t += length;
    }
  }
  if (options.hiss)
    for (let i = 0; i < samples.length; i++)
      samples[i] = (samples[i] as number) + options.hiss * Math.sqrt(3) * (2 * rand() - 1);
  return { samples, rate, phrases: phrases.map(([from, to]) => ({ from, to })) };
}

function syllable(
  out: Float32Array,
  rate: number,
  at: number,
  length: number,
  fricative: number,
  level: number,
  rand: () => number,
  voice: { pitch: number; vowel: readonly number[] },
): void {
  const from = Math.round(at * rate);
  const frames = Math.round(length * rate);
  // Two-pole resonators, one per formant.
  const poles = voice.vowel.map((hz, i) => {
    const r = Math.exp((-Math.PI * (BANDWIDTHS[i] as number)) / rate);
    return { a: 2 * r * Math.cos((2 * Math.PI * hz) / rate), b: -r * r, y1: 0, y2: 0 };
  });
  const voiced = new Float64Array(frames);
  let phase = 0;
  let peak = 1e-9;
  for (let i = 0; i < frames; i++) {
    phase += voice.pitch / rate;
    const pulse = phase >= 1 ? 1 : 0;
    if (pulse) phase -= 1;
    let sum = 0;
    for (const p of poles) {
      const y = pulse + p.a * p.y1 + p.b * p.y2;
      p.y2 = p.y1;
      p.y1 = y;
      sum += y;
    }
    voiced[i] = sum;
    peak = Math.max(peak, Math.abs(sum));
  }
  let last = 0;
  for (let i = 0; i < frames && from + i < out.length; i++) {
    const t = i / rate;
    const end = Math.min(1, (length - t) / 0.02);
    let v = 0;
    if (t < fricative) {
      const x = rand() * 2 - 1;
      v = 0.35 * (x - last) * Math.min(1, t / 0.01, (fricative - t) / 0.01);
      last = x;
    }
    const on = Math.min(1, Math.max(0, (t - fricative) / 0.015));
    v += ((voiced[i] as number) / peak) * on * end;
    if (from + i >= 0) out[from + i] = (out[from + i] as number) + level * v;
  }
}
