import { describe, expect, it } from "vitest";
import { FLICKS_PER_SECOND as S } from "@renderly/media";
import {
  exportDecoders,
  exportWorkers,
  framesEach,
  planChunks,
  sameDecoderConfig,
  type ChunkPlanOptions,
} from "./export-plan";

const plan = (options: Partial<ChunkPlanOptions>) =>
  planChunks({
    total: 1800,
    rate: [30, 1],
    from: 0,
    cuts: [],
    workers: 3,
    bitrate: 4e6,
    ...options,
  });

describe("planChunks", () => {
  it("covers every frame once, in order, whatever the cuts, rate, range and workers", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rates = [
      [24, 1],
      [30, 1],
      [60, 1],
      [30000, 1001],
      [24000, 1001],
    ] as const;
    for (let i = 0; i < 500; i++) {
      const total = 1 + Math.floor(random() * 5000);
      const rate = rates[Math.floor(random() * rates.length)] as (typeof rates)[number];
      const from = Math.floor(random() * 100) * S;
      const cuts = Array.from({ length: 30 }, () => Math.floor(random() * 300 * S));
      const workers = 2 + Math.floor(random() * 3);
      const chunks = plan({ total, rate, from, cuts, workers, bitrate: 1e6 + random() * 2e8 });
      expect(chunks[0]?.from).toBe(0);
      expect(chunks.at(-1)?.to).toBe(total);
      for (const [k, chunk] of chunks.entries()) {
        expect(chunk.to).toBeGreaterThan(chunk.from);
        expect(Number.isInteger(chunk.to)).toBe(true);
        if (k) expect(chunk.from).toBe(chunks[k - 1]?.to);
        // At most one and a half times the longest target, rounded to a keyframe.
        expect(((chunk.to - chunk.from) * rate[1]) / rate[0]).toBeLessThan(33);
      }
    }
  });

  it("begins chunks at cuts: the first output frame that shows the new clip", () => {
    const cuts = [0, 5.01, 11, 12.5, 19, 26, 33, 41, 47, 55].map((t) => Math.round(t * S));
    const starts = plan({ cuts })
      .slice(1)
      .map((c) => c.from);
    const shown = cuts.map((t) => Math.ceil((t * 30) / S));
    expect(starts.length).toBeGreaterThan(4);
    for (const k of starts) expect(shown).toContain(k);
    // A cut too far from where a chunk should end is passed over.
    expect(plan({ cuts: [Math.round(6.01 * S)], total: 360, workers: 2 })[0]?.to).toBe(120);
  });

  it("counts cuts from the range's start", () => {
    const chunks = plan({ from: 10 * S, total: 300, workers: 2, cuts: [13 * S, 15 * S] });
    expect(chunks.map((c) => c.from)).toContain(90);
  });

  it("without a cut near, begins where a single pass has a keyframe (every 2 s)", () => {
    for (const { from } of plan({})) expect(from % 60).toBe(0);
    // NTSC: the first frame at or after each even second.
    for (const { from } of plan({ rate: [30000, 1001] })) {
      const [at, before] = [(from * 1001) / 30000, ((from - 1) * 1001) / 30000];
      expect(from === 0 || Math.floor(at / 2) > Math.floor(before / 2)).toBe(true);
    }
  });

  it("makes shorter chunks when the bitrate is high, so few bytes wait in memory", () => {
    const longest = (bitrate: number) =>
      Math.max(...plan({ total: 18000, bitrate }).map((c) => c.to - c.from));
    expect(longest(4e6)).toBe(600);
    expect(longest(50e6)).toBeLessThanOrEqual(120);
  });
});

describe("exportWorkers", () => {
  const load = { budget: 4, slowEncoder: true, frames: 1800, movingTexts: 0 };
  it("splits only what several workers finish sooner", () => {
    expect(exportWorkers(load)).toBe(4);
    expect(exportWorkers({ ...load, slowEncoder: false })).toBe(1);
    expect(exportWorkers({ ...load, slowEncoder: false, movingTexts: 60 })).toBe(2);
    // A machine whose cores one software encoder already fills.
    expect(exportWorkers({ ...load, budget: 2 })).toBe(1);
    expect(exportWorkers({ ...load, budget: 2, movingTexts: 60 })).toBe(2);
    expect(exportWorkers({ ...load, frames: 100 })).toBe(1);
    expect(exportWorkers({ ...load, budget: 1 })).toBe(1);
    // Footage played backwards holds too many frames to do it several times over.
    expect(exportWorkers({ ...load, reversed: true })).toBe(1);
  });
});

describe("sameDecoderConfig", () => {
  const config = (change: Partial<VideoDecoderConfig> = {}): VideoDecoderConfig => ({
    codec: "avc1.640028",
    codedWidth: 1920,
    codedHeight: 1080,
    description: new Uint8Array([1, 2, 3]),
    ...change,
  });
  it("compares the codec, the size, the colour space and the description's bytes", () => {
    expect(
      sameDecoderConfig(config(), config({ description: new Uint8Array([1, 2, 3]).buffer })),
    ).toBe(true);
    expect(sameDecoderConfig(config(), config({ description: new Uint8Array([1, 2, 4]) }))).toBe(
      false,
    );
    expect(sameDecoderConfig(config(), config({ codec: "avc1.42001f" }))).toBe(false);
    expect(sameDecoderConfig(config(), config({ colorSpace: { fullRange: true } }))).toBe(false);
    expect(sameDecoderConfig(config(), undefined)).toBe(false);
  });
});

describe("exportDecoders", () => {
  const runs = (...spans: [number, number][]) => spans.map(([start, end]) => ({ start, end }));

  it("has one for every run on screen at once and one ahead, between the base and the most", () => {
    const many = runs(...Array.from({ length: 7 }, (_, i): [number, number] => [i, 20]));
    expect(exportDecoders([], 0, 10, 12)).toBe(4);
    expect(exportDecoders(runs([0, 5], [5, 10], [10, 15], [15, 20], [20, 25]), 0, 25, 12)).toBe(4);
    expect(exportDecoders(many, 0, 20, 12)).toBe(8);
    expect(exportDecoders(many, 0, 20, 6)).toBe(6);
    // Only what the range shows: at most four of them have started by 4.
    expect(exportDecoders(many, 0, 4, 12)).toBe(5);
  });

  it("lets each decoder have fewer frames out when there are many, never under three", () => {
    expect([1, 4, 6, 8, 12].map(framesEach)).toEqual([6, 6, 4, 3, 3]);
  });
});
