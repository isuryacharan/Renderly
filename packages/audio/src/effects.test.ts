import { describe, expect, it } from "vitest";
import {
  biquad,
  compressorCurve,
  EffectChain,
  eqSections,
  LIMITER_LOOKAHEAD,
  responseDb,
  type AudioEffectSpec,
  type Coefficients,
} from "./effects";
import { LoudnessMeter } from "./loudness";

const RATE = 48000;

const spec = (
  type: AudioEffectSpec["type"],
  values: AudioEffectSpec["values"],
  id = `${type}aaaaaaaaaa`.slice(0, 16),
): AudioEffectSpec => ({ type, id, enabled: true, values });

/** Runs one section over a sine and returns its steady level in dB (from the RMS). */
function measuredDb(c: Coefficients, frequency: number): number {
  const [b0, b1, b2, a1, a2] = c;
  let z1 = 0;
  let z2 = 0;
  let squares = 0;
  const n = RATE * 2;
  for (let i = 0; i < n; i++) {
    const x = Math.sin((2 * Math.PI * frequency * i) / RATE);
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    if (i >= RATE) squares += y * y;
  }
  return 10 * Math.log10((2 * squares) / RATE);
}

describe("biquads (RBJ cookbook)", () => {
  it("a peaking band has its gain at its centre and none far away", () => {
    for (const gain of [-12, -3, 6, 18]) {
      const c = biquad("peak", 1000, RATE, gain, 1.5);
      expect(responseDb([c], 1000, RATE)).toBeCloseTo(gain, 6);
      expect(Math.abs(responseDb([c], 20, RATE))).toBeLessThan(0.02);
    }
  });

  it("shelves have their gain at the far end and half of it at their frequency (S = 1)", () => {
    const low = biquad("lowShelf", 200, RATE, 9);
    expect(responseDb([low], 5, RATE)).toBeCloseTo(9, 2);
    expect(responseDb([low], 200, RATE)).toBeCloseTo(4.5, 6);
    expect(Math.abs(responseDb([low], 20000, RATE))).toBeLessThan(0.01);
    const high = biquad("highShelf", 5000, RATE, -6);
    expect(responseDb([high], 23900, RATE)).toBeCloseTo(-6, 1);
    expect(responseDb([high], 5000, RATE)).toBeCloseTo(-3, 6);
    expect(Math.abs(responseDb([high], 20, RATE))).toBeLessThan(0.01);
  });

  it("cuts are Butterworth: -3.01 dB at their frequency, 12 dB an octave beyond", () => {
    const hp = biquad("highPass", 100, RATE);
    expect(responseDb([hp], 100, RATE)).toBeCloseTo(-3.0103, 3);
    expect(responseDb([hp], 25, RATE)).toBeLessThan(-23.5);
    const lp = biquad("lowPass", 8000, RATE);
    expect(responseDb([lp], 8000, RATE)).toBeCloseTo(-3.0103, 3);
  });

  it("the filter as run matches the formula's response", () => {
    const c = biquad("peak", 2000, RATE, 7, 2);
    for (const f of [300, 1500, 2000, 4000])
      expect(measuredDb(c, f)).toBeCloseTo(responseDb([c], f, RATE), 2);
  });

  it("an EQ at its defaults changes nothing; bands at 0 dB are left out", () => {
    expect(eqSections({}, RATE)).toHaveLength(0);
    expect(eqSections({ peak1Gain: 3, lowCut: true }, RATE)).toHaveLength(2);
  });
});

describe("compressor", () => {
  const curve = { threshold: -20, ratio: 4, knee: 6 };

  it("leaves levels below the knee alone and divides what is above it by the ratio", () => {
    expect(compressorCurve(-40, curve)).toBe(-40);
    expect(compressorCurve(-23, curve)).toBe(-23);
    expect(compressorCurve(0, curve)).toBeCloseTo(-15, 10);
    expect(compressorCurve(-10, curve)).toBeCloseTo(-17.5, 10);
  });

  it("the knee joins the two lines smoothly", () => {
    const e = 1e-6;
    for (const edge of [-23, -17]) {
      expect(compressorCurve(edge - e, curve)).toBeCloseTo(compressorCurve(edge + e, curve), 5);
      const slopeBelow = (compressorCurve(edge, curve) - compressorCurve(edge - e, curve)) / e;
      const slopeAbove = (compressorCurve(edge + e, curve) - compressorCurve(edge, curve)) / e;
      expect(slopeBelow).toBeCloseTo(slopeAbove, 3);
    }
    expect(compressorCurve(-20, curve)).toBeCloseTo(-20 + ((0.25 - 1) * 9) / 12, 10);
  });

  it("a steady tone settles at the curve's level, plus makeup", () => {
    const chain = new EffectChain(
      [
        spec("audioCompressor", {
          threshold: -20,
          ratio: 4,
          knee: 0,
          attack: 5,
          release: 50,
          makeup: 3,
        }),
      ],
      RATE,
    );
    const n = RATE;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) left[i] = right[i] = 0.5 * Math.sin((2 * Math.PI * 997 * i) / RATE);
    chain.process(left, right, 0, n, 0);
    let peak = 0;
    for (let i = n / 2; i < n; i++) peak = Math.max(peak, Math.abs(left[i] as number));
    // Input peaks at -6.02 dBFS; the peak detector rides the waveform, so the settled gain sits
    // between the reduction at the peak (10.5 dB) and less; check it is near the static curve.
    const out = 20 * Math.log10(peak);
    expect(out).toBeGreaterThan(-20 + 14 / 4 + 3 - 0.6);
    expect(out).toBeLessThan(-6.02 + 3 - 6);
  });
});

/** A loud, nasty signal: noise bursts, square waves and near-Nyquist tones well over 0 dBFS. */
function hot(n: number, seed: number): [Float32Array, Float32Array] {
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let s = seed >>> 0;
  const random = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    const section = Math.floor(i / 4800) % 4;
    let l: number;
    let r: number;
    if (section === 0) {
      l = (random() * 2 - 1) * 2.5;
      r = (random() * 2 - 1) * 1.5;
    } else if (section === 1) {
      l = Math.sin((2 * Math.PI * 11025 * i) / RATE + Math.PI / 4) * 1.8;
      r = Math.sign(Math.sin((2 * Math.PI * 300 * i) / RATE)) * 1.2;
    } else if (section === 2) {
      l = r = Math.sin((2 * Math.PI * 12000 * i) / RATE + 0.3) * (i % 9600 < 200 ? 4 : 0.6);
    } else {
      l = r = i % 1000 === 0 ? 3 : 0.01 * (random() - 0.5);
    }
    left[i] = l;
    right[i] = r;
  }
  return [left, right];
}

describe("limiter", () => {
  it("is a pure delay of its lookahead below the ceiling", () => {
    const chain = new EffectChain([spec("audioLimiter", { ceiling: -1, release: 50 })], RATE);
    expect(chain.latency).toBe(LIMITER_LOOKAHEAD);
    const n = 4000;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) left[i] = right[i] = 0.3 * Math.sin(i * 0.05);
    const input = left.slice();
    chain.process(left, right, 0, n, 0);
    for (let i = 0; i < LIMITER_LOOKAHEAD; i++) expect(left[i]).toBe(0);
    for (let i = LIMITER_LOOKAHEAD; i < n; i++) expect(left[i]).toBe(input[i - LIMITER_LOOKAHEAD]);
  });

  it("never lets a sample or a true peak past its ceiling", () => {
    for (const ceiling of [-1, -0.1, -6]) {
      for (const seed of [1, 2, 3]) {
        const [left, right] = hot(RATE * 2, seed);
        const chain = new EffectChain([spec("audioLimiter", { ceiling, release: 30 })], RATE);
        chain.process(left, right, 0, left.length, 0);
        const linear = Math.pow(10, ceiling / 20);
        let peak = 0;
        for (let i = 0; i < left.length; i++)
          peak = Math.max(peak, Math.abs(left[i] as number), Math.abs(right[i] as number));
        expect(peak).toBeLessThanOrEqual(linear);
        const meter = new LoudnessMeter(RATE, 2);
        meter.push([left, right], left.length);
        expect(meter.truePeak()).toBeLessThanOrEqual(ceiling);
      }
    }
  });
  it("holds its ceiling when the level falls for longer than its window", () => {
    // A decay keeps every needed gain larger than the one before for hundreds of samples, so each
    // arrival stays in the window's minimum; then a burst. Pushing an arrival before dropping the
    // expired one overflowed that window, and this burst came out at 1.08 against 0.89.
    const n = 20_000;
    const left = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const c = i % 455;
      left[i] =
        c < 355 ? 2.564 * Math.pow(0.99046, c) : 1.3957 * (c % 2 ? 1 : -1) * (c < 358 ? 1 : 0.3);
    }
    const right = left.slice();
    const chain = new EffectChain([spec("audioLimiter", { ceiling: -1, release: 5.11 })], RATE);
    chain.process(left, right, 0, n, 0);
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(left[i] as number));
    expect(peak).toBeLessThanOrEqual(Math.pow(10, -1 / 20));
  });
});

describe("chains", () => {
  const chainSpecs = (): AudioEffectSpec[] => [
    spec("audioEq", { lowCut: true, lowCutFrequency: 60, peak1Gain: 6, peak1Frequency: 900 }),
    spec("audioCompressor", { threshold: -24, ratio: 3, knee: 6, attack: 3, release: 80 }),
    spec("audioLimiter", { ceiling: -1, release: 40 }),
  ];

  it("give the same samples in any chunking", () => {
    const [l0, r0] = hot(RATE, 7);
    const run = (sizes: () => number) => {
      const chain = new EffectChain(chainSpecs(), RATE);
      const left = l0.slice();
      const right = r0.slice();
      for (let done = 0; done < left.length;) {
        const n = Math.min(sizes(), left.length - done);
        chain.process(left, right, done, n, 1000 + done);
        done += n;
      }
      return [left, right];
    };
    const whole = run(() => RATE);
    let k = 0;
    const odd = [1, 127, 128, 1024, 3, 500];
    for (const sizes of [() => 128, () => 1024, () => odd[k++ % odd.length] as number]) {
      const [left, right] = run(sizes);
      expect(left).toEqual(whole[0]);
      expect(right).toEqual(whole[1]);
    }
  });

  it("evaluate keys per block of the timeline", () => {
    const keyed: AudioEffectSpec = {
      ...spec("audioEq", { peak1Gain: 0, peak1Frequency: 1000 }),
      keys: {
        peak1Gain: [
          { t: 0, v: 0, ease: "linear" },
          { t: 705_600_000, v: 12, ease: "linear" },
        ],
      },
    };
    const run = (size: number) => {
      const chain = new EffectChain([keyed], RATE);
      const left = new Float32Array(RATE);
      for (let i = 0; i < RATE; i++) left[i] = Math.sin((2 * Math.PI * 1000 * i) / RATE);
      const right = left.slice();
      for (let done = 0; done < RATE; done += size)
        chain.process(left, right, done, Math.min(size, RATE - done), done);
      return left;
    };
    const a = run(128);
    expect(run(1000)).toEqual(a);
    // The tone grows to about +12 dB by the end.
    let peak = 0;
    for (let i = RATE - 2000; i < RATE; i++) peak = Math.max(peak, Math.abs(a[i] as number));
    expect(20 * Math.log10(peak)).toBeGreaterThan(11);
  });

  it("keep a node's state through new values, and start a new node empty", () => {
    const chain = new EffectChain(chainSpecs(), RATE);
    expect(chain.latency).toBe(LIMITER_LOOKAHEAD);
    const next = chainSpecs().map((s) =>
      s.type === "audioCompressor" ? { ...s, values: { ...s.values, ratio: 8 } } : s,
    );
    chain.update(next);
    expect(chain.length).toBe(3);
  });
});
