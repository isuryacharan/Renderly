// The person model inside the vision worker: MODNet (Apache-2.0) on onnxruntime-web (MIT). Its
// input is the upright picture at about 512 pixels on the long side, its output one alpha a pixel.

import * as ort from "onnxruntime-web/webgpu";
import type { SpeechModel } from "./catalogue";
import { installedCopy, modelFile, modelsRoot } from "./model-store";
import type { RuntimeFiles } from "./recognise";

/** The long side of the picture the model reads; both sides are multiples of 32, as it needs. */
const LONG_SIDE = 512;

/** Pictures given to the model at once. */
export const PERSON_BATCH = 4;

export function modelInputSize(width: number, height: number): { width: number; height: number } {
  const scale = LONG_SIDE / Math.max(width, height);
  const fit = (v: number) => Math.max(64, Math.round((v * scale) / 32) * 32);
  return { width: fit(width), height: fit(height) };
}

export interface PersonModel {
  device: "webgpu" | "wasm";
  /**
   * RGBA of pictures sized by `modelInputSize` to their masks, 0 to 255. Four together take little
   * more than half the time of four in turn (14 against 23 ms a picture on an RTX 5060).
   */
  run(pictures: readonly Uint8ClampedArray[], width: number, height: number): Promise<Uint8Array[]>;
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
    async run(pictures, width, height) {
      const n = width * height;
      // Always a whole batch, the rest of it empty: a picture's mask is then the same to the bit
      // whatever it was worked out with, which a batch of another size does not give.
      const count = device === "webgpu" ? PERSON_BATCH : pictures.length;
      const pixels = new Float32Array(count * 3 * n);
      pictures.forEach((rgba, p) => {
        const at = p * 3 * n;
        for (let i = 0; i < n; i++) {
          pixels[at + i] = (rgba[i * 4] as number) / 127.5 - 1;
          pixels[at + n + i] = (rgba[i * 4 + 1] as number) / 127.5 - 1;
          pixels[at + 2 * n + i] = (rgba[i * 4 + 2] as number) / 127.5 - 1;
        }
      });
      const result = await session.run({
        [input]: new ort.Tensor("float32", pixels, [count, 3, height, width]),
      });
      const tensor = result[output] as ort.Tensor;
      const alpha = (await tensor.getData()) as Float32Array;
      const masks = pictures.map((_, p) => {
        const mask = new Uint8Array(n);
        for (let i = 0; i < n; i++)
          mask[i] = Math.round(Math.min(1, Math.max(0, alpha[p * n + i] as number)) * 255);
        return mask;
      });
      tensor.dispose();
      return masks;
    },
  };
}
