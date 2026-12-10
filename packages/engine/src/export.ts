// Main-thread side of export: an export worker with its own pool of decode workers, so an export
// never competes with the preview's decoders.

import type { MixPlan } from "@renderly/audio";
import { startDecodeWorker, superviseWorker, type MediaInput } from "@renderly/media";
import type { LoudnessResult } from "@renderly/audio";
import type { ExportResult, ExportSettings, FromExporter, ToExporter } from "./exporter";
import type { Cut } from "./timeline";

/** Decoders for export: up to three layers' current runs plus one run ahead. */
const EXPORT_DECODERS = 4;

export interface ExportProgress {
  frames: number;
  total: number;
  /** The export worker's JS heap, where the browser reports it. */
  heapMB: number | null;
  /** GPU memory the export accounts for. */
  gpuMB: number;
  /** The export is paused and holding at `frames`. */
  held?: boolean;
}

export interface ExportJob {
  readonly done: Promise<ExportResult>;
  /** Stops the export and removes the partial file. `done` resolves with "cancelled". */
  cancel(): void;
  /** Holds the export after the frame it is on; `resume` lets it go on. */
  pause(): void;
  resume(): void;
  /** Test hook: loses this export's GPU context, now or just before frame `atFrame`. */
  loseContext(atFrame?: number): void;
}

export interface Exporter {
  start(options: {
    file: FileSystemFileHandle;
    sources: MediaInput[];
    cuts: Cut[];
    settings: ExportSettings;
    /** The sound; left out, layer 0's unmuted cuts at full volume. */
    mix?: MixPlan;
    onProgress?: (progress: ExportProgress) => void;
  }): ExportJob;
  /** Null test: `frames` samples mixed by the export path from timeline time `from`. */
  renderAudio(
    sources: MediaInput[],
    mix: MixPlan,
    from: number,
    frames: number,
  ): Promise<{ left: Float32Array; right: Float32Array }>;
  /**
   * Loudness (S8.1): measures the mix of timeline [from, to) as export mixes it. `done` resolves
   * with null when cancelled and rejects when the sound cannot be read.
   */
  measureLoudness(options: {
    sources: MediaInput[];
    mix: MixPlan;
    from: number;
    to: number;
    onProgress?: (seconds: number, total: number) => void;
  }): { done: Promise<LoudnessResult | null>; cancel(): void };
  /** Parity test: one frame composited by the export path, as 8-bit RGBA (rows bottom first). */
  renderFrame(
    sources: MediaInput[],
    cuts: Cut[],
    settings: ExportSettings,
    time: number,
  ): Promise<Uint8Array>;
  /** Tests only: ends the export worker (or one of its decoders) the way a crash does. */
  testKill(which: "export" | "decode"): void;
  dispose(): void;
}

export function createExporter(): Exporter {
  const decoders = Array.from({ length: EXPORT_DECODERS }, () => startDecodeWorker());
  const worker = new Worker(new URL("./export-worker.ts", import.meta.url), {
    type: "module",
    name: "export",
  });
  const send = (message: ToExporter, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);
  send(
    { type: "init", decoders: decoders.map((d) => d.port) },
    decoders.map((d) => d.port),
  );

  let nextId = 1;
  const handlers = new Map<number, (message: FromExporter) => void>();
  worker.onmessage = (event: MessageEvent<FromExporter>) => {
    handlers.get(event.data.id)?.(event.data);
  };
  // A worker that dies (decision 0022) ends every export it was running as failed, with the
  // reason, instead of leaving it waiting: the file is left unwritten (the browser drops a write
  // that was never closed) and the person can try again. An export can hold a software GPU for a
  // while between frames, so the heartbeat allows 60 s.
  let failure: string | null = null;
  const fail = (reason: string) => {
    if (failure !== null) return;
    failure = reason;
    for (const [id, handler] of [...handlers]) {
      handler({ type: "error", id, message: reason });
      handler({
        type: "done",
        id,
        result: { ok: false, reason: "failed", message: reason, crashed: true },
      });
    }
    handlers.clear();
    worker.terminate();
    for (const decoder of decoders) decoder.terminate();
  };
  const watches = [
    superviseWorker(worker, { name: "export", onFailure: fail, timeoutMs: 60_000 }),
    ...decoders.map((decoder) =>
      superviseWorker(decoder.worker, { name: "export decode", onFailure: fail }),
    ),
  ];

  return {
    start({ file, sources, cuts, settings, mix, onProgress }) {
      const id = nextId++;
      const done = new Promise<ExportResult>((resolve) => {
        handlers.set(id, (message) => {
          if (message.type === "progress") {
            onProgress?.({
              frames: message.frames,
              total: message.total,
              heapMB: message.heapMB,
              gpuMB: message.gpuMB,
              ...(message.held ? { held: true } : {}),
            });
          } else if (message.type === "done") {
            handlers.delete(id);
            resolve(message.result);
          }
        });
        if (failure !== null)
          resolve({ ok: false, reason: "failed", message: failure, crashed: true });
      });
      send({ type: "start", id, file, sources, cuts, settings, ...(mix ? { mix } : {}) });
      return {
        done,
        cancel: () => send({ type: "cancel", id }),
        pause: () => send({ type: "pause", id, paused: true }),
        resume: () => send({ type: "pause", id, paused: false }),
        loseContext: (atFrame) =>
          send({ type: "lose-context", id, ...(atFrame === undefined ? {} : { atFrame }) }),
      };
    },
    renderFrame(sources, cuts, settings, time) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        handlers.set(id, (message) => {
          handlers.delete(id);
          if (message.type === "frame") resolve(message.pixels);
          else if (message.type === "error") reject(new Error(message.message));
        });
        send({ type: "render-frame", id, sources, cuts, settings, time });
      });
    },
    measureLoudness({ sources, mix, from, to, onProgress }) {
      const id = nextId++;
      const done = new Promise<LoudnessResult | null>((resolve, reject) => {
        handlers.set(id, (message) => {
          if (message.type === "progress") onProgress?.(message.frames, message.total);
          else if (message.type === "loudness") {
            handlers.delete(id);
            resolve(message.result);
          } else if (message.type === "error") {
            handlers.delete(id);
            reject(new Error(message.message));
          }
        });
        if (failure !== null) reject(new Error(failure));
      });
      send({ type: "measure-loudness", id, sources, mix, from, to });
      return { done, cancel: () => send({ type: "cancel", id }) };
    },
    renderAudio(sources, mix, from, frames) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        handlers.set(id, (message) => {
          handlers.delete(id);
          if (message.type === "audio") resolve({ left: message.left, right: message.right });
          else if (message.type === "error") reject(new Error(message.message));
        });
        send({ type: "render-audio", id, sources, mix, from, frames });
      });
    },
    testKill(which) {
      (which === "export" ? watches[0] : watches[1])?.kill();
    },
    dispose() {
      for (const watch of watches) watch.dispose();
      worker.terminate();
      for (const decoder of decoders) decoder.terminate();
    },
  };
}
