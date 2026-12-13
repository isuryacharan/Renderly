// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Vite's ambient `?url` module type
/// <reference path="./vite-env.d.ts" />
// The input service (S11.2, decision 0059): one per open project, on the main thread. The
// renderer, every exporter and the prepare job ask it for chunks of AI inputs by media item and
// source time (frame-inputs.ts). It answers from memory, then from the project's analysis cache,
// and only then runs a model, one chunk at a time; a chunk several consumers want, or several
// effects of one, is worked out once.

import type { JobResult, JobStart } from "@renderly/core";
import {
  chunkKey,
  chunkOf,
  INPUT_CHUNK,
  type Flicks,
  type FrameInput,
  type FromInputHost,
  type InputChunkId,
  type ToInputHost,
} from "@renderly/media";
import type { AnalysisCache, AnalysisKey } from "@renderly/storage";
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import type { MediaFingerprint } from "./analysis-cache";
import { modelHash, PERSON_MODEL, speechModel, type SpeechModel } from "./catalogue";
import type { RuntimeFiles } from "./recognise";
import type { AnalyseRequest, FromVision, ToVision } from "./vision-protocol";

/** What can be worked out here, and why the rest cannot (shown to the person as it is). */
export const INPUT_SUPPORT: Record<
  FrameInput,
  { available: true; model: string } | { available: false; reason: string }
> = {
  personMask: { available: true, model: PERSON_MODEL },
  depth: { available: false, reason: "This version of Renderly has no depth model yet." },
  face: { available: false, reason: "This version of Renderly has no face model yet." },
  pose: { available: false, reason: "This version of Renderly has no pose model yet." },
};

/** Raised when the masks worked out from the same file and model change. */
const PERSON_VERSION = 1;

export interface InputMedia {
  file: Blob | { url: string };
  fingerprint: MediaFingerprint;
}

export interface InputStats {
  /** Chunks worked out, their frames, and how many times the model ran for them. */
  chunks: number;
  frames: number;
  runs: number;
  /** Chunks answered without a model. */
  fromCache: number;
  fromMemory: number;
  /** Time spent on the chunks worked out: frames a second is `frames / (ms / 1000)`. */
  ms: number;
  device: "webgpu" | "wasm" | null;
}

/** "ready", "absent" (the model is not downloaded), or why not. */
export type InputAvailability = "ready" | "absent" | { reason: string };

export interface InputServiceOptions {
  /** The file behind a media item; null when it is offline. */
  media(id: string): InputMedia | null | Promise<InputMedia | null>;
  cache(): AnalysisCache | null;
  /** Whether a model is downloaded. */
  installed(model: string): boolean;
  createWorker?: () => Worker;
  runtime?: RuntimeFiles;
  /** Tests may force one. */
  device?: AnalyseRequest["device"];
  /** Milliseconds without work after which the worker (and the model) is let go. */
  idleMs?: number;
}

/** Packed chunks kept in memory, for a tab without a cache to write to. */
const KEPT = 120;

interface Client {
  send(message: FromInputHost, transfer?: Transferable[]): void;
  wants: InputChunkId[];
}

type Analysed = FromVision & { ok: true };

export class InputService {
  readonly stats: InputStats = {
    chunks: 0,
    frames: 0,
    runs: 0,
    fromCache: 0,
    fromMemory: 0,
    ms: 0,
    device: null,
  };
  private readonly clients: Client[] = [];
  private readonly kept = new Map<string, Uint8Array>();
  /** Chunks being answered now. */
  private readonly busy = new Set<string>();
  private worker: Worker | null = null;
  private waiting: ((answer: FromVision) => void) | null = null;
  private nextId = 1;
  private running = false;
  private turn = 0;
  private hash: Promise<string> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private readonly options: InputServiceOptions) {}

  availability(input: FrameInput): InputAvailability {
    const support = INPUT_SUPPORT[input];
    if (!support.available) return { reason: support.reason };
    return this.options.installed(support.model) ? "ready" : "absent";
  }

  /** Serves a render or export worker over `port`; returns what ends it. */
  connect(port: MessagePort): () => void {
    const client = this.add((message, transfer = []) => port.postMessage(message, transfer));
    port.onmessage = (event: MessageEvent<ToInputHost>) => {
      client.wants = event.data.chunks;
      this.pump();
    };
    return () => {
      this.remove(client);
      port.close();
    };
  }

  /** A model was downloaded or removed, or a file came back: what could not be had is asked again. */
  changed(): void {
    for (const client of this.clients) client.send({ type: "changed" });
  }

  /**
   * Works out (or finds) an input for a stretch of a media item ahead of time, as a job. Its
   * chunks give way to what the preview and exports ask for.
   */
  prepare(input: FrameInput, media: string, from: Flicks, to: Flicks): JobStart<void> {
    return (report) => {
      const first = chunkOf(from);
      const total = Math.max(1, Math.ceil(to / INPUT_CHUNK) - first);
      let done = 0;
      let end: (result: JobResult<void>) => void = () => {};
      const ended = new Promise<JobResult<void>>((resolve) => (end = resolve));
      const client = this.add((message) => {
        if (message.type === "unavailable")
          stop({ ok: false, reason: "failed", message: message.reason });
        if (message.type !== "chunk") return;
        done++;
        report({ done, total });
        if (done >= total) stop({ ok: true, value: undefined });
      });
      const stop = (result: JobResult<void>) => {
        this.remove(client);
        end(result);
      };
      client.wants = Array.from({ length: total }, (_, i) => ({
        input,
        media,
        chunk: first + i,
      }));
      report({ done: 0, total });
      this.pump();
      return { done: ended, cancel: () => stop({ ok: false, reason: "cancelled" }) };
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clients.length = 0;
    this.stopWorker("The project was closed");
  }

  // --- scheduling ---

  private add(send: Client["send"]): Client {
    const client: Client = { send, wants: [] };
    this.clients.push(client);
    return client;
  }

  private remove(client: Client): void {
    const i = this.clients.indexOf(client);
    if (i >= 0) this.clients.splice(i, 1);
  }

  /**
   * Answers what is known, and starts the next unknown chunk when nothing runs: the consumers
   * take turns, each with its first want, a prepare job (asked for last) included.
   */
  private pump(): void {
    if (this.disposed) return;
    for (const client of [...this.clients])
      for (const id of [...client.wants]) {
        const packed = this.kept.get(chunkKey(id));
        const state = this.availability(id.input);
        if (packed) {
          this.stats.fromMemory++;
          this.answer(id, packed);
        } else if (typeof state === "object") this.refuse(id, state.reason);
      }
    if (this.running) return;
    const n = this.clients.length;
    for (let i = 0; i < n; i++) {
      const client = this.clients[(this.turn + i) % n] as Client;
      const id = client.wants.find((want) => !this.busy.has(chunkKey(want)));
      if (!id) continue;
      this.turn = (this.turn + i + 1) % n;
      this.running = true;
      const key = chunkKey(id);
      this.busy.add(key);
      void this.find(id)
        .catch((error: unknown) =>
          this.refuse(id, error instanceof Error ? error.message : String(error)),
        )
        .finally(() => {
          this.busy.delete(key);
          this.running = false;
          this.pump();
        });
      return;
    }
    this.idle();
  }

  private async find(id: InputChunkId): Promise<void> {
    const support = INPUT_SUPPORT[id.input];
    const model = support.available ? speechModel(support.model) : undefined;
    if (!support.available || !model) throw new Error("No model for this input");
    const media = await this.options.media(id.media);
    if (!media) throw new Error("The file is offline");
    const key = await this.cacheKey(model, media, id);
    const cache = this.options.cache();
    const found = await cache?.getBytes(key);
    if (found) {
      this.stats.fromCache++;
      this.keep(id, found);
      return this.answer(id, found);
    }
    if (!this.options.installed(model.id)) throw new Error(`${model.name} is not downloaded`);
    const result = await this.analyse({
      media: id.media,
      file: media.file,
      chunk: id.chunk,
      model,
      runtime: this.options.runtime ?? { mjs: ortMjs, wasm: ortWasm },
      device: this.options.device ?? "auto",
    });
    const { stats } = this;
    stats.chunks++;
    stats.frames += result.frames;
    stats.runs += result.runs;
    stats.ms += result.ms;
    stats.device = result.device;
    this.keep(id, result.packed);
    this.answer(id, result.packed);
    // Kept after it is answered: a slow disk does not hold the picture up.
    void cache?.putBytes(key, result.packed).catch(() => false);
  }

  private async cacheKey(
    model: SpeechModel,
    media: InputMedia,
    id: InputChunkId,
  ): Promise<AnalysisKey> {
    const start = id.chunk * INPUT_CHUNK;
    return {
      media: { fingerprint: media.fingerprint },
      kind: "person-mask",
      model: { id: model.id, revision: await (this.hash ??= modelHash(model)) },
      params: { version: PERSON_VERSION },
      at: { start, end: start + INPUT_CHUNK },
    };
  }

  private keep(id: InputChunkId, packed: Uint8Array): void {
    this.kept.set(chunkKey(id), packed);
    if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value as string);
  }

  private answer(id: InputChunkId, packed: Uint8Array): void {
    this.deliver(id, (client) => {
      const copy = packed.slice();
      client.send({ type: "chunk", id, packed: copy }, [copy.buffer]);
    });
  }

  private refuse(id: InputChunkId, reason: string): void {
    this.deliver(id, (client) => client.send({ type: "unavailable", id, reason }));
  }

  /** To every consumer that wants `id`, which no longer does. */
  private deliver(id: InputChunkId, send: (client: Client) => void): void {
    const key = chunkKey(id);
    for (const client of [...this.clients]) {
      const left = client.wants.filter((want) => chunkKey(want) !== key);
      if (left.length === client.wants.length) continue;
      client.wants = left;
      send(client);
    }
  }

  // --- the worker ---

  private analyse(request: AnalyseRequest): Promise<Analysed> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = (this.worker ??= this.start());
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting = (answer) => {
        this.waiting = null;
        if (answer.ok) resolve(answer);
        else reject(new Error(answer.message));
      };
      worker.postMessage({ id, request } satisfies ToVision);
    });
  }

  private start(): Worker {
    const worker = this.options.createWorker
      ? this.options.createWorker()
      : new Worker(new URL("./vision-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<FromVision>) => this.waiting?.(event.data);
    worker.onerror = (event) => this.stopWorker(event.message || "The AI worker failed");
    return worker;
  }

  private stopWorker(message: string): void {
    this.worker?.terminate();
    this.worker = null;
    this.waiting?.({ id: 0, ok: false, message });
  }

  private idle(): void {
    if (!this.worker || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.running) this.stopWorker("idle");
    }, this.options.idleMs ?? 120_000);
  }
}
