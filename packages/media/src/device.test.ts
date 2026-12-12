import { describe, expect, it } from "vitest";
import {
  addressWidth,
  budgetsFor,
  HIGH_BUDGETS,
  isSoftwareRenderer,
  UNKNOWN_DEVICE,
  withGpu,
} from "./device";

const machine = (memoryGB: number | null, cores: number | null, more = {}) => ({
  ...UNKNOWN_DEVICE,
  memoryGB,
  cores,
  ...more,
});

describe("budgetsFor", () => {
  it("keeps the M0 budgets on an unknown device and on a good one", () => {
    for (const device of [UNKNOWN_DEVICE, machine(8, 28), machine(8, 8, { bitness: 64 })]) {
      const budgets = budgetsFor(device);
      expect(budgets.tier).toBe("high");
      expect(budgets.reasons).toEqual([]);
      expect(budgets).toMatchObject(HIGH_BUDGETS);
    }
    // The S0 constants: six decoders, six frames in flight, 1.5 GB, a 12-entry scrub cache.
    expect(HIGH_BUDGETS).toMatchObject({
      decoderPool: 6,
      framesInFlight: 6,
      gpuMemoryMB: 1536,
      frameCacheEntries: 12,
      filmstripBitmaps: 600,
    });
    // S1.6's probe pool: a quarter of the cores, two to four.
    expect(budgetsFor(machine(8, 28)).probeWorkers).toBe(4);
    expect(budgetsFor(machine(8, 8)).probeWorkers).toBe(2);
  });

  it("gives one export up to four workers by cores, and a single pass on small machines", () => {
    expect(budgetsFor(machine(8, 28)).exportWorkers).toBe(4);
    expect(budgetsFor(machine(8, 8)).exportWorkers).toBe(2);
    expect(budgetsFor(machine(8, 4)).exportWorkers).toBe(1);
    expect(budgetsFor(machine(2, 8)).exportWorkers).toBe(1);
    // A 32-bit browser's tab runs out of address space with three workers (decision 0051).
    expect(budgetsFor({ ...machine(8, 28), bitness: 32 }).exportWorkers).toBe(1);
  });

  it("knows a 32-bit browser on 64-bit Windows, whose bitness hint is the processor's", () => {
    expect(addressWidth({ bitness: "64", wow64: true })).toBe(32);
    expect(addressWidth({ bitness: "64", wow64: false })).toBe(64);
    expect(addressWidth({ bitness: "64" })).toBe(64);
    expect(addressWidth({ bitness: "32", wow64: false })).toBe(32);
    expect(addressWidth({})).toBe(null);
    expect(budgetsFor({ ...machine(8, 28), softwareGpu: true }).exportWorkers).toBe(1);
  });

  it("gives a 4 GB or 4-core machine the medium budgets", () => {
    for (const device of [machine(4, 8), machine(8, 4), machine(8, 8, { bitness: 32 })]) {
      const budgets = budgetsFor(device);
      expect(budgets.tier).toBe("medium");
      expect(budgets.reasons.length).toBe(1);
      expect(budgets.decoderPool).toBeLessThan(HIGH_BUDGETS.decoderPool);
      expect(budgets.gpuMemoryMB).toBeLessThan(HIGH_BUDGETS.gpuMemoryMB);
    }
  });

  it("gives a 2 GB or 2-core machine the low budgets, and the lowest reason wins", () => {
    for (const device of [machine(2, 8), machine(8, 2), machine(0.5, 1), machine(4, 2)]) {
      const budgets = budgetsFor(device);
      expect(budgets.tier).toBe("low");
      expect(budgets.decoderPool).toBe(3);
      expect(budgets.framesInFlight).toBe(4);
      expect(budgets.gpuMemoryMB).toBe(384);
      expect(budgets.probeWorkers).toBe(1);
      expect(budgets.previewScaleStart).toBe(0.5);
      expect(budgets.hoverPreviews).toBe(false);
    }
    expect(budgetsFor(machine(4, 2)).reasons).toEqual(["4 GB of memory", "2 processor cores"]);
  });

  it("never gives fewer than two stream decoders and one for seeks", () => {
    for (const memory of [null, 0.25, 1, 2, 4, 8])
      for (const cores of [null, 1, 2, 4, 8]) {
        const budgets = budgetsFor(machine(memory, cores, { softwareGpu: true }));
        expect(budgets.decoderPool).toBeGreaterThanOrEqual(3);
        expect(budgets.framesInFlight).toBeGreaterThanOrEqual(4);
        expect(budgets.gpuMemoryMB).toBeGreaterThanOrEqual(256);
      }
  });

  it("caps a software GPU and starts its preview at half size", () => {
    const device = withGpu(machine(8, 28), {
      maxTextureSize: 8192,
      renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
    });
    expect(device.softwareGpu).toBe(true);
    const budgets = budgetsFor(device);
    expect(budgets.tier).toBe("high");
    expect(budgets.gpuMemoryMB).toBe(512);
    expect(budgets.previewScaleStart).toBe(0.5);
    expect(budgets.reasons).toEqual(["a software GPU"]);
    const real = withGpu(machine(8, 28), {
      maxTextureSize: 16384,
      renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    });
    expect(real.softwareGpu).toBe(false);
    expect(budgetsFor(real)).toMatchObject(HIGH_BUDGETS);
  });

  it("starts small on small textures and without a hardware H.264 decoder", () => {
    expect(budgetsFor(machine(8, 28, { maxTextureSize: 2048 })).previewScaleStart).toBe(0.5);
    expect(budgetsFor(machine(8, 28, { hardwareDecode: ["vp9"] })).previewScaleStart).toBe(0.5);
    expect(budgetsFor(machine(8, 28, { hardwareDecode: ["avc", "vp9"] })).previewScaleStart).toBe(
      1,
    );
  });
});

describe("isSoftwareRenderer", () => {
  it("knows the software rasterisers", () => {
    for (const name of [
      "Google SwiftShader",
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ])
      expect(isSoftwareRenderer(name)).toBe(true);
    for (const name of ["ANGLE (Intel, Intel(R) UHD Graphics 620, D3D11)", "Apple M2", "Mali-G78"])
      expect(isSoftwareRenderer(name)).toBe(false);
  });
});
