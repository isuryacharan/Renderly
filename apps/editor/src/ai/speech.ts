// The app's speech recognition (S4.7): one SpeechService for the session, its one setting (where
// models are downloaded from) kept in this browser, and model downloads run as jobs so they show
// in the jobs list with progress and cancel.
//
// The service is cheap to create: its worker starts on first use, and the recognition runtime
// loads only when something is transcribed.

import { DEFAULT_MODEL_SOURCE, SpeechService, type SpeechModel } from "@renderly/ai";
import type { JobResult, Jobs } from "@renderly/core";
import { useSyncExternalStore } from "react";

const SETTINGS_KEY = "renderly:ai:v1";

interface Settings {
  version: 1;
  /** Base URL models are downloaded from; the catalogue's default when absent. */
  source?: string;
}

function readSettings(): Settings {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<Settings>;
    if (parsed?.version === 1)
      return {
        version: 1,
        ...(typeof parsed.source === "string" ? { source: parsed.source } : {}),
      };
  } catch {
    // A broken setting is the same as none.
  }
  return { version: 1 };
}

/**
 * Test models for automated browsers only (scripts/ai-e2e.mjs sets them before the page loads),
 * so the consent, download and removal flows can be checked against a tiny local model.
 */
function testModels(): SpeechModel[] {
  if (!navigator.webdriver) return [];
  return (globalThis as { __renderlyTestModels?: SpeechModel[] }).__renderlyTestModels ?? [];
}

export const speech = new SpeechService({
  ...(readSettings().source ? { source: readSettings().source as string } : {}),
  extraModels: testModels(),
});

/** Where models are downloaded from. */
export function modelSource(): string {
  return speech.source;
}

/** Changes where models are downloaded from ("" goes back to the default). */
export function setModelSource(url: string): void {
  const source = url.trim() || DEFAULT_MODEL_SOURCE;
  speech.source = source;
  const settings: Settings =
    source === DEFAULT_MODEL_SOURCE ? { version: 1 } : { version: 1, source };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Download jobs by model id, so a model's row can show and cancel its own. */
const downloads = new Map<string, number>();

export function downloadJob(model: string): number | undefined {
  return downloads.get(model);
}

/** Starts downloading a model as a job (after the person agreed). */
export function startDownload(
  model: string,
  jobs: Jobs,
  label: string,
): Promise<JobResult<void>> | null {
  if (downloads.has(model)) return null;
  const { id, done } = jobs.start("ai-download", label, speech.download(model));
  downloads.set(model, id);
  return done.then((result) => {
    downloads.delete(model);
    return result;
  });
}

export function cancelDownload(model: string, jobs: Jobs): void {
  const id = downloads.get(model);
  if (id !== undefined) jobs.cancel(id);
}

/**
 * What this browser gives one WebAssembly memory, in MB: Infinity until measured (and when it
 * gives more than any model needs). Measured once, on first use, in a worker of its own. An
 * automated browser may set `__renderlyTestMemoryMb` before the page loads, so the "too big"
 * words can be checked in any browser.
 */
let memory = Infinity;
let measuring = false;
const memoryListeners = new Set<() => void>();

function testMemoryMb(): number | undefined {
  if (!navigator.webdriver) return undefined;
  return (globalThis as { __renderlyTestMemoryMb?: number }).__renderlyTestMemoryMb;
}

export function memoryMb(): number {
  if (!measuring) {
    measuring = true;
    const forced = testMemoryMb();
    void (forced !== undefined ? Promise.resolve(forced) : speech.memoryMb()).then((mb) => {
      memory = mb;
      for (const listener of memoryListeners) listener();
    });
  }
  return memory;
}

export function subscribeMemory(listener: () => void): () => void {
  memoryListeners.add(listener);
  return () => memoryListeners.delete(listener);
}

/** `memoryMb()` for React: re-renders once the measurement arrives. */
export function useMemoryMb(): number {
  return useSyncExternalStore(subscribeMemory, memoryMb);
}
