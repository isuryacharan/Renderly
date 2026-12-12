// Test signals with known beats (S8.4), for the unit tests and the browser check: clicks and
// drums at fixed, drifting and changing tempi, swung and syncopated, soft notes, noise.
// Deterministic: the same options give the same samples.

export interface BeatSignal {
  samples: Float32Array;
  rate: number;
  /** Reference beats, s. */
  beats: number[];
}

/** A small seeded generator (lowbias32 over a counter), -1 to 1. */
function noise(seed: number): () => number {
  let n = seed >>> 0;
  return () => {
    n = (n + 0x9e3779b9) >>> 0;
    let x = n;
    x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
    x ^= x >>> 15;
    return ((x >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/** Beat times from `start` while the tempo follows `bpm(t)`. */
export function beatTimes(seconds: number, bpm: (t: number) => number, start = 0.5): number[] {
  const out: number[] = [];
  for (let t = start; t < seconds - 0.2; t += 60 / bpm(t)) out.push(t);
  return out;
}

export type Voice = "click" | "kick" | "snare" | "hat" | "chord";

export class Painter {
  readonly seconds: number;
  readonly rate: number;
  readonly samples: Float32Array;
  private readonly rand: () => number;
  // Plain fields, not parameter properties: the browser check runs this file through Node as is.
  constructor(seconds: number, rate = 48_000, seed = 1) {
    this.seconds = seconds;
    this.rate = rate;
    this.samples = new Float32Array(Math.round(seconds * rate));
    this.rand = noise(seed);
  }

  hit(voice: Voice, time: number, level = 1, note = 0): void {
    const { rate, samples } = this;
    const from = Math.round(time * rate);
    const length = { click: 0.02, kick: 0.25, snare: 0.18, hat: 0.05, chord: 0.6 }[voice];
    let last = 0;
    for (let i = 0; i < length * rate && from + i < samples.length; i++) {
      if (from + i < 0) continue;
      const t = i / rate;
      let v = 0;
      if (voice === "click") v = Math.sin(2 * Math.PI * 1500 * t) * Math.exp(-t / 0.004);
      else if (voice === "kick")
        v = Math.sin(2 * Math.PI * (50 * t + 6 * (1 - Math.exp(-t / 0.03)))) * Math.exp(-t / 0.08);
      else if (voice === "snare")
        v = (0.7 * this.rand() + 0.4 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t / 0.05);
      else if (voice === "hat") {
        const x = this.rand();
        v = (x - last) * 0.5 * Math.exp(-t / 0.015);
        last = x;
      } else {
        // A soft note: 25 ms to come up, 100 ms to fade out at its end.
        const root = 220 * 2 ** (note / 12);
        const env = Math.min(1, t / 0.025, (length - t) / 0.1) * Math.exp(-t / 0.35);
        for (const m of [1, 1.26, 1.5, 2]) v += 0.2 * Math.sin(2 * Math.PI * root * m * t);
        v *= env;
      }
      samples[from + i] = (samples[from + i] as number) + 0.4 * level * v;
    }
  }

  hiss(level: number): void {
    for (let i = 0; i < this.samples.length; i++)
      this.samples[i] = (this.samples[i] as number) + level * this.rand();
  }
}

export interface SignalOptions {
  rate?: number;
  seconds?: number;
}

type Make = (options?: SignalOptions) => BeatSignal;

const clicks =
  (bpm: number): Make =>
  ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate);
    const beats = beatTimes(seconds, () => bpm);
    for (const b of beats) p.hit("click", b);
    return { samples: p.samples, rate, beats };
  };

/** Kick on 1 and 3, snare on 2 and 4, hats on the eighths, the off-beat ones at `swing`. */
function drums(
  bpm: (t: number) => number,
  extra: {
    swing?: number;
    skip?: (beat: number) => boolean;
    hiss?: number;
    start?: number;
    level?: (t: number) => number;
    jitter?: number;
    anticipate?: boolean;
  } = {},
): Make {
  return ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate, 7);
    const wobble = noise(99);
    const beats = beatTimes(seconds, bpm, extra.start ?? 0.5).map(
      (t) => t + (extra.jitter ?? 0) * wobble(),
    );
    beats.forEach((b, i) => {
      const level = extra.level?.(b) ?? 1;
      const gap = (beats[i + 1] ?? b + 60 / bpm(b)) - b;
      if (!extra.skip?.(i)) p.hit(i % 2 === 0 ? "kick" : "snare", b, level);
      p.hit("hat", b, 0.5 * level);
      p.hit("hat", b + gap * (extra.swing ?? 0.5), 0.35 * level);
      // A kick just before every fourth beat, off the beat.
      if (extra.anticipate && i % 4 === 2) p.hit("kick", b + gap * 0.5, 0.8 * level);
    });
    if (extra.hiss) p.hiss(extra.hiss);
    return { samples: p.samples, rate, beats };
  };
}

/** Every signal with known beats, by name. */
export const BEAT_SIGNALS: Record<string, Make> = {
  "clicks 60": clicks(60),
  "clicks 90": clicks(90),
  "clicks 120": clicks(120),
  "clicks 174": clicks(174),
  "drums 75": drums(() => 75),
  "drums 100": drums(() => 100),
  "drums 128": drums(() => 128),
  "drums 160": drums(() => 160),
  "drums speeding up 90 to 130": drums((t) => 90 + (40 * t) / 30),
  "drums slowing 140 to 110": drums((t) => 140 - t),
  "drums changing 100 to 125": drums((t) => (t < 15 ? 100 : 125)),
  "drums swung": drums(() => 112, { swing: 0.66 }),
  "drums syncopated": drums(() => 105, { anticipate: true, skip: (i) => i % 8 === 5 }),
  "drums with gaps": drums(() => 118, { skip: (i) => i % 16 >= 12 }),
  "drums played loosely": drums(() => 96, { jitter: 0.01 }),
  "drums in noise": drums(() => 122, { hiss: 0.05 }),
  "drums after 5 s of silence": drums(() => 110, { start: 5 }),
  "drums quiet then loud": drums(() => 124, { level: (t) => (t < 15 ? 0.06 : 1) }),
  "drums in three": ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate, 5);
    const beats = beatTimes(seconds, () => 138);
    beats.forEach((b, i) => p.hit(i % 3 === 0 ? "kick" : "hat", b, i % 3 === 0 ? 1 : 0.7));
    return { samples: p.samples, rate, beats };
  },
  // 6/8: two beats of three quavers; the beat is the dotted crotchet.
  "drums in six eight": ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate, 5);
    const beats = beatTimes(seconds, () => 72);
    beats.forEach((b, i) => {
      p.hit(i % 2 === 0 ? "kick" : "snare", b);
      for (let k = 0; k < 3; k++) p.hit("hat", b + (k * 60) / 72 / 3, k === 0 ? 0.5 : 0.35);
    });
    return { samples: p.samples, rate, beats };
  },
  // Kick on 1 and the "and" of 3, snare on 2 and 4, no hats on the beat.
  "fast broken beat 172": ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate, 5);
    const beats = beatTimes(seconds, () => 172);
    beats.forEach((b, i) => {
      if (i % 4 === 0) p.hit("kick", b);
      if (i % 4 === 2) p.hit("kick", b + 30 / 172);
      if (i % 2 === 1) p.hit("snare", b);
      p.hit("hat", b + 30 / 172, 0.4);
    });
    return { samples: p.samples, rate, beats };
  },
  "bass off the beat over chords": ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate, 5);
    const beats = beatTimes(seconds, () => 102);
    beats.forEach((b, i) => {
      if (i % 4 === 0) p.hit("chord", b, 1, [0, 5, 7, 3][(i / 4) % 4]);
      p.hit(i % 2 === 0 ? "kick" : "snare", b, 0.7);
      p.hit("chord", b + 30 / 102, 0.8, -12);
    });
    return { samples: p.samples, rate, beats };
  },
  "soft chords": ({ rate = 48_000, seconds = 30 } = {}) => {
    const p = new Painter(seconds, rate);
    const beats = beatTimes(seconds, () => 84);
    const line = [0, 5, 7, 3];
    beats.forEach((b, i) => p.hit("chord", b, 1, line[i % 4]));
    return { samples: p.samples, rate, beats };
  },
};

/** Each beat found against the nearest reference beat, each used once. */
export function compareBeats(
  found: readonly number[],
  reference: readonly number[],
  within: number,
): { hits: number; missed: number[]; extra: number[]; worst: number; mean: number } {
  const free = new Set(found.keys());
  const missed: number[] = [];
  let worst = 0;
  let sum = 0;
  let hits = 0;
  for (const r of reference) {
    let best = -1;
    for (const i of free)
      if (best < 0 || Math.abs((found[i] as number) - r) < Math.abs((found[best] as number) - r))
        best = i;
    const d = best < 0 ? Infinity : Math.abs((found[best] as number) - r);
    if (d > within) {
      missed.push(r);
      continue;
    }
    free.delete(best);
    hits++;
    sum += d;
    worst = Math.max(worst, d);
  }
  return {
    hits,
    missed,
    extra: [...free].map((i) => found[i] as number),
    worst,
    mean: hits ? sum / hits : 0,
  };
}
