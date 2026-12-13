import { describe, expect, it } from "vitest";
import { SpeechDetector, type SpeechSpan } from "./speech";
import { random, speechLike } from "./speech-signals";

const RATE = 48000;

function detect(samples: Float32Array, rate = RATE, chunk = samples.length): SpeechSpan[] {
  const detector = new SpeechDetector(rate);
  for (let i = 0; i < samples.length; i += chunk) {
    const part = samples.subarray(i, i + chunk);
    detector.push(part, part.length);
  }
  return detector.finish();
}

const PHRASES: [number, number][] = [
  [1, 2.4],
  [3.5, 5],
  [7, 7.6],
  [9, 12],
];

describe("speech detection", () => {
  for (const rate of [16000, 44100, 48000])
    it(`finds each phrase within 50 ms at ${rate} Hz, under a light hiss`, () => {
      const { samples, phrases } = speechLike(14, PHRASES, { rate, seed: 3, hiss: 0.002 });
      const found = detect(samples, rate);
      expect(found).toHaveLength(phrases.length);
      found.forEach((span, i) => {
        const { from, to } = phrases[i] as { from: number; to: number };
        expect(Math.abs(span.from - from)).toBeLessThan(0.05);
        expect(Math.abs(span.to - to)).toBeLessThan(0.05);
      });
    });

  it("gives the same spans in any chunks", () => {
    const { samples } = speechLike(8, PHRASES.slice(0, 2), { rate: RATE, seed: 5, hiss: 0.003 });
    const whole = detect(samples);
    expect(whole.length).toBeGreaterThan(0);
    for (const chunk of [1, 777, 1024]) expect(detect(samples, RATE, chunk)).toEqual(whole);
  });

  it("finds nothing in silence, hiss, knocks, hum or too little sound", () => {
    const seconds = 8;
    const next = random(9);
    const make = (f: (i: number) => number) =>
      Float32Array.from({ length: seconds * RATE }, (_, i) => f(i));
    expect(detect(make(() => 0))).toEqual([]);
    expect(detect(make(() => (next() - 0.5) * 0.1))).toEqual([]);
    expect(detect(make((i) => 0.1 * Math.sin((2 * Math.PI * 50 * i) / RATE)))).toEqual([]);
    const knock = make((i) => (next() - 0.5) * Math.exp(-(i % RATE) / 400));
    expect(detect(knock)).toEqual([]);
    expect(detect(new Float32Array(100))).toEqual([]);
    expect(new SpeechDetector(RATE).finish()).toEqual([]);
  });
});
