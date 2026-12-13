// The models the app may download (spec §9.8): each one pinned to a revision, every file to its
// size and SHA-256, so a download is the exact copy reviewed here or nothing. The data lives in
// models.json, which `scripts/fetch-ai-models.mjs --pin` fills in.

import data from "../models.json";

export interface ModelFile {
  /** Path inside the model's folder, e.g. "onnx/encoder_model.onnx". */
  path: string;
  size: number;
  sha256: string;
}

/** A model of the catalogue; the pictures' models have the same form. */
export interface SpeechModel {
  id: string;
  name: string;
  /** The repository on the model source, e.g. "onnx-community/whisper-base_timestamped". */
  repo: string;
  /** The commit the files are read from: never a branch, so the bytes cannot change. */
  revision: string;
  /** SPDX licence of the weights. */
  licence: string;
  licenceUrl: string;
  /** Which weights the runtime loads, by part. */
  dtype: Record<string, string>;
  files: ModelFile[];
}

/** The default model source: Hugging Face, read at the pinned revisions only. */
export const DEFAULT_MODEL_SOURCE: string = data.source;

/**
 * Whisper's languages (the multilingual checkpoints recognise all of them), as the ISO 639-1 codes
 * (and "haw", "yue") its tokens use.
 */
export const WHISPER_LANGUAGES: readonly string[] = (
  "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur " +
  "hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si " +
  "km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha " +
  "ba jw su yue"
).split(" ");

const pinned = (m: SpeechModel) =>
  m.files.every((f) => f.size > 0 && /^[0-9a-f]{64}$/.test(f.sha256));

export const SPEECH_MODELS: readonly SpeechModel[] = (data.speech as SpeechModel[]).filter(pinned);

/**
 * Models that read pictures (S11.1, decision 0059): downloaded, checked and removed as the speech
 * models are, and run by the vision worker.
 */
export const VISION_MODELS: readonly SpeechModel[] = (data.person as SpeechModel[]).filter(pinned);

/** The model that finds people: MODNet (Apache-2.0). */
export const PERSON_MODEL = "modnet";

/**
 * The model used when the person has not chosen one: large-v3 turbo, the only size whose Hindi and
 * Arabic are usable (docs/decisions/0016-speech-recognition.md), at about 5x real time with WebGPU.
 */
export const DEFAULT_SPEECH_MODEL = "whisper-large-v3-turbo";

export function speechModel(id: string): SpeechModel | undefined {
  return [...SPEECH_MODELS, ...VISION_MODELS].find((m) => m.id === id);
}

/** Bytes a download takes. */
export function modelSize(model: Pick<SpeechModel, "files">): number {
  return model.files.reduce((sum, f) => sum + f.size, 0);
}

/**
 * A model's content hash: SHA-256 over every file's path, size and SHA-256 in path order, as
 * "sha256-<hex>". It names the copy, in the model cache and in analysis cache keys.
 */
export async function modelHash(model: Pick<SpeechModel, "files">): Promise<string> {
  const lines = [...model.files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}\n${f.size}\n${f.sha256}\n`)
    .join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines));
  return `sha256-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Where a model file is read from, given the source's base URL. */
export function fileUrl(source: string, model: SpeechModel, path: string): string {
  const base = source.endsWith("/") ? source : `${source}/`;
  return `${base}${model.repo}/resolve/${model.revision}/${path}`;
}
