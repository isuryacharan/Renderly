// Stray errors (decision 0022): an error no code caught, or a promise rejection no code handled.
// Neither stops the page (only a failing render does, and the error boundaries catch those), but
// each is a bug or a machine out of memory. They are kept here, counted, logged, and an
// out-of-memory one tells the person once, in plain words, that the machine is short of memory.
// Nothing is hidden from the browser: the end-to-end checks still see every one.

export interface StrayError {
  kind: "error" | "rejection";
  message: string;
  at: number;
}

const kept: StrayError[] = [];
const listeners = new Set<(problem: StrayError) => void>();
const KEEP = 50;

/** Whether an error message is the browser or a decoder running out of memory. */
export function isOutOfMemory(message: string): boolean {
  return /out of memory|array buffer allocation failed|allocation failed|QuotaExceededError|bad_alloc|\bOOM\b|reaching memory limit|Cannot allocate|insufficient resources/i.test(
    message,
  );
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function record(problem: StrayError): void {
  kept.push(problem);
  if (kept.length > KEEP) kept.shift();
  for (const listener of listeners) {
    try {
      listener(problem);
    } catch {
      // a listener's own failure must not loop back here
    }
  }
}

let watching = false;

/** Starts watching the page (once, at start). */
export function watchStrayErrors(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("error", (event) => {
    record({ kind: "error", message: describe(event.error ?? event.message), at: Date.now() });
  });
  window.addEventListener("unhandledrejection", (event) => {
    record({ kind: "rejection", message: describe(event.reason), at: Date.now() });
  });
  if (import.meta.env.DEV) Object.assign(window, { renderlyStrayErrors: kept });
}

/** Calls `listener` for each stray error from now on; returns the way to stop. */
export function onStrayError(listener: (problem: StrayError) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The latest stray errors, oldest first. */
export const strayErrors = (): readonly StrayError[] => kept;
