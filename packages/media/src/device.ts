// The device profile (low-spec budgets, decision 0022): what this machine offers, measured once at
// start, and the budgets every part of the app scales from it. This is the one place that decides
// how many decoders the preview runs, how many frames each may hold, how much GPU memory the
// renderer accounts for, how big the caches are, how many probe workers import uses and which
// preview quality Auto starts at. Everything else reads `Budgets`; nothing else looks at
// `navigator.deviceMemory` or `hardwareConcurrency`.
//
// A machine that reports nothing (another browser) is treated as "high": the budgets that were
// measured on a good machine in M0 stay as they were. A machine that reports little gets smaller
// budgets, so it runs slower with smaller pictures instead of running out of memory.
//
// `budgetsFor` is pure (tested in device.test.ts); `measureDevice` reads the browser.

/** What the machine offers. Null: not reported or not measured. */
export interface DeviceInfo {
  /** `navigator.deviceMemory` in GB. Browsers round it and cap it at 8. */
  memoryGB: number | null;
  /** `navigator.hardwareConcurrency`: logical processors. */
  cores: number | null;
  /**
   * The browser's address width. A 32-bit browser has about 2-4 GB of address space for the
   * page and all its workers, and about 1 GB of WebAssembly memory, whatever the machine has.
   */
  bitness: 32 | 64 | null;
  /** The GPU's largest texture side (from the render worker's own context). */
  maxTextureSize: number | null;
  /** True when WebGL draws in software (SwiftShader, llvmpipe, the basic render driver). */
  softwareGpu: boolean | null;
  /** Codecs with a hardware decoder ("avc", "hevc", "vp9", "av1"), as WebCodecs answers. */
  hardwareDecode: string[] | null;
}

export type DeviceTier = "low" | "medium" | "high";

export interface Budgets {
  tier: DeviceTier;
  /** Why the tier is not "high", in words for the performance overlay; empty when it is. */
  reasons: string[];
  /** Preview decode workers: all but one stream layers, the last does keyframes and seeks. */
  decoderPool: number;
  /** Frames one decoder may have out at once (S0.2's credit). */
  framesInFlight: number;
  /** Decoded frames a clip played backwards may hold in memory, in MB (decision 0052). */
  reverseHoldMB: number;
  /** The render worker's GPU memory ceiling, in MB (accounted, S0.6). */
  gpuMemoryMB: number;
  /** Exact composites kept for scrubbing (S0.7). */
  frameCacheEntries: number;
  /** Timeline filmstrip bitmaps kept (S1.7). */
  filmstripBitmaps: number;
  /** Waveform pictures kept by the timeline (S2.4). */
  waveformEntries: number;
  /** Probe workers for import and waveform peaks (S1.6). */
  probeWorkers: number;
  /** The preview size Auto quality starts at (S2.11): 1, 1/2 or 1/4. */
  previewScaleStart: 1 | 0.5 | 0.25;
  /** Workers one export may render and encode on at once (S9.4, decision 0051); 1 is one pass. */
  exportWorkers: number;
  /** Animated previews in the effects library play on hover (else the still only). */
  hoverPreviews: boolean;
}

/** The budgets measured on the M0 machine: what a "high" device gets, unchanged since S0. */
export const HIGH_BUDGETS: Omit<Budgets, "tier" | "reasons" | "probeWorkers" | "exportWorkers"> = {
  decoderPool: 6,
  framesInFlight: 6,
  reverseHoldMB: 384,
  gpuMemoryMB: 1536,
  frameCacheEntries: 12,
  filmstripBitmaps: 600,
  waveformEntries: 400,
  previewScaleStart: 1,
  hoverPreviews: true,
};

const MEDIUM: typeof HIGH_BUDGETS = {
  decoderPool: 4,
  framesInFlight: 5,
  reverseHoldMB: 192,
  gpuMemoryMB: 768,
  frameCacheEntries: 8,
  filmstripBitmaps: 300,
  waveformEntries: 200,
  previewScaleStart: 1,
  hoverPreviews: true,
};

const LOW: typeof HIGH_BUDGETS = {
  decoderPool: 3,
  framesInFlight: 4,
  reverseHoldMB: 96,
  gpuMemoryMB: 384,
  frameCacheEntries: 4,
  filmstripBitmaps: 150,
  waveformEntries: 100,
  previewScaleStart: 0.5,
  hoverPreviews: false,
};

/** A software GPU draws in system memory with the CPU: never more than this is accounted. */
const SOFTWARE_GPU_MB = 512;

/** An unknown device: the M0 budgets. */
export const UNKNOWN_DEVICE: DeviceInfo = {
  memoryGB: null,
  cores: null,
  bitness: null,
  maxTextureSize: null,
  softwareGpu: null,
  hardwareDecode: null,
};

/** Probe workers by core count, as S1.6 chose: a quarter of the cores, 2 to 4. */
const probeWorkersFor = (cores: number | null, tier: DeviceTier) =>
  tier === "low" ? 1 : Math.min(4, Math.max(2, (cores ?? 8) >> 2));

/**
 * Export workers by logical processors (measured, decision 0051): four from twelve up, two from
 * six. One pass on smaller machines, and on a software GPU, where every worker's drawing lands on
 * the same processors.
 */
const exportWorkersFor = (device: DeviceInfo, tier: DeviceTier) =>
  tier !== "high" || device.softwareGpu ? 1 : (device.cores ?? 8) >= 12 ? 4 : 2;

/** The budgets for `device`. Pure. */
export function budgetsFor(device: DeviceInfo): Budgets {
  const reasons: string[] = [];
  const rank: DeviceTier[] = ["low", "medium", "high"];
  let level = 2;
  const lower = (to: DeviceTier, reason: string) => {
    reasons.push(reason);
    level = Math.min(level, rank.indexOf(to));
  };
  const { memoryGB, cores, bitness } = device;
  if (memoryGB !== null && memoryGB <= 2) lower("low", `${memoryGB} GB of memory`);
  else if (memoryGB !== null && memoryGB < 8) lower("medium", `${memoryGB} GB of memory`);
  if (cores !== null && cores <= 2) lower("low", `${cores} processor cores`);
  else if (cores !== null && cores < 6) lower("medium", `${cores} processor cores`);
  // A 32-bit browser: every worker shares about 2-4 GB of address space.
  if (bitness === 32) lower("medium", "a 32-bit browser");
  const tier = rank[level] as DeviceTier;
  const base = tier === "low" ? LOW : tier === "medium" ? MEDIUM : HIGH_BUDGETS;
  const budgets: Budgets = {
    ...base,
    tier,
    reasons,
    probeWorkers: probeWorkersFor(cores, tier),
    exportWorkers: exportWorkersFor(device, tier),
  };
  if (device.softwareGpu) {
    reasons.push("a software GPU");
    budgets.gpuMemoryMB = Math.min(budgets.gpuMemoryMB, SOFTWARE_GPU_MB);
    budgets.previewScaleStart = Math.min(budgets.previewScaleStart, 0.5) as 0.5 | 0.25;
    budgets.frameCacheEntries = Math.min(budgets.frameCacheEntries, 6);
  }
  if (device.maxTextureSize !== null && device.maxTextureSize < 4096) {
    reasons.push(`textures up to ${device.maxTextureSize} px`);
    budgets.previewScaleStart = Math.min(budgets.previewScaleStart, 0.5) as 0.5 | 0.25;
  }
  // No hardware decoder for H.264 (the most common source): software decoding of large footage
  // is slow, so Auto starts smaller.
  if (device.hardwareDecode !== null && !device.hardwareDecode.includes("avc")) {
    reasons.push("no hardware video decoder");
    budgets.previewScaleStart = Math.min(budgets.previewScaleStart, 0.5) as 0.5 | 0.25;
  }
  return budgets;
}

/** Whether a WebGL renderer string names a software rasteriser. */
export function isSoftwareRenderer(renderer: string): boolean {
  return /swiftshader|llvmpipe|softpipe|basic render|software|lavapipe/i.test(renderer);
}

/**
 * The browser's address width from its client hints. `bitness` is the processor's: a 32-bit
 * browser on 64-bit Windows says 64 there, and only `wow64` gives it away.
 */
export const addressWidth = (hints: { bitness?: string; wow64?: boolean }): 32 | 64 | null =>
  hints.wow64 || hints.bitness === "32" ? 32 : hints.bitness === "64" ? 64 : null;

/**
 * The browser's address width, where it says (Chromium's client hints). Probing WebAssembly
 * memory instead would reserve a gigabyte of address space at start, which a 32-bit browser
 * can least afford; speech recognition probes it in a worker of its own when it needs to.
 */
async function bitness(): Promise<32 | 64 | null> {
  const data = (
    globalThis.navigator as Navigator & {
      userAgentData?: {
        getHighEntropyValues(hints: string[]): Promise<{ bitness?: string; wow64?: boolean }>;
      };
    }
  )?.userAgentData;
  if (!data) return null;
  try {
    return addressWidth(await data.getHighEntropyValues(["bitness", "wow64"]));
  } catch {
    return null;
  }
}

/** Codecs WebCodecs may decode with hardware here (a short probe, about 1080p each). */
async function hardwareDecoders(): Promise<string[] | null> {
  if (typeof VideoDecoder === "undefined" || !VideoDecoder.isConfigSupported) return null;
  const configs: [string, string][] = [
    ["avc", "avc1.640028"],
    ["hevc", "hev1.1.6.L120.90"],
    ["vp9", "vp09.00.40.08"],
    ["av1", "av01.0.08M.08"],
  ];
  const found: string[] = [];
  await Promise.all(
    configs.map(async ([name, codec]) => {
      try {
        const result = await VideoDecoder.isConfigSupported({
          codec,
          codedWidth: 1920,
          codedHeight: 1080,
          hardwareAcceleration: "prefer-hardware",
        });
        if (result.supported) found.push(name);
      } catch {
        // not this one
      }
    }),
  );
  return found;
}

/**
 * Measures this browser (main thread or a worker). The GPU's figures come later, from the
 * render worker's own context (`withGpu`): the app makes no extra WebGL context to find them.
 */
export async function measureDevice(): Promise<DeviceInfo> {
  const nav = (globalThis as { navigator?: Navigator & { deviceMemory?: number } }).navigator;
  const memory = nav?.deviceMemory;
  const cores = nav?.hardwareConcurrency;
  return {
    memoryGB: typeof memory === "number" && memory > 0 ? memory : null,
    cores: typeof cores === "number" && cores > 0 ? cores : null,
    bitness: await bitness(),
    maxTextureSize: null,
    softwareGpu: null,
    hardwareDecode: await hardwareDecoders().catch(() => null),
  };
}

/** `device` with the GPU's figures, as a WebGL context reports them. */
export function withGpu(
  device: DeviceInfo,
  gpu: { maxTextureSize: number; renderer: string },
): DeviceInfo {
  return {
    ...device,
    maxTextureSize: gpu.maxTextureSize,
    softwareGpu: isSoftwareRenderer(gpu.renderer),
  };
}

let current: { device: DeviceInfo; budgets: Budgets } = {
  device: UNKNOWN_DEVICE,
  budgets: budgetsFor(UNKNOWN_DEVICE),
};

/** The budgets in use on this thread (the M0 ones until `setDevice`). */
export const budgets = (): Budgets => current.budgets;
/** The device measured on this thread. */
export const device = (): DeviceInfo => current.device;

/** Sets the device this thread's budgets come from (once at start; again when the GPU is known). */
export function setDevice(next: DeviceInfo): Budgets {
  current = { device: next, budgets: budgetsFor(next) };
  return current.budgets;
}
