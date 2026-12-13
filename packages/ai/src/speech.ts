// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Vite's ambient `?url` module type
/// <reference path="./vite-env.d.ts" />
// The app's side of on-device speech recognition: the model manager (what is downloaded, consent
// is the caller's dialog, download with progress and cancel, removal, "in use") and transcription
// jobs, both in the shared job protocol (`@renderly/core` jobs). The work runs in one AI worker,
// started on first use; the runtime inside it loads only when something is transcribed.

import type { JobProgress, JobResult, JobStart } from "@renderly/core";
import { flicksToSeconds } from "@renderly/core";
import type { AnalysisCache } from "@renderly/storage";
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {
  readTranscript,
  writeTranscript,
  type MediaFingerprint,
  type TranscriptKey,
} from "./analysis-cache";
import {
  DEFAULT_MODEL_SOURCE,
  DEFAULT_SPEECH_MODEL,
  modelHash,
  SPEECH_MODELS,
  VISION_MODELS,
  type SpeechModel,
} from "./catalogue";
import { modelMemoryMb } from "./memory";
import type { Device, FromWorker, ToWorker, TranscribeValue, WorkerResult } from "./protocol";
import type { RuntimeFiles } from "./recognise";
import type { Transcript } from "./transcript";

export type ModelState = "absent" | "downloading" | "installed";

export interface ModelInfo {
  model: SpeechModel;
  state: ModelState;
  /** Transcriptions running with it; it cannot be removed meanwhile. */
  inUse: number;
}

export interface TranscribeOptions {
  /** The media file (a File from its handle: read by byte range, never whole). */
  media: Blob;
  /** The media item's fingerprint, which keys the analysis cache. */
  fingerprint: MediaFingerprint;
  /** The audio stream; 0 by default. */
  stream?: number;
  /** Media time in flicks; the whole file when left out. */
  range?: { start: number; end: number };
  /** A Whisper language code ("en", "hi", "ar"…) or "auto". */
  language: string;
  /** A catalogue model id; the default model otherwise. */
  model?: string;
  /** The project's analysis cache (decision 0049); nothing is read or kept without one. */
  cache?: AnalysisCache;
  /** WebGPU when available ("auto"), or one of them. */
  device?: Device;
}

/** What a transcription job ends with: the transcript, and whether it came from the cache. */
export interface TranscribeResult extends Transcript {
  cached: boolean;
}

export interface SpeechServiceOptions {
  /** Base URL models are downloaded from (open question 2: hosting). */
  source?: string;
  /** For tests: models added to the catalogue. */
  extraModels?: readonly SpeechModel[];
  createWorker?: () => Worker;
  /** The worker that measures WebAssembly memory (memory-probe-worker.ts); for tests. */
  createProbeWorker?: () => Worker;
  runtime?: RuntimeFiles;
  /** Milliseconds without work after which the worker (and the model in GPU memory) is let go. */
  idleMs?: number;
}

type Pending = {
  progress?: (p: JobProgress) => void;
  resolve: (result: WorkerResult) => void;
};

export class SpeechService {
  /** Base URL models are downloaded from; the app may change it (one setting). */
  source: string;
  private readonly catalogue: SpeechModel[];
  private readonly runtime: RuntimeFiles;
  private readonly createWorker: () => Worker;
  private readonly createProbeWorker: () => Worker;
  private memory: Promise<number> | null = null;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly installed = new Set<string>();
  private readonly downloading = new Set<string>();
  private readonly using = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly ModelInfo[] = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleMs: number;

  constructor(options: SpeechServiceOptions = {}) {
    this.source = options.source ?? DEFAULT_MODEL_SOURCE;
    this.catalogue = [...SPEECH_MODELS, ...VISION_MODELS, ...(options.extraModels ?? [])];
    this.runtime = options.runtime ?? { mjs: ortMjs, wasm: ortWasm };
    this.createWorker =
      options.createWorker ??
      (() => new Worker(new URL("./ai-worker.ts", import.meta.url), { type: "module" }));
    this.createProbeWorker =
      options.createProbeWorker ??
      (() => new Worker(new URL("./memory-probe-worker.ts", import.meta.url), { type: "module" }));
    this.idleMs = options.idleMs ?? 120_000;
    this.update();
  }

  /** Every speech model and its state. The same array until something changes. */
  models(): readonly ModelInfo[] {
    return this.snapshot;
  }

  /** One model's state, of any kind (S11.1: the person model is downloaded and kept here too). */
  state(id: string): ModelState {
    return this.downloading.has(id)
      ? "downloading"
      : this.installed.has(id)
        ? "installed"
        : "absent";
  }

  model(id: string): SpeechModel | undefined {
    return this.catalogue.find((m) => m.id === id);
  }

  /**
   * How much WebAssembly memory this browser gives one memory, in MB, measured once (in a worker
   * of its own, let go at once) up to a little more than the largest model needs: a model that
   * needs more than this cannot load here (memory.ts). Infinity when the limit was reached or
   * nothing could be measured.
   */
  memoryMb(): Promise<number> {
    if (!this.memory) {
      const limitMb = Math.max(...this.catalogue.map(modelMemoryMb)) + 64;
      this.memory = new Promise<number>((resolve) => {
        let worker: Worker;
        try {
          worker = this.createProbeWorker();
        } catch {
          resolve(Infinity);
          return;
        }
        const done = (mb: number) => {
          worker.terminate();
          resolve(mb);
        };
        worker.onmessage = (event: MessageEvent<{ mb: number }>) =>
          done(event.data.mb >= limitMb - 64 ? Infinity : event.data.mb);
        worker.onerror = () => done(Infinity);
        worker.postMessage({ limitMb });
      });
    }
    return this.memory;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reads which models are downloaded (and tidies half-finished downloads away). */
  async refresh(): Promise<void> {
    const result = await this.call({ type: "installed", id: 0, models: this.catalogue });
    if (!result.ok) throw new Error(result.reason === "failed" ? result.message : "cancelled");
    this.installed.clear();
    for (const id of result.value as string[]) this.installed.add(id);
    this.update();
  }

  /**
   * Downloads a model. Call it only after the person agreed to the download (size and licence
   * shown). Cancelling removes what was written.
   */
  download(id: string): JobStart<void> {
    return (report) => {
      const model = this.model(id);
      if (!model) return failedTask(`There is no model "${id}"`);
      if (this.downloading.has(id)) return failedTask(`${model.name} is already downloading`);
      this.downloading.add(id);
      this.update();
      const { done, cancel } = this.start(
        { type: "download", id: 0, model, source: this.source },
        report,
      );
      return {
        cancel,
        done: done.then((result) => {
          this.downloading.delete(id);
          if (result.ok) this.installed.add(id);
          this.update();
          return result.ok ? { ok: true, value: undefined } : result;
        }),
      };
    };
  }

  /** Removes a downloaded model. Refused while it is downloading or in use. */
  async remove(id: string): Promise<void> {
    const model = this.model(id);
    if (!model) return;
    if ((this.using.get(id) ?? 0) > 0) throw new Error(`${model.name} is in use`);
    if (this.downloading.has(id)) throw new Error(`${model.name} is downloading`);
    await this.call({ type: "unload", id: 0 });
    const result = await this.call({ type: "remove", id: 0, model: id });
    if (!result.ok) throw new Error(result.reason === "failed" ? result.message : "cancelled");
    this.installed.delete(id);
    this.update();
  }

  /**
   * Transcribes a media file's speech. From the analysis cache when it was heard before by the
   * same model in the same language; otherwise the model runs and the result is kept when the
   * job finishes (a cancelled job keeps nothing).
   */
  transcribe(options: TranscribeOptions): JobStart<TranscribeResult> {
    return (report) => {
      const model = this.model(options.model ?? DEFAULT_SPEECH_MODEL);
      if (!model) return failedTask(`There is no model "${options.model}"`);
      let cancelled = false;
      let stop: (() => void) | null = null;
      const done = (async (): Promise<JobResult<TranscribeResult>> => {
        const hash = await modelHash(model);
        const key: TranscriptKey = {
          fingerprint: options.fingerprint,
          stream: options.stream ?? 0,
          model: { id: model.id, hash },
          language: options.language,
          range: options.range ?? null,
        };
        if (options.cache) {
          const kept = await readTranscript(options.cache, key);
          if (kept) return { ok: true, value: { ...kept, cached: true } };
        }
        if (cancelled) return { ok: false, reason: "cancelled" };
        if (!this.installed.has(model.id))
          return { ok: false, reason: "failed", message: `${model.name} is not downloaded` };
        this.using.set(model.id, (this.using.get(model.id) ?? 0) + 1);
        this.update();
        try {
          const task = this.start(
            {
              type: "transcribe",
              id: 0,
              request: {
                file: options.media,
                stream: options.stream ?? 0,
                from: options.range ? flicksToSeconds(options.range.start) : 0,
                to: options.range ? flicksToSeconds(options.range.end) : null,
                language: options.language,
                model,
                device: options.device ?? "auto",
                runtime: this.runtime,
              },
            },
            report,
          );
          stop = task.cancel;
          if (cancelled) task.cancel();
          const result = await task.done;
          if (!result.ok) return result;
          const heard = result.value as TranscribeValue;
          const transcript: Transcript = { ...heard, model: { id: model.id, hash } };
          if (options.cache && !cancelled) await writeTranscript(options.cache, key, transcript);
          if (cancelled) return { ok: false, reason: "cancelled" };
          return { ok: true, value: { ...transcript, cached: false } };
        } finally {
          this.using.set(model.id, (this.using.get(model.id) ?? 1) - 1);
          this.update();
        }
      })().catch((error: unknown): JobResult<TranscribeResult> => ({
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
      }));
      return {
        done,
        cancel: () => {
          cancelled = true;
          stop?.();
        },
      };
    };
  }

  /** Stops the worker now (tests; leaving the app). */
  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.resolve({ ok: false, reason: "cancelled" });
    this.pending.clear();
  }

  private start(
    message: ToWorker,
    report?: (p: JobProgress) => void,
  ): { done: Promise<WorkerResult>; cancel: () => void } {
    const id = this.nextId++;
    const done = new Promise<WorkerResult>((resolve) => {
      this.pending.set(id, { resolve, ...(report ? { progress: report } : {}) });
      this.ensureWorker().postMessage({ ...message, id });
    });
    return {
      done,
      cancel: () => this.worker?.postMessage({ type: "cancel", id } satisfies ToWorker),
    };
  }

  private call(message: ToWorker): Promise<WorkerResult> {
    return this.start(message).done;
  }

  private ensureWorker(): Worker {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      const message = event.data;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      if (message.type === "progress")
        pending.progress?.({
          done: message.done,
          total: message.total,
          ...(message.detail ? { detail: message.detail } : {}),
        });
      else {
        this.pending.delete(message.id);
        pending.resolve(message.result);
        this.idle();
      }
    };
    worker.onerror = (event) => {
      for (const p of this.pending.values())
        p.resolve({
          ok: false,
          reason: "failed",
          message: event.message || "The AI worker failed",
        });
      this.pending.clear();
      this.worker?.terminate();
      this.worker = null;
    };
    this.worker = worker;
    return worker;
  }

  /** With nothing pending, the worker goes after a while: the model leaves GPU memory. */
  private idle(): void {
    if (this.pending.size > 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size > 0) return;
      this.worker?.terminate();
      this.worker = null;
    }, this.idleMs);
  }

  private update(): void {
    this.snapshot = this.catalogue
      .filter((model) => !VISION_MODELS.includes(model))
      .map((model) => ({
        model,
        state: this.state(model.id),
        inUse: this.using.get(model.id) ?? 0,
      }));
    for (const listener of this.listeners) listener();
  }
}

function failedTask<R>(message: string) {
  return {
    done: Promise.resolve<JobResult<R>>({ ok: false, reason: "failed", message }),
    cancel: () => {},
  };
}
