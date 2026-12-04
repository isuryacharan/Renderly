// Speech recognition inside the AI worker: Whisper through transformers.js (Apache-2.0) on
// onnxruntime-web (MIT), on WebGPU when the browser has it, else WebAssembly on the CPU.
//
// The runtime is imported only here, and this file only by the worker when it first transcribes,
// so neither reaches the app's main bundle. It never touches the network: model files are served
// from the downloaded copy in OPFS through `env.fetch`, and the runtime's WebAssembly comes from
// the app's own assets.
//
// The audio is read window by window (speech-audio.ts) and stitched word by word (stitch.ts).
// Word times come from the model's cross-attention, aligned by dynamic time warping (the
// "_timestamped" exports carry the alignment heads); confidence is the geometric mean of the
// probabilities of a word's tokens, read from the logits of each decoding step.

import type * as Transformers from "@huggingface/transformers";
import { secondsToFlicks } from "@renderly/core";
import type { SpeechModel } from "./catalogue";
import { modelFile } from "./model-store";
import { SPEECH_RATE, type SpeechSource } from "./speech-audio";
import { collapseRepeats, endsInLoop } from "./repetition";
import { settleWindow, WINDOW_SECONDS, type TimedWord } from "./stitch";
import type { TranscriptWord } from "./transcript";

type T = typeof Transformers;

/** Where the runtime's own files are (the app's assets). */
export interface RuntimeFiles {
  /** onnxruntime-web's WebAssembly loader (.mjs) and binary (.wasm). */
  mjs: string;
  wasm: string;
}

/** Thrown inside generation to stop it at once. */
export class Cancelled extends Error {
  constructor() {
    super("cancelled");
  }
}

const HOST = "https://renderly-model-store.invalid/";
/** Languages written without spaces: words are split on characters. */
const UNSPACED: Record<string, string> = {
  zh: "chinese",
  yue: "chinese",
  ja: "japanese",
  th: "thai",
  lo: "lao",
  my: "myanmar",
};

let runtime: Promise<T> | null = null;
/** Model copies by repository, for `env.fetch`. */
const copies = new Map<string, { model: SpeechModel; dir: FileSystemDirectoryHandle }>();

function loadRuntime(files: RuntimeFiles): Promise<T> {
  runtime ??= import("@huggingface/transformers").then((t) => {
    const env = t.env;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = HOST;
    env.useBrowserCache = false;
    env.useWasmCache = false;
    env.useCustomCache = false;
    const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; proxy?: boolean } };
    if (onnx.wasm) onnx.wasm.wasmPaths = { mjs: files.mjs, wasm: files.wasm };
    env.fetch = serveModelFile;
    return t;
  });
  return runtime;
}

/** Answers the runtime's requests for model files from the downloaded copy; nothing else. */
async function serveModelFile(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith(HOST)) {
    // The runtime's own WebAssembly, from the app's origin; any other address is refused.
    if (new URL(url, self.location.href).origin === self.location.origin) return fetch(input, init);
    return new Response(null, { status: 404 });
  }
  const path = url.slice(HOST.length);
  for (const [repo, { model, dir }] of copies) {
    // Some loaders ask for "main" whatever revision they were given: the only copy there is, the
    // pinned one, answers either way.
    const match = path.match(/^(.+?)\/resolve\/[^/]+\/(.+)$/);
    if (match?.[1] !== repo) continue;
    const name = decodeURIComponent(match[2] as string);
    if (!model.files.some((f) => f.path === name)) break;
    const file = await modelFile(dir, name);
    const range = new Headers(init?.headers).get("range")?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const from = Number(range[1]);
      const to = range[2] ? Number(range[2]) + 1 : file.size;
      return new Response(file.slice(from, to), {
        status: 206,
        headers: {
          "content-length": String(to - from),
          "content-range": `bytes ${from}-${to - 1}/${file.size}`,
        },
      });
    }
    return new Response(file, { status: 200, headers: { "content-length": String(file.size) } });
  }
  return new Response(null, { status: 404 });
}

export interface Recogniser {
  model: SpeechModel;
  device: "webgpu" | "wasm";
  t: T;
  processor: Transformers.Processor;
  tokenizer: Transformers.PreTrainedTokenizer;
  whisper: Transformers.PreTrainedModel;
}

let loaded: { key: string; recogniser: Promise<Recogniser> } | null = null;

/** Whether this browser gives WebGPU to workers, with an adapter. */
async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

/** Loads (once) the model from its downloaded copy. */
export async function recogniser(
  model: SpeechModel,
  copy: FileSystemDirectoryHandle,
  files: RuntimeFiles,
  wanted: "auto" | "webgpu" | "wasm",
): Promise<Recogniser> {
  const device = wanted === "auto" ? ((await hasWebGpu()) ? "webgpu" : "wasm") : wanted;
  const key = `${model.id}@${model.revision}:${device}`;
  if (loaded?.key === key) return loaded.recogniser;
  if (loaded) {
    const old = await loaded.recogniser.catch(() => null);
    await old?.whisper.dispose().catch(() => undefined);
  }
  copies.set(model.repo, { model, dir: copy });
  const load = (async (): Promise<Recogniser> => {
    const t = await loadRuntime(files);
    const options = { revision: model.revision };
    const [processor, tokenizer, whisper] = await Promise.all([
      t.AutoProcessor.from_pretrained(model.repo, options),
      t.AutoTokenizer.from_pretrained(model.repo, options),
      t.WhisperForConditionalGeneration.from_pretrained(model.repo, {
        ...options,
        device,
        dtype: model.dtype as NonNullable<Transformers.PretrainedModelOptions["dtype"]>,
      }),
    ]);
    return { model, device, t, processor, tokenizer, whisper };
  })();
  loaded = { key, recogniser: load };
  load.catch(() => {
    if (loaded?.recogniser === load) loaded = null;
  });
  return load;
}

/** Releases the loaded model (GPU memory, sessions). */
export async function unloadRecogniser(): Promise<void> {
  const current = loaded;
  loaded = null;
  const r = await current?.recogniser.catch(() => null);
  await r?.whisper.dispose().catch(() => undefined);
}

interface GenerationConfig {
  lang_to_id: Record<string, number>;
  no_timestamps_token_id: number;
  decoder_start_token_id: number;
  eos_token_id: number;
}

const generationConfig = (r: Recogniser) =>
  (r.whisper as unknown as { generation_config: GenerationConfig }).generation_config;

/**
 * Records the probability of the token each decoding step picks. Processors change the logits in
 * place and later ones (the timestamp rules) run after this one, so a step is read only when the
 * next one starts, or at the end, when its logits are final; greedy decoding picks their maximum.
 */
function makeRecorder(t: T, cancelled: () => boolean, eos: number) {
  const picked: { token: number; p: number }[] = [];
  const state = { looped: false };
  let pending: Float32Array | null = null;
  const settle = () => {
    if (!pending) return;
    const data = pending;
    pending = null;
    let best = 0;
    let max = -Infinity;
    for (let i = 0; i < data.length; i++)
      if ((data[i] as number) > max) {
        max = data[i] as number;
        best = i;
      }
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += Math.exp((data[i] as number) - max);
    picked.push({ token: best, p: 1 / sum });
  };
  class Recorder extends t.LogitsProcessor {
    override _call(inputIds: bigint[][], logits: Transformers.Tensor): Transformers.Tensor {
      if (cancelled()) throw new Cancelled();
      settle();
      const row = (logits as unknown as Transformers.Tensor[])[0];
      pending = (row?.data as Float32Array | undefined) ?? null;
      // A loop: end this segment here (only the end of text is left possible).
      const text = (inputIds[0] ?? []).map(Number).filter((token) => token < eos);
      if (pending && endsInLoop(text)) {
        state.looped = true;
        pending.fill(-Infinity);
        pending[eos] = 0;
      }
      return logits;
    }
  }
  return { processor: new Recorder(), settle, picked, state };
}

/** Whisper's language for `features`: the most likely language token after start-of-transcript. */
async function detectLanguage(
  r: Recogniser,
  features: Transformers.Tensor,
  cancelled: () => boolean,
): Promise<string> {
  const config = generationConfig(r);
  const ids = Object.entries(config.lang_to_id);
  let scores: Float32Array | null = null;
  class Peek extends r.t.LogitsProcessor {
    override _call(_inputIds: bigint[][], logits: Transformers.Tensor): Transformers.Tensor {
      if (cancelled()) throw new Cancelled();
      scores = ((logits as unknown as Transformers.Tensor[])[0]?.data as Float32Array) ?? null;
      return logits;
    }
  }
  const list = new r.t.LogitsProcessorList();
  list.push(new Peek());
  await r.whisper.generate({
    inputs: features,
    decoder_input_ids: [config.decoder_start_token_id],
    max_new_tokens: 1,
    logits_processor: list,
  } as unknown as Parameters<Transformers.PreTrainedModel["generate"]>[0]);
  let best = "<|en|>";
  let max = -Infinity;
  for (const [token, id] of ids) {
    const s = (scores as Float32Array | null)?.[id] ?? -Infinity;
    if (s > max) {
      max = s;
      best = token;
    }
  }
  return best.slice(2, -2);
}

/** Recognises one window of 16 kHz samples starting at `offset` seconds of media time. */
async function recogniseWindow(
  r: Recogniser,
  features: Transformers.Tensor,
  language: string,
  offset: number,
  cancelled: () => boolean,
  strict = false,
): Promise<{ words: TimedWord[]; looped: boolean }> {
  const config = generationConfig(r);
  const recorder = makeRecorder(r.t, cancelled, config.eos_token_id);
  const list = new r.t.LogitsProcessorList();
  list.push(recorder.processor);
  const output = (await r.whisper.generate({
    inputs: features,
    language,
    task: "transcribe",
    return_timestamps: true,
    return_token_timestamps: true,
    logits_processor: list,
    // A second try after a loop: repeats discouraged.
    ...(strict ? { no_repeat_ngram_size: 4, repetition_penalty: 1.15 } : {}),
  } as unknown as Parameters<Transformers.PreTrainedModel["generate"]>[0])) as unknown as {
    sequences: Transformers.Tensor;
    token_timestamps: Transformers.Tensor;
  };
  recorder.settle();
  const sequence = (output.sequences.tolist() as bigint[][])[0]?.map(Number) ?? [];
  const times = (output.token_timestamps.tolist() as number[][])[0] ?? [];
  // Text tokens and their times: a token lasts until the next token (text or timestamp) starts.
  const tokens: number[] = [];
  const spans: [number, number][] = [];
  const probabilities: number[] = [];
  let cursor = 0;
  for (let i = 0; i < sequence.length; i++) {
    const token = sequence[i] as number;
    if (token >= config.eos_token_id) continue; // special and timestamp tokens
    tokens.push(token);
    const start = times[i] ?? 0;
    const end = i + 1 < times.length ? (times[i + 1] as number) : start;
    spans.push([start, Math.max(start, end)]);
    // The same token among the picked ones, in order (dropped segment ends are skipped over).
    let p = 0.5;
    for (let k = cursor; k < recorder.picked.length; k++)
      if (recorder.picked[k]?.token === token) {
        p = recorder.picked[k]?.p ?? p;
        cursor = k + 1;
        break;
      }
    probabilities.push(p);
  }
  const tokenizer = r.tokenizer as unknown as {
    combineTokensIntoWords(tokens: number[], language: string): [string[], number[][], number[][]];
  };
  const [words, , indices] = tokenizer.combineTokensIntoWords(
    tokens,
    UNSPACED[language] ?? "english",
  );
  const out: TimedWord[] = [];
  for (let w = 0; w < words.length; w++) {
    const text = (words[w] as string).trim();
    const at = indices[w] as number[];
    if (!text || at.length === 0) continue;
    const first = spans[at[0] as number] as [number, number];
    const last = spans[at.at(-1) as number] as [number, number];
    let logSum = 0;
    for (const i of at) logSum += Math.log(Math.max(1e-9, probabilities[i] as number));
    out.push({
      text,
      start: offset + first[0],
      end: offset + last[1],
      confidence: Math.exp(logSum / at.length),
    });
  }
  return { words: collapseRepeats(out), looped: recorder.state.looped };
}

export interface RecogniseOptions {
  /** Media seconds to recognise: [from, to). */
  from: number;
  to: number;
  /** A Whisper language code, or "auto" to detect it from the first window with sound. */
  language: string;
  cancelled: () => boolean;
  /** Seconds of media recognised so far, of `to - from`. */
  progress: (done: number, total: number) => void;
}

/** Recognises `source` from `from` to `to`; words in flicks of media time. */
export async function recognise(
  r: Recogniser,
  source: SpeechSource,
  options: RecogniseOptions,
): Promise<{ language: string; words: TranscriptWord[] }> {
  const { from, to } = options;
  let language = options.language === "auto" ? null : options.language;
  const words: TimedWord[] = [];
  let start = from;
  const extractor = r.processor as unknown as (
    audio: Float32Array,
  ) => Promise<{ input_features: Transformers.Tensor }>;
  for (;;) {
    if (options.cancelled()) throw new Cancelled();
    const end = Math.min(start + WINDOW_SECONDS, to);
    const last = end >= to - 1e-6;
    const first = Math.round(start * SPEECH_RATE);
    const samples = await source.reader.read(
      first,
      Math.max(1, Math.round(end * SPEECH_RATE) - first),
    );
    const { input_features: features } = await extractor(samples);
    let heard: TimedWord[] = [];
    if (hasSound(samples)) {
      language ??= await detectLanguage(r, features, options.cancelled);
      const tried = await recogniseWindow(r, features, language, start, options.cancelled);
      heard = tried.looped
        ? (await recogniseWindow(r, features, language, start, options.cancelled, true)).words
        : tried.words;
    }
    features.dispose?.();
    const settled = settleWindow(heard, start, end, last);
    words.push(...settled.kept);
    options.progress(settled.next - from, to - from);
    if (last) break;
    start = settled.next;
  }
  return {
    language: language ?? (options.language === "auto" ? "en" : options.language),
    words: words.map((w) => ({
      text: w.text,
      start: secondsToFlicks(Math.round(w.start * 1000) / 1000),
      end: secondsToFlicks(Math.round(w.end * 1000) / 1000),
      confidence: Math.round(w.confidence * 1000) / 1000,
    })),
  };
}

/** Whether a window is more than digital silence (Whisper invents words in silence). */
function hasSound(samples: Float32Array): boolean {
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += (samples[i] as number) ** 2;
  // -60 dBFS RMS.
  return energy / Math.max(1, samples.length) > 1e-6;
}
