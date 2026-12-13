// Messages between the input service and the vision worker (vision-worker.ts).

import type { SpeechModel } from "./catalogue";
import type { RuntimeFiles } from "./recognise";

export interface AnalyseRequest {
  /** Names the file between requests, so its reader and raw masks are kept. */
  media: string;
  file: Blob | { url: string };
  /** The chunk of source time (frame-inputs.ts). */
  chunk: number;
  model: SpeechModel;
  runtime: RuntimeFiles;
  /** WebGPU when there is an adapter, else WebAssembly; tests may force one. */
  device: "auto" | "webgpu" | "wasm";
}

export type ToVision = { id: number; request: AnalyseRequest };

export type FromVision =
  | {
      id: number;
      ok: true;
      packed: Uint8Array;
      /** Frames in the chunk, and how many times the model ran for it. */
      frames: number;
      runs: number;
      ms: number;
      device: "webgpu" | "wasm";
    }
  | { id: number; ok: false; message: string };
