import { describe, expect, it } from "vitest";
import { LIMITS, flatness } from "./soak-e2e.mjs";

const run = (n, f) => Array.from({ length: n }, (_, i) => f(i));

describe("soak flatness", () => {
  it("passes flat memory, ignoring the warm-up", () => {
    // Memory climbs during the first fifth (caches filling), then stays level.
    const samples = run(30, (i) => ({
      heapMB: i < 6 ? 10 + i * 5 : 40 + (i % 3) * 0.5,
      gpuMB: i < 6 ? i * 20 : 120,
      processMB: i < 6 ? 500 + i * 50 : 820 + (i % 2) * 10,
    }));
    const result = flatness(samples);
    expect(result.ok).toBe(true);
    expect(result.rows.every((r) => r.measured)).toBe(true);
  });

  it("fails a slow leak in any measure", () => {
    const leak = (key, perSample) =>
      flatness(
        run(30, (i) => ({
          heapMB: 40,
          gpuMB: 120,
          processMB: 800,
          [key]: { heapMB: 40, gpuMB: 120, processMB: 800 }[key] + i * perSample,
        })),
      );
    // 0.5 MB a sample over 24 samples after warm-up is about 12 MB between the two windows.
    expect(leak("heapMB", 0.5).ok).toBe(false);
    expect(leak("heapMB", 0.1).ok).toBe(true);
    expect(leak("gpuMB", 8).rows.find((r) => r.key === "gpuMB")?.pass).toBe(false);
    expect(leak("gpuMB", 4).ok).toBe(true);
    expect(leak("processMB", 4).rows.find((r) => r.key === "processMB")?.pass).toBe(false);
    expect(leak("processMB", 1).ok).toBe(true);
  });

  it("leaves a measure the system does not give out of the verdict", () => {
    const result = flatness(run(30, () => ({ heapMB: 40, gpuMB: 120, processMB: null })));
    expect(result.ok).toBe(true);
    expect(result.rows.find((r) => r.key === "processMB")?.measured).toBe(false);
  });

  it("needs enough samples", () => {
    expect(flatness(run(3, () => ({ heapMB: 1, gpuMB: 1, processMB: 1 }))).ok).toBe(false);
    expect(LIMITS.gpuMB).toBeLessThan(2 * 66);
  });
});
