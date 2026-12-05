// Test hooks for speech recognition (S4.7), on the editor's own origin so it shares browser storage
// (the model cache) with the app. Dev only: ai-lab.html is not part of the build.
// scripts/ai-e2e.mjs and the benchmark drive `window.aiLab`.
//
// Media is staged into browser storage by streaming, then read back as a File, so recognition
// reads it by byte range as it reads a person's files.

import {
  isOutOfMemory,
  SpeechService,
  transcriptPath,
  type Device,
  type SpeechModel,
  type TranscribeResult,
} from "@renderly/ai";
import { fileHead } from "@renderly/storage";

const params = new URLSearchParams(location.search);
const source = params.get("source") ?? undefined;

async function labDir(...names: string[]): Promise<FileSystemDirectoryHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const name of ["ai-lab", ...names])
    dir = await dir.getDirectoryHandle(name, { create: true });
  return dir;
}

let service = new SpeechService(source ? { source } : {});

const lab = {
  /** A new service (another source, test models, device). */
  reset(options: { source?: string; extraModels?: SpeechModel[] } = {}) {
    service.dispose();
    service = new SpeechService({ ...(source ? { source } : {}), ...options });
  },
  async refresh() {
    await service.refresh();
    return service.models().map((m) => ({ id: m.model.id, state: m.state, inUse: m.inUse }));
  },
  async download(id: string, cancelAfterBytes?: number) {
    let cancel = () => {};
    let progress = 0;
    const task = service.download(id)((p) => {
      progress = p.done;
      if (cancelAfterBytes !== undefined && p.done >= cancelAfterBytes) cancel();
    });
    cancel = task.cancel;
    const started = performance.now();
    const result = await task.done;
    return { result, progress, ms: performance.now() - started };
  },
  async remove(id: string) {
    await service.remove(id);
  },
  /** Names of what is in the model store, folder by folder. */
  async storeFiles(): Promise<string[]> {
    const root = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle("ai-models", {
      create: true,
    });
    const out: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const entry of dir.values()) {
        if (entry.kind === "directory")
          await walk(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`);
        else out.push(`${prefix}${entry.name}`);
      }
    };
    await walk(root, "");
    return out.sort();
  },
  /** Streams a file from the dev server into browser storage. */
  async stage(url: string, name: string): Promise<number> {
    const dir = await labDir("media");
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await response.body.pipeTo(writable);
    return (await (await dir.getFileHandle(name)).getFile()).size;
  },
  async transcribe(options: {
    name: string;
    model?: string;
    language?: string;
    device?: Device;
    cache?: boolean;
    range?: { start: number; end: number };
    cancelAfterSeconds?: number;
  }): Promise<{ ms: number; result: unknown; progress: number[] }> {
    const file = await (await (await labDir("media")).getFileHandle(options.name)).getFile();
    const fingerprint = {
      size: file.size,
      modified: file.lastModified,
      head: await fileHead(file),
    };
    const project = options.cache === false ? undefined : await labDir("project");
    const progress: number[] = [];
    let cancel = () => {};
    const task = service.transcribe({
      media: file,
      fingerprint,
      language: options.language ?? "auto",
      ...(options.model ? { model: options.model } : {}),
      ...(options.device ? { device: options.device } : {}),
      ...(options.range ? { range: options.range } : {}),
      ...(project ? { project } : {}),
    })((p) => {
      progress.push(p.done);
      if (options.cancelAfterSeconds !== undefined && p.done >= options.cancelAfterSeconds)
        cancel();
    });
    cancel = task.cancel;
    const started = performance.now();
    const result = await task.done;
    const ms = performance.now() - started;
    return { ms, result: result.ok ? summarise(result.value) : result, progress };
  },
  /** Every file kept in the lab project's analysis cache. */
  async cacheFiles(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const entry of dir.values()) {
        if (entry.kind === "directory")
          await walk(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`);
        else out.push(`${prefix}${entry.name}`);
      }
    };
    await walk(await labDir("project"), "");
    return out.sort();
  },
  async clearCache() {
    const dir = await labDir();
    await dir.removeEntry("project", { recursive: true }).catch(() => undefined);
  },
  transcriptPath,
  isOutOfMemory,
  wasmMemoryMb: () => service.memoryMb(),
  memory: () =>
    (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ??
    null,
  webgpu: async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return gpu ? (await gpu.requestAdapter()) !== null : false;
  },
};

function summarise(value: TranscribeResult) {
  return {
    language: value.language,
    device: value.device,
    cached: value.cached,
    model: value.model,
    words: value.words,
  };
}

declare global {
  interface Window {
    aiLab: typeof lab;
    aiLabReady: boolean;
  }
}

window.aiLab = lab;
window.aiLabReady = true;
