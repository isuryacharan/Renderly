// The person model inside the vision worker: MODNet (Apache-2.0) on onnxruntime-web (MIT). Its
// input is the upright picture at about 512 pixels on the long side, its output one alpha a pixel.

import * as ort from "onnxruntime-web/webgpu";
import type { SpeechModel } from "./catalogue";
import { installedCopy, modelFile, modelsRoot } from "./model-store";
import type { RuntimeFiles } from "./recognise";

/** The long side of the picture the model reads; both sides are multiples of 32, as it needs. */
const LONG_SIDE = 512;

export function modelInputSize(width: number, height: number): { width: number; height: number } {
  const scale = LONG_SIDE / Math.max(width, height);
  const fit = (v: number) => Math.max(64, Math.round((v * scale) / 32) * 32);
  return { width: fit(width), height: fit(height) };
}

export interface PersonModel {
  device: "webgpu" | "wasm";
  /** RGBA of a picture sized by `modelInputSize` to its mask, 0 to 255. */
  run(rgba: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array>;
}

async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try {
    return !!gpu && (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

/**
 * NCHW is not a preference: in its default layout this runtime's WebGPU provider computes this
 * network wrongly (mean error 0.32 of a 0-1 alpha against WebAssembly; 8e-8 with NCHW). The
 * browser check compares the two providers, so a runtime update cannot bring it back unseen.
 */
const PROVIDERS = {
  webgpu: [{ name: "webgpu", preferredLayout: "NCHW" }],
  wasm: ["wasm"],
} as const;

export async function loadPersonModel(
  model: SpeechModel,
  files: RuntimeFiles,
  wanted: "auto" | "webgpu" | "wasm",
): Promise<PersonModel> {
  const copy = await installedCopy(await modelsRoot(), model);
  if (!copy) throw new Error(`${model.name} is not downloaded`);
  const bytes = await (await modelFile(copy, "onnx/model.onnx")).arrayBuffer();
  ort.env.wasm.wasmPaths = { mjs: files.mjs, wasm: files.wasm };
  ort.env.logLevel = "error";
  const make = (device: "webgpu" | "wasm") =>
    ort.InferenceSession.create(bytes, {
      executionProviders: [...PROVIDERS[device]] as ort.InferenceSession.ExecutionProviderConfig[],
    });
  let device = wanted === "auto" ? ((await hasWebGpu()) ? "webgpu" : "wasm") : wanted;
  let session: ort.InferenceSession;
  try {
    session = await make(device);
  } catch (error) {
    if (wanted !== "auto" || device === "wasm") throw error;
    device = "wasm";
    session = await make(device);
  }
  const [input] = session.inputNames as [string];
  const [output] = session.outputNames as [string];
  return {
    device,
    async run(rgba, width, height) {
      const n = width * height;
      const pixels = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        pixels[i] = (rgba[i * 4] as number) / 127.5 - 1;
        pixels[n + i] = (rgba[i * 4 + 1] as number) / 127.5 - 1;
        pixels[2 * n + i] = (rgba[i * 4 + 2] as number) / 127.5 - 1;
      }
      const result = await session.run({
        [input]: new ort.Tensor("float32", pixels, [1, 3, height, width]),
      });
      const tensor = result[output] as ort.Tensor;
      const alpha = (await tensor.getData()) as Float32Array;
      const mask = new Uint8Array(n);
      for (let i = 0; i < n; i++)
        mask[i] = Math.round(Math.min(1, Math.max(0, alpha[i] as number)) * 255);
      tensor.dispose();
      return mask;
    },
  };
}
