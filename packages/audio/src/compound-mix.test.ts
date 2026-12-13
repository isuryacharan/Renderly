// Null tests of a compound's sound (S7.2, decision 0041): a compound mixes exactly like the same
// settings on the clips themselves, in any chunking.
import { CURRENT_VERSION, evaluateAudio, projectSchema, type Project } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { Mixer, planMix, type MixPlan } from "./mix";

const RATE = 48_000;
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const id = (prefix: string) => prefix.padEnd(16, "0");
const MAIN = id("sq");
const NEST = id("nq");
const AV = id("mav");

const signal = (lane: number, channel: number, n: number) =>
  Math.sin(n * (0.01 + lane * 0.003 + channel * 0.0007)) * (0.5 + 0.1 * lane);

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

const audioClip = (name: string, start: number, duration: number, components: unknown[] = []) => ({
  id: id(`c${name}`),
  media: AV,
  start,
  duration,
  in: s(5),
  speed: 1,
  enabled: true,
  components,
});

function project(sequences: unknown[]): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Sound",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(60),
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
      },
    ],
    sequences: sequences.map((q) => ({
      width: 1920,
      height: 1080,
      fps: [30, 1],
      ...(q as object),
    })),
  });
}

/** The inner clip's own sound: keyed volume, a pan and fades. */
const inner = [
  {
    type: "audio",
    gain: -3,
    pan: -0.25,
    keys: {
      gain: [
        { t: 0, v: -12, ease: "linear" },
        { t: s(1.5), v: 0, ease: "linear" },
      ],
    },
  },
  { type: "audioFade", in: s(0.2), out: s(0.3), inCurve: "equalPower", outCurve: "sCurve" },
];

const plan = (p: Project) => planMix(evaluateAudio(p, MAIN), () => 0, RATE);
const span = (from: number, to: number) => [Math.round(from * RATE), Math.round(to * RATE)];

describe("a compound's sound", () => {
  it("at the identity mixes the same samples as the clips themselves", () => {
    const flat = project([
      {
        id: MAIN,
        name: "Main",
        tracks: [{ id: id("tv"), kind: "video", clips: [audioClip("e", s(1), s(2), inner)] }],
      },
    ]);
    const nested = project([
      {
        id: MAIN,
        name: "Main",
        tracks: [
          {
            id: id("tv"),
            kind: "video",
            clips: [
              {
                id: id("ck"),
                sequence: NEST,
                start: s(1),
                duration: s(2),
                in: 0,
                speed: 1,
                enabled: true,
                components: [],
              },
            ],
          },
        ],
      },
      {
        id: NEST,
        name: "Nest",
        tracks: [{ id: id("tn"), kind: "audio", clips: [audioClip("e", 0, s(2), inner)] }],
      },
    ]);
    const [a, b] = span(0.5, 3.5) as [number, number];
    const want = mix(plan(flat), a, b, [1024]);
    const got = mix(plan(nested), a, b, [1024]);
    expect(Array.from(got[0] as Float32Array)).toEqual(Array.from(want[0] as Float32Array));
    expect(Array.from(got[1] as Float32Array)).toEqual(Array.from(want[1] as Float32Array));
  });

  it("its volume, balance and fades equal the same settings on the clip, bit for bit", () => {
    const own = [
      { type: "audio", gain: -6, pan: 0.5 },
      { type: "audioFade", in: s(0.25), out: s(0.4), inCurve: "slow", outCurve: "fast" },
    ];
    const flat = project([
      {
        id: MAIN,
        name: "Main",
        tracks: [{ id: id("tv"), kind: "video", clips: [audioClip("e", s(1), s(2), own)] }],
      },
    ]);
    const nested = project([
      {
        id: MAIN,
        name: "Main",
        tracks: [
          {
            id: id("tv"),
            kind: "video",
            clips: [
              {
                id: id("ck"),
                sequence: NEST,
                start: s(1),
                duration: s(2),
                in: 0,
                speed: 1,
                enabled: true,
                components: own,
              },
            ],
          },
        ],
      },
      {
        id: NEST,
        name: "Nest",
        tracks: [{ id: id("tn"), kind: "audio", clips: [audioClip("e", 0, s(2))] }],
      },
    ]);
    const [a, b] = span(0.5, 3.5) as [number, number];
    const want = mix(plan(flat), a, b, [128]);
    const got = mix(plan(nested), a, b, [128]);
    expect(Array.from(got[0] as Float32Array)).toEqual(Array.from(want[0] as Float32Array));
    expect(Array.from(got[1] as Float32Array)).toEqual(Array.from(want[1] as Float32Array));
  });

  it("gives the same samples in any chunking, trimmed and at another speed", () => {
    const nested = project([
      {
        id: MAIN,
        name: "Main",
        tracks: [
          {
            id: id("tv"),
            kind: "video",
            clips: [
              {
                id: id("ck"),
                sequence: NEST,
                start: s(1),
                duration: s(1.5),
                in: s(0.5),
                speed: 1.5,
                enabled: true,
                components: [
                  {
                    type: "audio",
                    gain: 0,
                    pan: 0,
                    keys: {
                      pan: [
                        { t: 0, v: -1, ease: "linear" },
                        { t: s(1.5), v: 1, ease: "linear" },
                      ],
                    },
                  },
                  { type: "audioFade", in: s(0.1), out: s(0.2) },
                ],
              },
            ],
          },
        ],
      },
      {
        id: NEST,
        name: "Nest",
        tracks: [{ id: id("tn"), kind: "audio", clips: [audioClip("e", 0, s(3), inner)] }],
      },
    ]);
    const p = plan(nested);
    // The compound cut the clip's fade-in off: its fades are measured from the clip's own edges.
    expect(p.voices[0]?.[0]?.fadeStart).toBeLessThan(p.voices[0]?.[0]?.start as number);
    const [a, b] = span(0.9, 2.6) as [number, number];
    const quanta = mix(p, a, b, [128]);
    const chunks = mix(p, a, b, [1024]);
    const odd = mix(p, a, b, [37, 500, 3]);
    for (const other of [chunks, odd]) {
      expect(Array.from(other[0] as Float32Array)).toEqual(Array.from(quanta[0] as Float32Array));
      expect(Array.from(other[1] as Float32Array)).toEqual(Array.from(quanta[1] as Float32Array));
    }
    expect(Math.max(...Array.from(quanta[0] as Float32Array).map(Math.abs))).toBeGreaterThan(0.01);
  });
});

describe("a remapped compound's sound (S9.6, decision 0056)", () => {
  const remapped = (keys: [number, number][], own: unknown[] = [], extra: object = {}) =>
    project([
      {
        id: MAIN,
        name: "Main",
        tracks: [
          {
            id: id("tv"),
            kind: "video",
            clips: [
              {
                id: id("ck"),
                sequence: NEST,
                start: s(1),
                duration: s(3),
                in: 0,
                speed: 1,
                enabled: true,
                components: [
                  ...(keys.length > 0
                    ? [
                        {
                          type: "remap",
                          time: 0,
                          keys: {
                            time: keys.map(([t, v]) => ({ t: s(t), v: s(v), ease: "linear" })),
                          },
                        },
                      ]
                    : []),
                  ...own,
                ],
                ...extra,
              },
            ],
          },
        ],
      },
      {
        id: NEST,
        name: "Nest",
        tracks: [{ id: id("tn"), kind: "video", clips: [audioClip("e", s(0.5), s(2), inner)] }],
      },
    ]);
  const [from, to] = span(1, 4) as [number, number];
  /** The gain the mix gives the left channel's input at each sample where there is enough of it. */
  const gains = (p: Project, chunks = [1024]) => {
    const [left] = mix(plan(p), from, to, chunks);
    return Array.from(left as Float32Array, (v, i) => {
      const x = signal(0, 0, from + i);
      return Math.abs(x) > 0.2 ? v / x : NaN;
    });
  };
  const close = (a: number[], b: number[]) => {
    let worst = 0;
    a.forEach((v, i) => {
      const w = b[i] as number;
      if (!Number.isNaN(v) && !Number.isNaN(w)) worst = Math.max(worst, Math.abs(v - w));
    });
    return worst;
  };

  it("mapped straight through, or at one speed, mixes as the compound itself does", () => {
    const own = [
      { type: "audio", gain: -2 },
      { type: "audioFade", in: s(0.4), out: s(0.4) },
    ];
    expect(
      close(
        gains(
          remapped(
            [
              [0, 0],
              [3, 3],
            ],
            own,
          ),
        ),
        gains(remapped([], own)),
      ),
    ).toBeLessThan(1e-4);
    const fast = gains(remapped([], own, { speed: 0.5 }));
    expect(
      close(
        gains(
          remapped(
            [
              [0, 0],
              [3, 1.5],
            ],
            own,
          ),
        ),
        fast,
      ),
    ).toBeLessThan(1e-3);
  });

  it("run backwards, its keys and fades run backwards", () => {
    const forwards = gains(
      remapped([
        [0, 0],
        [3, 3],
      ]),
    );
    const backwards = gains(
      remapped([
        [0, 3],
        [3, 0],
      ]),
    );
    expect(close(backwards, [...forwards].reverse())).toBeLessThan(2e-3);
    expect(Math.max(...forwards.filter((v) => !Number.isNaN(v)))).toBeGreaterThan(0.5);
  });

  it("gives the same samples in any chunks", () => {
    const p = remapped([
      [0, 0],
      [1, 2],
      [1.5, 2],
      [3, 0.2],
    ]);
    const a = mix(plan(p), from, to, [1024]);
    for (const chunks of [[128], [777, 64, 2048]]) {
      const b = mix(plan(p), from, to, chunks);
      expect(a.map((x, i) => x.every((v, k) => v === b[i]?.[k]))).toEqual([true, true]);
    }
  });
});
