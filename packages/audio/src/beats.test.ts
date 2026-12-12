import { describe, expect, test } from "vitest";
import { BEAT_SIGNALS, compareBeats, Painter } from "./beat-signals";
import { BeatDetector, MIN_CLARITY } from "./beats";

/** One frame at 30 frames a second. */
const FRAME = 1 / 30;

function detect(samples: Float32Array, rate: number, chunk = samples.length) {
  const detector = new BeatDetector(rate);
  for (let i = 0; i < samples.length; i += chunk) detector.push(samples.subarray(i, i + chunk));
  return detector.finish();
}

function painted(paint: (p: Painter) => void, seconds = 30): Float32Array {
  const p = new Painter(seconds);
  paint(p);
  return p.samples;
}

/** Signals whose beats are found at another metrical level: every second beat. */
const HALF_TIME = new Set(["fast broken beat 172"]);

describe("beats of sounds whose beats are known", () => {
  for (const [name, make] of Object.entries(BEAT_SIGNALS)) {
    const half = HALF_TIME.has(name);
    test(`${name}${half ? " (found at half time)" : ""}`, { timeout: 30_000 }, () => {
      const signal = make();
      const reference = half ? signal.beats.filter((_, i) => i % 2 === 1) : signal.beats;
      const result = detect(signal.samples, signal.rate);
      const c = compareBeats(
        result.beats.map((b) => b.time),
        reference,
        FRAME,
      );
      expect({ missed: c.missed, extra: c.extra }).toEqual({ missed: [], extra: [] });
      expect(result.clarity).toBeGreaterThan(MIN_CLARITY);
      for (const b of result.beats) {
        expect(b.strength).toBeGreaterThanOrEqual(0);
        expect(b.strength).toBeLessThanOrEqual(1);
      }
    });
  }
});

test("the same beats at every sample rate", { timeout: 60_000 }, () => {
  for (const rate of [8_000, 22_050, 44_100, 96_000, 192_000]) {
    const { samples, beats } = BEAT_SIGNALS["drums swung"]!({ rate, seconds: 15 });
    const times = detect(samples, rate).beats.map((b) => b.time);
    const c = compareBeats(times, beats, FRAME);
    expect([rate, c.missed, c.extra]).toEqual([rate, [], []]);
    expect(c.worst).toBeLessThan(0.002);
  }
});

test("chunks of any size give the same beats", { timeout: 30_000 }, () => {
  const { samples, rate } = BEAT_SIGNALS["drums syncopated"]!({ seconds: 12 });
  const whole = detect(samples, rate);
  expect(whole.beats.length).toBeGreaterThan(15);
  for (const chunk of [127, 1_024, 48_001]) expect(detect(samples, rate, chunk)).toEqual(whole);
});

describe("sound without a beat has none", () => {
  const cases: Record<string, (p: Painter) => void> = {
    silence: () => undefined,
    hiss: (p) => p.hiss(0.2),
    "a held tone": (p) => {
      for (let i = 0; i < p.samples.length; i++) p.samples[i] = 0.3 * Math.sin(i * 0.05);
    },
    "hits at random times": (p) => {
      let t = 0.3;
      let k = 1;
      while (t < 29) {
        p.hit("snare", t);
        k = (k * 16_807) % 2_147_483_647;
        t += 0.12 + 1.1 * (k / 2_147_483_647);
      }
    },
  };
  for (const [name, paint] of Object.entries(cases))
    test(name, { timeout: 30_000 }, () => {
      expect(detect(painted(paint), 48_000).beats).toEqual([]);
    });
  test("less than two seconds", () => {
    expect(detect(new Float32Array(48_000), 48_000).beats).toEqual([]);
  });
});
