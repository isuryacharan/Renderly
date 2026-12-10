import { describe, expect, it } from "vitest";
import { LIMITS, flatness } from "./soak-e2e.mjs";

const run = (n, f) => Array.from({ length: n }, (_, i) => f(i));

describe("soak flatness", () => {
  it("passes flat memory, ignoring the warm-up", () => {
    // Memory climbs during the first fifth (caches filling), then stays level.
    const samples = run(30, (i) => ({
      heapMB: i < 6 ? 10 + i * 5 : 40 + (i % 3) * 0.5,
      gpuMB: i < 6 ? i * 20 : 120,
      videoMB: i < 6 ? 900 + i * 50 : 1250 + (i % 2) * 90,
      gpuAllocMB: 450 + (i % 3) * 60,
      arrayBufferMB: 580 + (i % 2) * 50,
      workerObjectsMB: 2,
      processMB: i < 6 ? 500 + i * 50 : 820 + (i % 2) * 10,
    }));
    const result = flatness(samples);
    expect(result.ok).toBe(true);
    expect(result.rows.every((r) => r.measured)).toBe(true);
  });

  it("fails a slow leak in any measure", () => {
    const base = {
      heapMB: 40,
      gpuMB: 120,
      videoMB: 1200,
      gpuAllocMB: 500,
      arrayBufferMB: 600,
      workerObjectsMB: 2,
      processMB: 3600,
    };
    const leak = (key, perSample) =>
      flatness(run(30, (i) => ({ ...base, [key]: base[key] + i * perSample })));
    // 0.5 MB a sample over 24 samples after warm-up is about 12 MB between the two windows.
    expect(leak("heapMB", 0.5).ok).toBe(false);
    expect(leak("heapMB", 0.1).ok).toBe(true);
    expect(leak("gpuMB", 8).rows.find((r) => r.key === "gpuMB")?.pass).toBe(false);
    expect(leak("gpuMB", 4).ok).toBe(true);
    expect(leak("videoMB", 8).rows.find((r) => r.key === "videoMB")?.pass).toBe(false);
    expect(leak("videoMB", 4).ok).toBe(true);
    expect(leak("gpuAllocMB", 4).rows.find((r) => r.key === "gpuAllocMB")?.pass).toBe(false);
    expect(leak("arrayBufferMB", 4).rows.find((r) => r.key === "arrayBufferMB")?.pass).toBe(false);
    expect(leak("workerObjectsMB", 1).rows.find((r) => r.key === "workerObjectsMB")?.pass).toBe(
      false,
    );
    expect(leak("workerObjectsMB", 0.5).ok).toBe(true);
  });

  it("reports private process memory without judging it", () => {
    const result = flatness(run(30, (i) => ({ heapMB: 40, gpuMB: 120, processMB: 800 + i * 20 })));
    const row = result.rows.find((r) => r.key === "processMB");
    expect(row?.measured).toBe(true);
    expect(row?.growth).toBeGreaterThan(300);
    expect(row?.limit).toBe(null);
    expect(result.ok).toBe(true);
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
