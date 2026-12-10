// What this browser can do, measured by asking it (R.3, decision record 0026). Never by reading
// its name: every value here comes from an API answering a question. Used by the browser features
// dialog and by `scripts/browser-matrix.mjs`, which writes the published matrix from it.
//
// A value is true or false when the browser answered, a string or number for a measured detail,
// and null when the question could not be asked (a missing API the question depends on, or a
// question that threw).

import type { WorkerCapabilities } from "./capability-worker";

export type Value = boolean | number | string | null;
export type Capabilities = Record<string, Value>;

/** Video codecs: the codec string asked for decode (1080p, 2160p) and encode (1080p). */
export const VIDEO_CODECS = {
  h264: { name: "H.264", hd: "avc1.640028", uhd: "avc1.640033" },
  hevc: { name: "HEVC", hd: "hvc1.1.6.L120.B0", uhd: "hvc1.1.6.L153.B0" },
  vp8: { name: "VP8", hd: "vp8", uhd: "vp8" },
  vp9: { name: "VP9", hd: "vp09.00.40.08", uhd: "vp09.00.51.08" },
  av1: { name: "AV1", hd: "av01.0.08M.08", uhd: "av01.0.12M.08" },
} as const;

/** Audio codecs asked for decode; the encodable ones also for encode. */
export const AUDIO_CODECS = {
  aac: { name: "AAC", codec: "mp4a.40.2", encode: true },
  opus: { name: "Opus", codec: "opus", encode: true },
  mp3: { name: "MP3", codec: "mp3", encode: false },
} as const;

type Global = Record<string, unknown>;
const g = globalThis as unknown as Global;

async function ask(question: () => Promise<boolean> | boolean): Promise<boolean | null> {
  try {
    return await question();
  } catch {
    return null;
  }
}

interface Supported {
  isConfigSupported(config: object): Promise<{ supported?: boolean }>;
}
const codecClass = (name: string) => g[name] as Supported | undefined;

/** Whether `Class.isConfigSupported(config)` says yes; null without the class. */
async function supports(name: string, config: object): Promise<boolean | null> {
  const Class = codecClass(name);
  if (!Class) return null;
  return ask(async () => (await Class.isConfigSupported(config)).supported === true);
}

async function codecs(into: Capabilities): Promise<void> {
  await Promise.all([
    ...Object.entries(VIDEO_CODECS).flatMap(([key, c]) => [
      supports("VideoDecoder", { codec: c.hd, codedWidth: 1920, codedHeight: 1080 }).then(
        (v) => void (into[`decode.${key}.1080p`] = v),
      ),
      supports("VideoDecoder", { codec: c.uhd, codedWidth: 3840, codedHeight: 2160 }).then(
        (v) => void (into[`decode.${key}.2160p`] = v),
      ),
      supports("VideoEncoder", {
        codec: c.hd,
        width: 1920,
        height: 1080,
        bitrate: 8_000_000,
        framerate: 30,
        ...(key === "h264" ? { avc: { format: "avc" } } : {}),
      }).then((v) => void (into[`encode.${key}.1080p`] = v)),
    ]),
    ...Object.entries(AUDIO_CODECS).flatMap(([key, c]) => [
      supports("AudioDecoder", { codec: c.codec, sampleRate: 48_000, numberOfChannels: 2 }).then(
        (v) => void (into[`decode.${key}`] = v),
      ),
      ...(c.encode
        ? [
            supports("AudioEncoder", {
              codec: c.codec,
              sampleRate: 48_000,
              numberOfChannels: 2,
              bitrate: 128_000,
            }).then((v) => void (into[`encode.${key}`] = v)),
          ]
        : []),
    ]),
  ]);
}

/** WebGL 2 on the page: the context, the extensions the engine uses and a half-float target. */
function webgl(into: Capabilities): void {
  into["webgl2.page"] = false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return;
    into["webgl2.page"] = true;
    for (const name of [
      "EXT_color_buffer_float",
      "EXT_color_buffer_half_float",
      "OES_texture_float_linear",
      "EXT_disjoint_timer_query_webgl2",
      "WEBGL_lose_context",
    ])
      into[`webgl2.${name}`] = gl.getExtension(name) !== null;
    into["webgl2.halfFloatTarget"] = halfFloatTarget(gl);
    into["webgl2.maxTextureSize"] = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    into["webgl2.page"] = null;
  }
}

/** Whether an RGBA16F texture can be drawn into (what the compositor's targets are). */
export function halfFloatTarget(gl: WebGL2RenderingContext): boolean {
  gl.getExtension("EXT_color_buffer_float");
  gl.getExtension("EXT_color_buffer_half_float");
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
  }
}

/** The questions a worker answers (OffscreenCanvas WebGL 2, OPFS sync access, WebCodecs). */
function inWorker(timeout = 5000): Promise<WorkerCapabilities | null> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./capability-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => finish(null), timeout);
    function finish(result: WorkerCapabilities | null) {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    }
    worker.onmessage = (event: MessageEvent<WorkerCapabilities>) => finish(event.data);
    worker.onerror = () => finish(null);
  });
}

async function webgpu(): Promise<boolean | null> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  return ask(async () => (await gpu.requestAdapter()) !== null);
}

async function opfs(into: Capabilities): Promise<void> {
  into["opfs"] = typeof navigator.storage?.getDirectory === "function";
  into["opfs.createWritable"] =
    typeof FileSystemFileHandle !== "undefined" &&
    "createWritable" in FileSystemFileHandle.prototype;
  if (!into["opfs"]) return;
  // Actually write and read a file: an API that exists may still refuse (private windows).
  into["opfs.write"] = await ask(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle(".capability-check", { create: true });
    const writable = await file.createWritable();
    await writable.write("ok");
    await writable.close();
    const text = await (await file.getFile()).text();
    await root.removeEntry(".capability-check");
    return text === "ok";
  });
}

/** What the page can tell at once, without waiting: whether each API is there. */
export function quickCapabilities(): Capabilities {
  const nav = navigator as Navigator & Global;
  return {
    "webcodecs.VideoDecoder": "VideoDecoder" in g,
    "webcodecs.VideoEncoder": "VideoEncoder" in g,
    "webcodecs.AudioDecoder": "AudioDecoder" in g,
    "webcodecs.AudioEncoder": "AudioEncoder" in g,
    "webcodecs.VideoFrame": "VideoFrame" in g,
    crossOriginIsolated: g["crossOriginIsolated"] === true,
    SharedArrayBuffer: "SharedArrayBuffer" in g,
    "Atomics.waitAsync": typeof (g["Atomics"] as Global | undefined)?.["waitAsync"] === "function",
    AudioWorklet: "AudioWorkletNode" in g,
    OffscreenCanvas: "OffscreenCanvas" in g,
    "OffscreenCanvas.transfer":
      typeof HTMLCanvasElement !== "undefined" &&
      "transferControlToOffscreen" in HTMLCanvasElement.prototype,
    showOpenFilePicker: typeof g["showOpenFilePicker"] === "function",
    showSaveFilePicker: typeof g["showSaveFilePicker"] === "function",
    showDirectoryPicker: typeof g["showDirectoryPicker"] === "function",
    "dataTransfer.getAsFileSystemHandle":
      typeof DataTransferItem !== "undefined" &&
      "getAsFileSystemHandle" in DataTransferItem.prototype,
    FileSystemObserver: typeof g["FileSystemObserver"] === "function",
    "navigator.locks": "locks" in navigator,
    BroadcastChannel: "BroadcastChannel" in g,
    "storage.persist": typeof navigator.storage?.persist === "function",
    serviceWorker: "serviceWorker" in navigator,
    DecompressionStream: "DecompressionStream" in g,
    CompressionStream: "CompressionStream" in g,
    "Intl.Segmenter": typeof (g["Intl"] as Global | undefined)?.["Segmenter"] === "function",
    WebAssembly: "WebAssembly" in g,
    "css.zoom": typeof document !== "undefined" && "currentCSSZoom" in document.documentElement,
    "fullscreen.enabled": typeof document !== "undefined" && document.fullscreenEnabled === true,
    "popover.attribute": typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype,
    "dialog.element": typeof HTMLDialogElement === "function",
    "userAgentData.highEntropy":
      typeof (nav["userAgentData"] as Global | undefined)?.["getHighEntropyValues"] === "function",
    "navigator.deviceMemory": typeof nav["deviceMemory"] === "number",
    "navigator.hardwareConcurrency": navigator.hardwareConcurrency ?? null,
  };
}

/** Everything this page can find out. Takes up to a few seconds (codec and worker questions). */
export async function measureCapabilities(): Promise<Capabilities> {
  const into = quickCapabilities();
  webgl(into);
  const [, , gpu, worker] = await Promise.all([codecs(into), opfs(into), webgpu(), inWorker()]);
  into["webgpu.adapter"] = gpu;
  into["worker.started"] = worker !== null;
  for (const [key, value] of Object.entries(worker ?? {})) into[`worker.${key}`] = value;
  return into;
}
