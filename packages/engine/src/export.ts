// Main-thread side of export: an export worker with its own pool of decode workers, so an export
// never competes with the preview's decoders. An export that several workers finish sooner gets helpers
// (S9.4, decision 0051): more export workers, each with its own decoders, that render and encode
// chunks for the first one. They start with the export and end with it; one that cannot start or
// dies is done without.

import { connectInputs } from "./input-client";
import { cutEnd, type MixPlan } from "@renderly/audio";
import {
  budgets,
  FLICKS_PER_SECOND,
  startDecodeWorker,
  superviseWorker,
  type MediaInput,
} from "@renderly/media";
import { canEncodeVideo } from "mediabunny";
import type { LoudnessResult } from "@renderly/audio";
import type { ExportResult, ExportSettings, FromExporter, ToExporter } from "./exporter";
import { BASE_DECODERS, exportDecoders, exportWorkers } from "./export-plan";
import type { CacheEncoding } from "./prerender";
import { toTimeline, type Cut } from "./timeline";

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

/** A timeline open for prerendering. */
export interface Prerender {
  /**
   * Draws `frames` frames from timeline time `from` into `file`: the file's bytes, or null when it
   * was closed meanwhile. Rejects when it cannot be done. One at a time.
   */
  range(options: {
    from: number;
    frames: number;
    file: FileSystemFileHandle;
    onFrame?: (done: number) => void;
  }): Promise<number | null>;
  /** Holds the range being drawn where it is, or lets it go on. */
  hold(held: boolean): void;
  close(): void;
}

export interface Exporter {
  start(options: {
    file: FileSystemFileHandle;
    sources: MediaInput[];
    cuts: Cut[];
    settings: ExportSettings;
    /** The sound; left out, layer 0's unmuted cuts at full volume. */
    mix?: MixPlan;
    /** Tests and benchmarks: this many workers (1 is a single pass) instead of the app's choice. */
    workers?: number;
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
  /**
   * Prerendering (S9.3, decision 0055): a timeline whose ranges are drawn one by one as an export
   * draws them, each into a file of its own.
   */
  prerender(options: {
    sources: MediaInput[];
    cuts: Cut[];
    settings: ExportSettings;
    encoding: CacheEncoding;
  }): Prerender;
  /**
   * Noise reduction (S8.3): what the steady noise of the mix of timeline [from, to) is like, as the
   * profile the node stores. `done` resolves with "cancelled", or null when there was too little
   * sound to tell.
   */
  measureNoise(options: {
    sources: MediaInput[];
    mix: MixPlan;
    from: number;
    to: number;
    onProgress?: (seconds: number, total: number) => void;
  }): { done: Promise<number[] | null | "cancelled">; cancel(): void };
  /** Parity test: one frame composited by the export path, as 8-bit RGBA (rows bottom first). */
  renderFrame(
    sources: MediaInput[],
    cuts: Cut[],
    settings: ExportSettings,
    time: number,
  ): Promise<Uint8Array>;
  /** Tests only: ends the export worker, one of its decoders or a helper the way a crash does. */
  testKill(which: "export" | "decode" | "helper"): void;
  dispose(): void;
}

/** An export worker with its decoders, watched; told once when any of them dies. */
function startExportWorker(name: string, onFailure: (reason: string) => void) {
  const decoders: ReturnType<typeof startDecodeWorker>[] = [];
  const worker = new Worker(new URL("./export-worker.ts", import.meta.url), {
    type: "module",
    name,
  });
  let ended = false;
  const inputLink = connectInputs();
  if (inputLink)
    worker.postMessage({ type: "inputs", port: inputLink.port } satisfies ToExporter, [
      inputLink.port,
    ]);
  const end = () => {
    ended = true;
    for (const watch of watches) watch.dispose();
    worker.terminate();
    inputLink?.end();
    for (const decoder of decoders) decoder.terminate();
  };
  // An export can hold a software GPU for a while between frames, so the heartbeat allows 60 s.
  const watches = [superviseWorker(worker, { name, onFailure, timeoutMs: 60_000 })];
  /** Gives the worker decoders until it has `count`; with fewer its layers take turns on them. */
  const decodeWith = (count: number) => {
    const ports: MessagePort[] = [];
    while (!ended && decoders.length < count) {
      const decoder = startDecodeWorker();
      decoders.push(decoder);
      watches.push(superviseWorker(decoder.worker, { name: `${name} decode`, onFailure }));
      ports.push(decoder.port);
    }
    if (ports.length > 0)
      worker.postMessage({ type: "init", decoders: ports } satisfies ToExporter, ports);
  };
  decodeWith(BASE_DECODERS);
  return { worker, watches, decodeWith, end };
}

/**
 * Decoders for each of `workers` workers of this export: enough for the layers it shows at once,
 * up to twice what the preview may have on this machine (decision 0022), shared between them.
 */
function decodersFor(cuts: Cut[], settings: ExportSettings, workers: number): number {
  const { runs, duration } = toTimeline(cuts);
  const { from, to } = settings.range ?? { from: 0, to: duration };
  const most = Math.floor((2 * budgets().decoderPool) / workers);
  return exportDecoders(runs, from, to, most);
}

/** How many workers this export is worth on this machine (export-plan.ts); 1 is a single pass. */
async function workersFor(cuts: Cut[], mix: MixPlan | undefined, settings: ExportSettings) {
  const container = settings.container ?? "mp4";
  if (settings.audioOnly || container === "wav" || container === "ogg" || container === "gif")
    return 1;
  const budget = budgets().exportWorkers;
  if (budget < 2) return 1;
  const [num, den] = settings.frameRate ?? [settings.fps, 1];
  const timeline = toTimeline(cuts);
  const ends = [
    settings.duration ?? 0,
    timeline.duration,
    ...(mix?.lanes.flat() ?? []).map(cutEnd),
  ];
  const full = ends.reduce((a, b) => Math.max(a, b), 0);
  const from = settings.range?.from ?? 0;
  const to = Math.min(full, settings.range?.to ?? full);
  const moving = timeline.texts
    .flatMap(({ runs }) => runs)
    .filter(({ text }) => text?.animation || text?.caption || text?.keys)
    .reduce((sum, run) => sum + Math.max(0, Math.min(to, run.end) - Math.max(from, run.start)), 0);
  const codec = settings.videoCodec ?? "avc";
  const hardware = await canEncodeVideo(codec, {
    width: settings.width,
    height: settings.height,
    hardwareAcceleration: "prefer-hardware",
  }).catch(() => true);
  return exportWorkers({
    budget,
    slowEncoder: codec !== "avc" && !hardware,
    frames: Math.ceil(((to - from) / FLICKS_PER_SECOND) * (num / den)),
    movingTexts: to > from ? moving / (to - from) : 0,
    reversed: cuts.some((cut) => cut.reverse !== undefined),
  });
}

export function createExporter(): Exporter {
  const main = startExportWorker("export", (reason) => fail(reason));
  const { worker } = main;
  const send = (message: ToExporter, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);

  let nextId = 1;
  const handlers = new Map<number, (message: FromExporter) => void>();
  worker.onmessage = (event: MessageEvent<FromExporter>) => {
    handlers.get(event.data.id)?.(event.data);
  };
  // A worker that dies (decision 0022) ends every export it was running as failed, with the
  // reason, instead of leaving it waiting: the file is left unwritten (the browser drops a write
  // that was never closed) and the person can try again.
  let failure: string | null = null;
  let disposed = false;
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
    main.end();
    for (const helper of [...helpers]) helper.end();
  };

  /** Helpers of every running export. */
  const helpers = new Set<ReturnType<typeof startExportWorker>>();
  /** Helpers a test has ended that the heartbeat has not missed yet. */
  const killed = new WeakSet<object>();
  /** Starts up to `count` helpers for export `id`; fewer when the browser refuses some. */
  const startHelpers = (id: number, count: number, decoders: number) => {
    const ports: MessagePort[] = [];
    const mine: ReturnType<typeof startExportWorker>[] = [];
    for (let i = 0; i < count && count > 1; i++) {
      try {
        const index = i;
        const helper = startExportWorker("export helper", (reason) => {
          helper.end();
          helpers.delete(helper);
          send({ type: "helper-lost", id, helper: index, reason });
        });
        helper.decodeWith(decoders);
        const channel = new MessageChannel();
        helper.worker.postMessage({ type: "help", port: channel.port1 } satisfies ToExporter, [
          channel.port1,
        ]);
        mine.push(helper);
        helpers.add(helper);
        ports.push(channel.port2);
      } catch {
        break;
      }
    }
    const end = () => {
      for (const helper of mine) {
        helper.end();
        helpers.delete(helper);
      }
    };
    if (ports.length > 1) return { ports, end };
    end();
    return { ports: [], end: () => {} };
  };

  return {
    start({ file, sources, cuts, settings, mix, workers, onProgress }) {
      const id = nextId++;
      let endHelpers = () => {};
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
            endHelpers();
            resolve(message.result);
          }
        });
        if (failure !== null)
          resolve({ ok: false, reason: "failed", message: failure, crashed: true });
      });
      const started = (
        workers === undefined ? workersFor(cuts, mix, settings) : Promise.resolve(workers)
      ).then((count) => {
        if (failure !== null || disposed) return;
        const { ports, end } = startHelpers(id, count, decodersFor(cuts, settings, count));
        endHelpers = end;
        if (ports.length === 0) main.decodeWith(decodersFor(cuts, settings, 1));
        send(
          {
            type: "start",
            id,
            file,
            sources,
            cuts,
            settings,
            ...(mix ? { mix } : {}),
            ...(ports.length > 0 ? { helpers: ports } : {}),
          },
          ports,
        );
      });
      // After "start", whenever that goes out.
      const later = (message: ToExporter) => void started.then(() => send(message));
      return {
        done,
        cancel: () => later({ type: "cancel", id }),
        pause: () => later({ type: "pause", id, paused: true }),
        resume: () => later({ type: "pause", id, paused: false }),
        loseContext: (atFrame) =>
          later({ type: "lose-context", id, ...(atFrame === undefined ? {} : { atFrame }) }),
      };
    },
    prerender({ sources, cuts, settings, encoding }) {
      const id = nextId++;
      main.decodeWith(decodersFor(cuts, settings, 1));
      send({ type: "prerender-open", id, sources, cuts, settings, encoding });
      return {
        range: ({ from, frames, file, onFrame }) =>
          new Promise((resolve, reject) => {
            if (failure !== null) return reject(new Error(failure));
            handlers.set(id, (message) => {
              if (message.type === "progress") onFrame?.(message.frames);
              else if (message.type === "prerendered") {
                handlers.delete(id);
                if (message.error) reject(new Error(message.error));
                else resolve(message.error === null ? null : message.bytes);
              } else if (message.type === "error") {
                handlers.delete(id);
                reject(new Error(message.message));
              }
            });
            send({ type: "prerender-range", id, from, frames, file });
          }),
        hold: (held) => send({ type: "pause", id, paused: held }),
        close: () => send({ type: "prerender-close", id }),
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
    measureNoise({ sources, mix, from, to, onProgress }) {
      const id = nextId++;
      const done = new Promise<number[] | null | "cancelled">((resolve, reject) => {
        handlers.set(id, (message) => {
          if (message.type === "progress") onProgress?.(message.frames, message.total);
          else if (message.type === "noise") {
            handlers.delete(id);
            resolve(message.cancelled ? "cancelled" : message.profile);
          } else if (message.type === "error") {
            handlers.delete(id);
            reject(new Error(message.message));
          }
        });
        if (failure !== null) reject(new Error(failure));
      });
      send({ type: "measure-noise", id, sources, mix, from, to });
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
      if (which === "helper") {
        const helper = [...helpers].find((h) => !killed.has(h));
        if (helper) killed.add(helper);
        helper?.watches[0]?.kill();
      } else main.watches[which === "export" ? 0 : 1]?.kill();
    },
    dispose() {
      disposed = true;
      main.end();
      for (const helper of helpers) helper.end();
      helpers.clear();
    },
  };
}
