// A short-lived worker that measures how much WebAssembly memory one memory may reserve. It runs
// apart from the page and from the AI worker, and is terminated as soon as it answers, so the
// address space the probe took is given back at once rather than whenever the page's garbage
// collector runs (in a 32-bit browser that space is what the model needs next).

import { probeWasmMemoryMb } from "./memory";

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<{ limitMb: number }>) => {
  scope.postMessage({ mb: probeWasmMemoryMb(event.data.limitMb) });
};
