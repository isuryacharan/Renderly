import type { AudioGraph, AudioVoice } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { BLOCK, dbToGain, fadeShape, Mixer, panGains, planMix, type MixPlan } from "./mix";

const RATE = 48_000;
const F = 705_600_000 / RATE; // flicks per sample (14,700)
const sec = (s: number) => Math.round(s * 705_600_000);

const voice = (over: Partial<AudioVoice> = {}): AudioVoice => ({
  clip: "c",
  track: 0,
  media: "m",
  stream: 0,
  in: 0,
  start: 0,
  end: sec(1),
  gain: 0,
  pan: 0,
  channels: "stereo",
  fadeIn: 0,
  fadeOut: 0,
  fadeInCurve: "linear",
  fadeOutCurve: "linear",
  ...over,
});

const graph = (voices: AudioVoice[], tracks = 2): AudioGraph => ({
  sequence: "s",
  tracks: Array.from({ length: tracks }, (_, i) => ({ id: `t${i}`, name: "", kind: "audio" })),
  voices,
  duration: Math.max(...voices.map((v) => v.end)),
});

/** A distinct test signal per lane and channel, at timeline sample n. */
const signal = (lane: number, channel: number, n: number) =>
  Math.sin(n * (0.01 + lane * 0.003 + channel * 0.0007)) * (0.5 + 0.1 * lane);

/** Mixes [from, to) of a plan in chunks of the sizes given (cycled), into one stereo buffer. */
function mix(plan: MixPlan, from: number, to: number, chunks: number[]): Float32Array[] {
  const mixer = new Mixer(plan);
  const out = [new Float32Array(to - from), new Float32Array(to - from)];
  let n = from;
  let c = 0;
  while (n < to) {
    const frames = Math.min(chunks[c++ % chunks.length] as number, to - n);
    const lanes = plan.lanes.map((_, lane) =>
      [0, 1].map((ch) => Float32Array.from({ length: frames }, (_, i) => signal(lane, ch, n + i))),
    );
    const chunk = [new Float32Array(frames), new Float32Array(frames)];
    mixer.process(lanes, n, frames, chunk);
    out[0]?.set(chunk[0] as Float32Array, n - from);
    out[1]?.set(chunk[1] as Float32Array, n - from);
    n += frames;
  }
  return out;
}

describe("planMix", () => {
  it("puts voices on the fewest lanes, a lane never playing two at once", () => {
    const plan = planMix(
      graph([
        voice({ clip: "a", start: 0, end: sec(2) }),
        voice({ clip: "b", start: sec(1), end: sec(3), track: 1 }),
        voice({ clip: "c", start: sec(2), end: sec(4) }),
        voice({ clip: "d", start: sec(3), end: sec(5), media: "gone" }),
      ]),
      (m) => (m === "gone" ? null : 0),
      RATE,
    );
    expect(plan.lanes).toHaveLength(2);
    expect(plan.voices.map((lane) => lane.map((v) => v.start))).toEqual([[0, 2 * RATE], [RATE]]);
    expect(plan.lanes[0]?.[1]).toMatchObject({ source: 0, in: 0, out: sec(2), start: sec(2) });
  });

  it("keeps a reversed voice's reading direction on its lane (S9.5)", () => {
    const plan = planMix(
      graph([
        voice({ in: sec(1), reverse: sec(10) }),
        voice({ clip: "d", start: sec(1), end: sec(2) }),
      ]),
      () => 0,
      RATE,
    );
    expect(plan.lanes[0]?.[0]).toMatchObject({ in: sec(1), out: sec(2), reverse: sec(10) });
    expect(plan.lanes[0]?.[1]).not.toHaveProperty("reverse");
  });
});

describe("Mixer", () => {
  const busy = planMix(
    graph([
      voice({
        clip: "a",
        start: 0,
        end: sec(0.5),
        fadeIn: sec(0.1),
        fadeOut: sec(0.2),
        fadeOutCurve: "equalPower",
        gainKeys: [
          { t: 0, v: -12, ease: "linear" },
          { t: sec(0.3), v: 3, ease: "auto" },
        ],
        panKeys: [
          { t: 0, v: -1, ease: "linear" },
          { t: sec(0.5), v: 1, ease: "linear" },
        ],
      }),
      voice({ clip: "b", start: sec(0.1), end: sec(0.4), channels: "mono", pan: 0.3, track: 1 }),
      voice({ clip: "c", start: sec(0.25), end: sec(0.6), channels: "swap", gain: -6 }),
    ]),
    () => 0,
    RATE,
  );

  it("gives the same samples, bit for bit, whatever the chunk sizes", () => {
    const from = 1_000;
    const to = Math.round(0.6 * RATE);
    const quanta = mix(busy, from, to, [128]);
    for (const chunks of [[1024], [1], [77, 300, 5, 1024], [to - from]]) {
      const other = mix(busy, from, to, chunks);
      for (const c of [0, 1])
        expect([...new Uint32Array((other[c] as Float32Array).buffer)]).toEqual([
          ...new Uint32Array((quanta[c] as Float32Array).buffer),
        ]);
    }
  });

  it("applies volume, fades, channel mapping and pan", () => {
    const one = (over: Partial<AudioVoice>, n: number) => {
      const plan = planMix(graph([voice(over)]), () => 0, RATE);
      const out = mix(plan, n, n + 1, [1]);
      return [out[0]?.[0] ?? NaN, out[1]?.[0] ?? NaN];
    };
    const n = 10_000;
    const [l, r] = [signal(0, 0, n), signal(0, 1, n)];
    const close = (actual: number[], expected: number[]) =>
      actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i] ?? NaN, 5));
    close(one({}, n), [l, r]);
    close(one({ gain: -6 }, n), [l * dbToGain(-6), r * dbToGain(-6)]);
    close(one({ gain: -60 }, n), [0, 0]);
    close(one({ channels: "swap" }, n), [r, l]);
    close(one({ channels: "left" }, n), [l, l]);
    close(one({ channels: "mono" }, n), [(l + r) / 2, (l + r) / 2]);
    // Stereo pans as a balance; mono with equal power.
    close(one({ pan: 0.5 }, n), [l * 0.5, r]);
    const [pl, pr] = panGains("mono", 1);
    expect([pl, pr].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([
      0,
      Math.round(Math.SQRT2 * 1e6) / 1e6,
    ]);
    // A quarter into a linear fade in of 1 s.
    close(one({ fadeIn: sec(1), end: sec(2) }, RATE / 4), [
      signal(0, 0, RATE / 4) * 0.25,
      signal(0, 1, RATE / 4) * 0.25,
    ]);
  });

  it("interpolates volume keys between fixed points of the timeline", () => {
    const plan = planMix(
      graph([
        voice({
          gainKeys: [
            { t: 0, v: 0, ease: "linear" },
            { t: sec(1), v: -20, ease: "linear" },
          ],
        }),
      ]),
      () => 0,
      RATE,
    );
    const n = BLOCK * 100;
    const out = mix(plan, n, n + 1, [1]);
    const expected = dbToGain(-20 * ((n * F) / sec(1)));
    expect((out[0]?.[0] ?? 0) / signal(0, 0, n)).toBeCloseTo(expected, 6);
  });

  it("measures the peak of each track and of the master", () => {
    const mixer = new Mixer(busy);
    const frames = 4_800;
    const lanes = busy.lanes.map((_, lane) =>
      [0, 1].map((ch) =>
        Float32Array.from({ length: frames }, (_, i) => signal(lane, ch, 9_000 + i)),
      ),
    );
    const out = [new Float32Array(frames), new Float32Array(frames)];
    mixer.process(lanes, 9_000, frames, out);
    expect(mixer.levels.tracks[0]).toBeGreaterThan(0);
    expect(mixer.levels.tracks[1]).toBeGreaterThan(0);
    expect(mixer.levels.master[0]).toBeCloseTo(
      Math.max(...(out[0] as Float32Array).map(Math.abs)),
      6,
    );
    mixer.resetLevels();
    expect(mixer.levels.master).toEqual([0, 0]);
  });
});

describe("fadeShape", () => {
  it("runs from silent to full for every curve, equal power at -3 dB half way", () => {
    for (const curve of ["linear", "equalPower", "slow", "fast", "sCurve"] as const) {
      expect(fadeShape(curve, 0)).toBe(0);
      expect(fadeShape(curve, 1)).toBeCloseTo(1, 12);
    }
    expect(fadeShape("equalPower", 0.5)).toBeCloseTo(Math.SQRT1_2, 12);
    // Two equal-power fades crossing keep the power constant.
    for (const x of [0.1, 0.37, 0.8])
      expect(fadeShape("equalPower", x) ** 2 + fadeShape("equalPower", 1 - x) ** 2).toBeCloseTo(
        1,
        12,
      );
  });
});

describe("loudness gains (S8.1)", () => {
  it("a clip's trim and the master's gain scale the mix exactly, in any chunking", () => {
    const plain = planMix(graph([voice({ end: sec(0.5) })]), () => 0, RATE);
    const gained = planMix(
      { ...graph([voice({ end: sec(0.5), trim: 6 })]), master: -2 },
      () => 0,
      RATE,
    );
    expect(gained.master).toBeCloseTo(Math.pow(10, -2 / 20), 12);
    expect(gained.voices[0]?.[0]?.trim).toBeCloseTo(Math.pow(10, 6 / 20), 12);
    const a = mix(plain, 0, 24_000, [1024]);
    const b = mix(gained, 0, 24_000, [128, 1024, 77]);
    const c = mix(gained, 0, 24_000, [1024]);
    const scale = Math.pow(10, 4 / 20);
    for (let i = 0; i < 24_000; i += 97) {
      expect(b[0]?.[i]).toBeCloseTo((a[0]?.[i] ?? 0) * scale, 5);
      expect(b[1]?.[i]).toBeCloseTo((a[1]?.[i] ?? 0) * scale, 5);
    }
    expect(b).toEqual(c);
  });

  it("no gains leave the plan as it was", () => {
    const plan = planMix(graph([voice()]), () => 0, RATE);
    expect("master" in plan).toBe(false);
    expect("trim" in (plan.voices[0]?.[0] ?? {})).toBe(false);
  });
});
