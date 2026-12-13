// Rendering library previews headlessly: starts the spike's dev server, opens its previews page
// (apps/spike/previews.html, the real compositor and pack runtime over the preview footage in
// packs/previews/footage) in an installed Edge or Chrome, and hands back each item's looping WebM
// (2.5 s, 320×180, 24 fps, VP9) and still WebP (192×108). Shared by `renderly-pack preview` and
// `scripts/make-pack-previews.mjs`, so both make previews the same way.

import { execSync, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

/** The repository root (the CLI runs from the repository; the previews page lives in it). */
export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

export interface PreviewOptions {
  /** Installed browser to use: "msedge" (default) or "chrome". */
  channel?: string;
  /** Port of the dev server (default 5186). Refused when already in use. */
  port?: number;
  log?: (line: string) => void;
}

/** What the previews page reports for one item (apps/spike/src/previews-page.ts, `checkItem`). */
export interface ItemCheck {
  key: string;
  kind: string;
  /** Compile or runtime errors (the engine skips the item when there are any). */
  errors: string[];
  /** Frame `frame` rendered cold against the same frame after playing from 0. */
  determinism: { frame: number; identical: boolean; differing: number; largest: number } | null;
  /** Transitions: largest 8-bit difference from the outgoing clip at 0 and the incoming at 1. */
  endpoints: { start: number; end: number } | null;
  /** Milliseconds the item adds to a 1920×1080 frame, or why it was not timed. */
  frameTime: { ms: number; renderer: string } | { skipped: string } | null;
}

export interface RenderedPreview {
  webm: Uint8Array;
  webp: Uint8Array;
  /** Shader compile or runtime problems the page reported; the files are unusable then. */
  errors: string[];
}

export interface PreviewSession {
  /** Every item the page knows: the app's own packs, the examples, and packs added. */
  keys(): Promise<string[]>;
  /** Adds a pack from its files; the keys (`pack/item@version`) of its items. */
  add(files: Readonly<Record<string, Uint8Array>>, builtin?: boolean): Promise<string[]>;
  render(key: string): Promise<RenderedPreview>;
  /** The registry's browser checks for one item (compile, determinism, endpoints, frame time). */
  check(key: string, timeFrames?: boolean): Promise<ItemCheck>;
  /** Errors thrown in the page since it opened. */
  pageErrors(): string[];
  close(): Promise<void>;
}

/** `pack/item@version` to the folder (`<pack>@<version>`) and file base name (`<item>`). */
export function previewPaths(
  out: string,
  key: string,
): { dir: string; webm: string; webp: string } {
  const m = /^(.+)\/(.+)@(\d+\.\d+\.\d+)$/.exec(key);
  if (!m) throw new Error(`Not an item key: ${key}`);
  const [, pack = "", item = "", version = ""] = m;
  const dir = join(out, `${pack}@${version}`);
  return { dir, webm: join(dir, `${item}.webm`), webp: join(dir, `${item}.webp`) };
}

/**
 * The item kinds the previews page renders (a looping video and a still). Presets, curves and
 * stickers (S3.10) have no rendered preview: the app shows them with an icon or their own picture.
 */
export const PREVIEWED_KINDS: ReadonlySet<string> = new Set([
  "effect",
  "generator",
  "transition",
  "filter",
]);

export function toBase64Map(files: Readonly<Record<string, Uint8Array>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, data] of Object.entries(files))
    out[path] = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
  return out;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(port: number): Promise<ChildProcess> {
  const base = `http://localhost:${port}`;
  const up = () =>
    fetch(`${base}/`).then(
      () => true,
      () => false,
    );
  if (await up())
    throw new Error(`Port ${port} is already in use. Stop that server or pick --port.`);
  const server = spawn(`pnpm --filter @renderly/spike exec vite --port ${port} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: REPO_ROOT,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await up()) return server;
    await pause(500);
  }
  await stopServer(server, port);
  throw new Error("The previews server did not start");
}

/** Stops the dev server and its whole process tree. */
async function stopServer(server: ChildProcess, port: number): Promise<void> {
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    try {
      if (server.pid !== undefined) process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill();
    }
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const alive = await fetch(`http://localhost:${port}/`).then(
      () => true,
      () => false,
    );
    if (!alive) return;
    await pause(200);
  }
}

interface PageApi {
  renderlyPreviews?: {
    keys(): string[];
    add(files: Record<string, string>, builtin?: boolean): Promise<string[]>;
    render(key: string): Promise<{ webm: string; webp: string; errors: string[] }>;
    check(key: string, timeFrames?: boolean): Promise<ItemCheck>;
  };
  previewsError?: string;
}

export async function openPreviews(options: PreviewOptions = {}): Promise<PreviewSession> {
  const port = options.port ?? 5186;
  const log = options.log ?? (() => {});
  log(`starting the previews page on port ${port}`);
  const server = await startServer(port);
  let browser: Browser | null = null;
  const close = async () => {
    await browser?.close();
    await stopServer(server, port);
  };
  const onSignal = () => void close().then(() => process.exit(130));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, onSignal);
  try {
    browser = await chromium.launch({ channel: options.channel ?? "msedge", headless: true });
    const page: Page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://localhost:${port}/previews.html`);
    await page.waitForFunction(
      () =>
        (window as unknown as PageApi).renderlyPreviews ||
        (window as unknown as PageApi).previewsError,
      null,
      {
        timeout: 120_000,
      },
    );
    const loadError = await page.evaluate(() => (window as unknown as PageApi).previewsError);
    if (loadError) throw new Error(`the previews page did not load: ${loadError}`);
    return {
      keys: () =>
        page.evaluate(() => (window as unknown as PageApi).renderlyPreviews?.keys() ?? []),
      add: (files, builtin = false) =>
        page.evaluate(
          ([f, b]) => (window as unknown as PageApi).renderlyPreviews?.add(f, b) ?? [],
          [toBase64Map(files), builtin] as const,
        ),
      render: async (key) => {
        const result = await page.evaluate(
          (k) => (window as unknown as PageApi).renderlyPreviews?.render(k),
          key,
        );
        if (!result) throw new Error("the previews page is gone");
        return {
          webm: new Uint8Array(Buffer.from(result.webm, "base64")),
          webp: new Uint8Array(Buffer.from(result.webp, "base64")),
          errors: result.errors,
        };
      },
      check: async (key, timeFrames = true) => {
        const result = await page.evaluate(
          ([k, t]) => (window as unknown as PageApi).renderlyPreviews?.check(k, t),
          [key, timeFrames] as const,
        );
        if (!result) throw new Error("the previews page is gone");
        return result;
      },
      pageErrors: () => [...errors],
      close: async () => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
          process.off(signal, onSignal);
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
