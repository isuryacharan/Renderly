// A small pool of probe workers. Import hands it many files at once; each worker probes one at a
// time, so a folder of hundreds of files never opens hundreds of readers. The same workers compute
// waveform peaks, streamed back in chunks.

import type { PeaksChunk } from "./peaks";
import type { ProbeOptions, ProbeResult } from "./probe";
import type { ProbeRequest, ProbeResponse } from "./probe-worker";

export interface PeaksJob {
  /** Resolves with the file's length in peaks (0: no sound), or rejects. */
  readonly done: Promise<number>;
  cancel(): void;
}

export interface Prober {
  probe(file: Blob, options?: ProbeOptions): Promise<ProbeResult>;
  /** Computes a file's waveform peaks, handing each chunk to `onChunk` as it is ready. */
  peaks(file: Blob, onChunk: (chunk: PeaksChunk) => void, stream?: number): PeaksJob;
  close(): void;
}

export function createProber(
  workers = Math.min(4, Math.max(2, navigator.hardwareConcurrency >> 2)),
): Prober {
  const pool = Array.from(
    { length: workers },
    () =>
      new Worker(new URL("./probe-worker.ts", import.meta.url), { type: "module", name: "probe" }),
  );
  const waiting = new Map<number, (response: ProbeResponse) => void>();
  const busy = new Map<Worker, number>(pool.map((w) => [w, 0]));
  let next = 0;
  for (const worker of pool) {
    worker.addEventListener("message", (event: MessageEvent<ProbeResponse>) => {
      const response = event.data;
      if (response.kind !== "peaks-chunk") busy.set(worker, (busy.get(worker) ?? 1) - 1);
      waiting.get(response.id)?.(response);
      if (response.kind !== "peaks-chunk") waiting.delete(response.id);
    });
  }
  /** The least busy worker takes the next job. */
  const take = () => {
    const worker = pool.reduce((a, b) => ((busy.get(a) ?? 0) <= (busy.get(b) ?? 0) ? a : b));
    busy.set(worker, (busy.get(worker) ?? 0) + 1);
    return worker;
  };
  return {
    probe(file, options) {
      const id = next++;
      const worker = take();
      return new Promise((resolve) => {
        waiting.set(id, (response) => {
          if (!response.kind || response.kind === "probe") resolve(response.result);
        });
        worker.postMessage({ id, file, ...(options ? { options } : {}) } satisfies ProbeRequest);
      });
    },
    peaks(file, onChunk, stream) {
      const id = next++;
      const worker = take();
      const done = new Promise<number>((resolve, reject) => {
        waiting.set(id, (response) => {
          if (response.kind === "peaks-chunk") onChunk(response.chunk);
          else if (response.kind === "peaks-done") {
            if (response.error) reject(new Error(response.error));
            else resolve(response.length);
          }
        });
        worker.postMessage({
          id,
          kind: "peaks",
          file,
          ...(stream === undefined ? {} : { stream }),
        } satisfies ProbeRequest);
      });
      return {
        done,
        cancel: () => worker.postMessage({ id, kind: "cancel" } satisfies ProbeRequest),
      };
    },
    close() {
      for (const worker of pool) worker.terminate();
      for (const answer of waiting.values())
        answer({
          id: -1,
          result: { ok: false, reason: "unreadable", detail: "The import was closed.", head: "" },
        });
      waiting.clear();
    },
  };
}
