// Whether a speech model fits in this browser's WebAssembly memory. The runtime builds each of a
// model's sessions inside WebAssembly memory, holding the weights there while it does, so a
// browser whose WebAssembly memory is small (a 32-bit build gives about 1 GB, whatever the
// machine has) cannot load the larger models: the session fails with "std::bad_alloc". This
// module tells that failure apart from others, and probes the limit up front, so the app can say
// in plain words that the model is too big for this browser and suggest a smaller one.

import type { SpeechModel } from "./catalogue";

const MB = 1024 * 1024;
/** A WebAssembly page is 64 KiB; the probe grows by 64 MB at a time. */
const PAGES_PER_STEP = 1024;
const STEP_MB = 64;

/**
 * Whether a failure message is the runtime running out of WebAssembly memory. ONNX Runtime
 * reports it as "Can't create a session ... std::bad_alloc" or "... failed to allocate a buffer of
 * size N" (or "bad_alloc" alone, from inside a run); a WebAssembly memory that cannot grow says "could not allocate memory" or "Out of memory";
 * Emscripten's abort says "OOM".
 */
export function isOutOfMemory(message: string): boolean {
  return /bad_alloc|out of memory|could not allocate memory|cannot allocate memory|Aborted\(OOM\)|\bOOM\b|Array buffer allocation failed|failed to allocate a buffer/i.test(
    message,
  );
}

/**
 * About how much WebAssembly memory a model needs, in MB: twice its weights. Both sessions are
 * made at once, and each holds its file's bytes and the tensors built from them while it is made.
 * Measured on a 32-bit Chrome (1,024 MB of WebAssembly memory at most): base (206 MB of weights)
 * loads, large-v3 turbo (759 MB) fails.
 */
export function modelMemoryMb(model: Pick<SpeechModel, "files">): number {
  const weights = model.files
    .filter((f) => f.path.endsWith(".onnx") || f.path.endsWith(".onnx_data"))
    .reduce((sum, f) => sum + f.size, 0);
  return Math.ceil((2 * weights) / MB);
}

/**
 * How much WebAssembly memory this browser lets one memory reserve, in MB, up to `limitMb`: a
 * memory is grown 64 MB at a time until it refuses or reaches the limit, then let go. A 64-bit
 * browser reaches the limit; a 32-bit one stops near 1 GB. The memory is reserved address space
 * that is never written, and is collected afterwards.
 */
export function probeWasmMemoryMb(limitMb = 2048): number {
  let reached = 0;
  try {
    const memory = new WebAssembly.Memory({
      initial: 0,
      maximum: Math.ceil((limitMb * MB) / 65536),
    });
    while (reached + STEP_MB <= limitMb) {
      memory.grow(PAGES_PER_STEP);
      reached += STEP_MB;
    }
  } catch {
    // as far as it went
  }
  return reached;
}

/** Whether a model fits in `availableMb` of WebAssembly memory. */
export function modelFits(model: Pick<SpeechModel, "files">, availableMb: number): boolean {
  return modelMemoryMb(model) <= availableMb;
}
