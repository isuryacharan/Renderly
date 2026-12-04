// Messages between the app and the AI worker.

import type { SpeechModel } from "./catalogue";
import type { RuntimeFiles } from "./recognise";
import type { Transcript } from "./transcript";

export type Device = "auto" | "webgpu" | "wasm";

export interface TranscribeRequest {
  file: Blob;
  stream: number;
  /** Media seconds; `to` null for the end. */
  from: number;
  to: number | null;
  language: string;
  model: SpeechModel;
  device: Device;
  runtime: RuntimeFiles;
}

export type ToWorker =
  | { type: "download"; id: number; model: SpeechModel; source: string }
  | { type: "remove"; id: number; model: string }
  | { type: "installed"; id: number; models: SpeechModel[] }
  | { type: "transcribe"; id: number; request: TranscribeRequest }
  | { type: "cancel"; id: number }
  | { type: "unload"; id: number };

export type WorkerResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: "cancelled" }
  | { ok: false; reason: "failed"; message: string };

export type FromWorker =
  | { type: "progress"; id: number; done: number; total: number; detail?: string }
  | { type: "result"; id: number; result: WorkerResult };

export type TranscribeValue = Omit<Transcript, "model">;
