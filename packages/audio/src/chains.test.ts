// Audio effect chains in the mix (S8.2, decision 0047): chunking never matters, the limiters'
// lookahead keeps the output on the timeline's grid, and both hosts' lane mixes give the same
// samples from the same start.

import type { AudioGraph, AudioVoice } from "@renderly/core";
import { describe, expect, it } from "vitest";
import type { AudioEffectSpec } from "./effects";
import { LIMITER_LOOKAHEAD } from "./effects";
import { LANE_CHANNELS, LaneMix, mixStart } from "./lane-mix";
import { leadsOf, Mixer, planMix, sameSources, type MixPlan } from "./mix";
import { NOISE_BANDS, NOISE_LOOKAHEAD } from "./noise";
import { AudioRing } from "./ring";

const RATE = 48_000;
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

const eq = (id: string, values: Record<string, number | boolean> = {}): AudioEffectSpec => ({
  type: "audioEq",
  id,
  enabled: true,
  values: { peak1Gain: 9, peak1Frequency: 700, lowCut: true, highShelfGain: -6, ...values },
});
const comp = (id: string, values: Record<string, number> = {}): AudioEffectSpec => ({
  type: "audioCompressor",
  id,
  enabled: true,
  values: { threshold: -24, ratio: 6, knee: 6, attack: 3, release: 80, makeup: 4, ...values },
});
const limiter = (id: string, ceiling = -1, enabled = true): AudioEffectSpec => ({
  type: "audioLimiter",
  id,
  enabled,
  values: { ceiling, release: 40 },
});

const noise = (id: string): AudioEffectSpec => ({
  type: "audioNoise",
  id,
  enabled: true,
  values: { reduction: 12, sensitivity: 2 },
  profile: Array.from({ length: NOISE_BANDS }, () => -30),
});

const graph = (
  voices: AudioVoice[],
  trackEffects: (AudioEffectSpec[] | undefined)[] = [],
  masterEffects?: AudioEffectSpec[],
): AudioGraph => ({
  sequence: "s",
  tracks: [0, 1, 2].map((i) => ({
    id: `t${i}`,
    name: "",
    kind: "audio" as const,
    ...(trackEffects[i] ? { effects: trackEffects[i] } : {}),
  })),
  voices,
  duration: Math.max(...voices.map((v) => v.end)),
  ...(masterEffects ? { masterEffects } : {}),
});

/** A loud, busy test signal per lane and channel at timeline sample n (peaks near 1.4). */
const signal = (lane: number, channel: number, n: number) =>
  Math.sin(n * (0.013 + lane * 0.004 + channel * 0.0009)) * 0.8 +
  Math.sin(n * 0.31 + lane) * 0.4 * (Math.floor(n / 4000) % 2) +
  Math.sin(n * 0.0011) * 0.2;

/** Mixes [from, to) through the Mixer alone, giving each chunk its lookahead. */
function mixDirect(
  plan: MixPlan,
  from: number,
  to: number,
  chunks: number[],
  level = 1,
): Float32Array[] {
  const mixer = new Mixer(plan);
  const ahead = mixer.lookahead;
  const out = [new Float32Array(to - from), new Float32Array(to - from)];
  let n = from;
  let c = 0;
  while (n < to) {
    const frames = Math.min(chunks[c++ % chunks.length] as number, to - n);
    const lanes = plan.lanes.map((_, lane) =>
      [0, 1].map((ch) =>
        Float32Array.from({ length: frames + ahead }, (_, i) => level * signal(lane, ch, n + i)),
      ),
    );
    const chunk = [new Float32Array(frames), new Float32Array(frames)];
    mixer.process(lanes, n, frames, chunk);
    out[0]?.set(chunk[0] as Float32Array, n - from);
    out[1]?.set(chunk[1] as Float32Array, n - from);
    n += frames;
  }
  return out;
}

/**
 * Mixes `frames` from `first` through a LaneMix over real rings, filled from the plan's start
 * in pieces of `fill` frames, read in chunks of `chunk` (as the worklet's 128 or export's 1,024).
 */
function mixLanes(
  plan: MixPlan,
  first: number,
  frames: number,
  chunk: number,
  fill: number,
): Float32Array[] {
  const rings = plan.lanes.map(() => AudioRing.create(LANE_CHANNELS, RATE));
  const start = mixStart(plan, first);
  const written = rings.map(() => start);
  const end = first + frames + 4096;
  const feed = () =>
    rings.forEach((ring, lane) => {
      const n = Math.min(fill, end - (written[lane] as number));
      if (n <= 0) {
        if (!ring.complete) ring.markComplete();
        return;
      }
      const from = written[lane] as number;
      const planes = [0, 1].map((ch) =>
        Float32Array.from({ length: n }, (_, i) => signal(lane, ch, from + i)),
      );
      written[lane] = from + ring.write(planes, 0, n);
    });
  const mix = new LaneMix(rings, plan, first, chunk);
  const out = [new Float32Array(frames), new Float32Array(frames)];
  const planes = [new Float32Array(chunk), new Float32Array(chunk)];
  let done = 0;
  for (let guard = 0; done < frames && guard < 100_000; guard++) {
    feed();
    if (!mix.prime(2048)) continue;
    const got = mix.mix(planes, Math.min(chunk, frames - done));
    out[0]?.set((planes[0] as Float32Array).subarray(0, got), done);
    out[1]?.set((planes[1] as Float32Array).subarray(0, got), done);
    done += got;
  }
  expect(done).toBe(frames);
  return out;
}

const chained = () =>
  planMix(
    graph(
      [
        voice({ clip: "a", end: sec(0.8), effects: [eq("e1"), comp("c1")] }),
        voice({
          clip: "b",
          track: 1,
          start: sec(0.2),
          end: sec(1.2),
          effects: [limiter("l1", -3)],
        }),
        voice({ clip: "c", track: 1, start: sec(1.2), end: sec(1.6), gain: 6, pan: 0.4 }),
        voice({ clip: "d", track: 2, start: sec(0.1), end: sec(1.5), channels: "mono" }),
      ],
      [[comp("c2", { threshold: -30 }), limiter("l2", -2)], undefined, [eq("e2")]],
      [eq("e3", { peak2Gain: 3 }), limiter("l3", -1)],
    ),
    () => 0,
    RATE,
  );

describe("audio effect chains in the mix", () => {
  it("plans the declared history and the leads of every stage", () => {
    const plan = chained();
    expect(plan.preroll).toBe(RATE);
    const leads = leadsOf(plan);
    expect(leads.master).toBe(LIMITER_LOOKAHEAD);
    expect(leads.tracks).toEqual([2 * LIMITER_LOOKAHEAD, LIMITER_LOOKAHEAD, LIMITER_LOOKAHEAD]);
    expect(leads.lookahead).toBe(2 * LIMITER_LOOKAHEAD);
    const plain = planMix(graph([voice()]), () => 0, RATE);
    expect(plain.preroll).toBeUndefined();
    expect(leadsOf(plain).lookahead).toBe(0);
  });

  it("gives the same samples, bit for bit, in any chunking", () => {
    const plan = chained();
    const whole = mixDirect(plan, 0, 80_000, [80_000]);
    expect(mixDirect(plan, 0, 80_000, [128])).toEqual(whole);
    expect(mixDirect(plan, 0, 80_000, [1024])).toEqual(whole);
    expect(mixDirect(plan, 0, 80_000, [1, 77, 128, 999, 3])).toEqual(whole);
    // The chains do something.
    const bare = planMix(
      graph(plan.voices.flat().map((v, i) => voice({ clip: String(i) }))),
      () => 0,
      RATE,
    );
    expect(mixDirect(bare, 0, 2048, [2048])[0]).not.toEqual(whole[0]?.subarray(0, 2048));
  });

  it("keeps the output on the timeline's grid: an idle limiter changes no sample", () => {
    // A limiter whose ceiling is never reached is a pure delay, and the leads take it back out.
    const quiet = (effects?: AudioEffectSpec[], master?: AudioEffectSpec[]) =>
      planMix(
        graph(
          [
            voice({ clip: "a", end: sec(0.5), gain: -20, ...(effects ? { effects } : {}) }),
            voice({ clip: "b", track: 1, start: sec(0.3), end: sec(0.9), gain: -20 }),
          ],
          [effects ? [limiter("l2", 0)] : undefined],
          master,
        ),
        () => 0,
        RATE,
      );
    // Clip limiters sit before the clip's volume: the signal itself stays under 0 dBTP.
    const plain = mixDirect(quiet(), 0, 45_000, [1024], 0.5);
    const limited = mixDirect(
      quiet([limiter("l1", 0)], [limiter("l3", 0), limiter("l4", 0)]),
      0,
      45_000,
      [1024],
      0.5,
    );
    let worst = 0;
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < 45_000; i++)
        worst = Math.max(worst, Math.abs((limited[c]?.[i] ?? 0) - (plain[c]?.[i] ?? 0)));
    // Not bit for bit: the signal takes another path through doubles; the same to float rounding.
    expect(worst).toBeLessThan(1e-7);
  });

  it("keeps one nested clip's effects apart in two compounds playing at once", () => {
    // S7.2 inlines a compound's sequence once per compound: the same nested clip, at the same
    // time, in two compounds. Each copy keeps its own compressor state.
    const nested = (ids: boolean) =>
      planMix(
        graph([
          voice({ clip: ids ? "n" : "n1", ...(ids ? { id: "c1/n" } : {}), effects: [comp("k")] }),
          voice({
            clip: ids ? "n" : "n2",
            ...(ids ? { id: "c2/n" } : {}),
            track: 1,
            effects: [comp("k")],
          }),
        ]),
        () => 0,
        RATE,
      );
    const copies = mixDirect(nested(false), 0, 24_000, [1024]);
    const inCompounds = mixDirect(nested(true), 0, 24_000, [1024]);
    expect(inCompounds).toEqual(copies);
    // Keyed by the clip alone, the two would share one compressor and differ from the copies.
    const shared = planMix(
      graph([
        voice({ clip: "n", effects: [comp("k")] }),
        voice({ clip: "n", track: 1, effects: [comp("k")] }),
      ]),
      () => 0,
      RATE,
    );
    expect(mixDirect(shared, 0, 24_000, [1024])).not.toEqual(copies);
  });

  it("reads a nested clip's effect keys through the compound's speed", () => {
    // A compound at 2x plays its clip's second 1 at timeline 0.5 s.
    const keyed = (at: number): AudioEffectSpec => ({
      ...eq("e", { peak1Gain: 0 }),
      keys: {
        peak1Gain: [
          { t: 0, v: 0, ease: "linear" },
          { t: at, v: 12, ease: "linear" },
        ],
      },
    });
    const plan = (over: Partial<AudioVoice>) =>
      planMix(graph([voice({ effects: [keyed(sec(1))], ...over })]), () => 0, RATE);
    const fast = mixDirect(plan({ keyRate: 2 }), 0, 24_000, [1024]);
    const slow = mixDirect(
      planMix(graph([voice({ effects: [keyed(sec(0.5))] })]), () => 0, RATE),
      0,
      24_000,
      [1024],
    );
    expect(fast).toEqual(slow);
  });

  it("a master limiter holds the ceiling on a hot mix", () => {
    const plan = planMix(
      graph(
        [
          voice({ clip: "a", end: sec(1), gain: 12 }),
          voice({ clip: "b", track: 1, end: sec(1), gain: 9 }),
        ],
        [],
        [limiter("l1", -1)],
      ),
      () => 0,
      RATE,
    );
    const out = mixDirect(plan, 0, 48_000, [1024]);
    const ceiling = Math.pow(10, -1 / 20);
    let peak = 0;
    for (const plane of out) for (const s of plane) peak = Math.max(peak, Math.abs(s));
    expect(peak).toBeLessThanOrEqual(ceiling);
    expect(peak).toBeGreaterThan(ceiling * 0.9);
  });

  it("both hosts' lane mixes give the same samples from the same start", () => {
    const plan = chained();
    const first = 30_000; // the lanes start a second (the declared history) before, at 0
    expect(mixStart(plan, first)).toBe(0);
    const worklet = mixLanes(plan, first, 40_000, 128, 700);
    const exporter = mixLanes(plan, first, 40_000, 1024, 4096);
    expect(worklet).toEqual(exporter);
    // From the very start, the same as the Mixer alone.
    const direct = mixDirect(plan, 0, 70_000, [1024]);
    expect(worklet[0]).toEqual(direct[0]?.subarray(first, first + 40_000));
    expect(worklet[1]).toEqual(direct[1]?.subarray(first, first + 40_000));
  });

  it("noise reduction on a clip, a track and the master: any chunking, both hosts, any start", () => {
    const plan = planMix(
      graph(
        [
          voice({ clip: "a", end: sec(1.8), effects: [noise("n1"), comp("c1")] }),
          voice({ clip: "b", track: 1, start: sec(0.2), end: sec(1.2), effects: [limiter("l1")] }),
        ],
        [undefined, [noise("n2")]],
        [noise("n3"), limiter("l3", -1)],
      ),
      () => 0,
      RATE,
    );
    expect(leadsOf(plan).lookahead).toBe(2 * (NOISE_LOOKAHEAD + LIMITER_LOOKAHEAD));
    const direct = mixDirect(plan, 0, 60_000, [1024]);
    expect(mixDirect(plan, 0, 60_000, [128])).toEqual(direct);
    expect(mixDirect(plan, 0, 60_000, [1, 777, 4096])).toEqual(direct);
    const worklet = mixLanes(plan, 30_000, 20_000, 128, 700);
    expect(mixLanes(plan, 30_000, 20_000, 1024, 4096)).toEqual(worklet);
    expect(worklet[0]).toEqual(direct[0]?.subarray(30_000, 50_000));
    // Started late, only the compressor and limiters still settle; the reduction itself is exact.
    const late = mixLanes(plan, 56_000, 4_000, 1024, 4096);
    for (let i = 0; i < 4_000; i++)
      expect(Math.abs((late[0]?.[i] ?? 0) - (direct[0]?.[56_000 + i] ?? 0))).toBeLessThan(1e-4);
  });

  it("a later start converges on the state a start from 0 reaches (the declared history)", () => {
    const plan = chained();
    const direct = mixDirect(plan, 0, 80_000, [1024]);
    // Starting at 1.5 s pre-rolls from 0.5 s: the chains' state has a second to settle.
    const late = mixLanes(plan, 72_000, 8_000, 1024, 4096);
    let worst = 0;
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < 8_000; i++)
        worst = Math.max(worst, Math.abs((late[c]?.[i] ?? 0) - (direct[c]?.[72_000 + i] ?? 0)));
    expect(worst).toBeLessThan(1e-4);
  });

  it("takes new effect values while playing, restarting only when the latency changes", () => {
    const plan = chained();
    const louder = planMix(
      graph(
        [voice({ clip: "a", end: sec(0.8), effects: [eq("e1", { peak1Gain: 3 }), comp("c1")] })],
        [],
      ),
      () => 0,
      RATE,
    );
    const softer = planMix(
      graph(
        [voice({ clip: "a", end: sec(0.8), effects: [eq("e1", { peak1Gain: -3 }), comp("c1")] })],
        [],
      ),
      () => 0,
      RATE,
    );
    expect(sameSources(louder, softer)).toBe(true);
    const limited = planMix(
      graph([voice({ clip: "a", end: sec(0.8), effects: [eq("e1"), limiter("l1")] })], []),
      () => 0,
      RATE,
    );
    expect(sameSources(louder, limited)).toBe(false);
    const turnedOff = planMix(
      graph(
        [voice({ clip: "a", end: sec(0.8), effects: [eq("e1"), limiter("l1", -1, false)] })],
        [],
      ),
      () => 0,
      RATE,
    );
    expect(sameSources(limited, turnedOff)).toBe(true);
    expect(plan.voices.length).toBeGreaterThan(0);
  });
});
