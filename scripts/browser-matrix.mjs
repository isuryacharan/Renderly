// Measures the capability matrix (R.3, decision record 0026) in every browser Playwright can
// start here, and writes docs/release/browser-matrix.md and .json. Each value is what the browser
// answered to the editor's own questions (apps/editor/src/capabilities/measure.ts), asked from
// the dev server's page, cross-origin isolated as the app runs. A browser that cannot be started
// is listed as not measured, with the reason; nothing is filled in from documentation.
//
//   pnpm matrix                         every browser found
//   PORT=5820 pnpm matrix               on another port
//   pnpm matrix --headed                windowed browsers (WebGPU and hardware video may differ)
//
// Playwright's WebKit is not Safari and its Firefox is a patched build: the document says so.

import { execSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { chromium, firefox, webkit } from "playwright-core";

const PORT = Number(process.env.PORT ?? 5820);
const BASE = `http://localhost:${PORT}`;
const root = new URL("..", import.meta.url);
const headed = process.argv.includes("--headed");
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

/** The browsers asked, in the matrix's column order. */
const BROWSERS = [
  { id: "chrome", name: "Chrome", type: chromium, options: { channel: "chrome" } },
  { id: "msedge", name: "Edge", type: chromium, options: { channel: "msedge" } },
  { id: "chromium", name: "Chromium (Playwright)", type: chromium, options: {} },
  { id: "firefox", name: "Firefox (Playwright)", type: firefox, options: {} },
  { id: "webkit", name: "WebKit (Playwright, not Safari)", type: webkit, options: {} },
];

/** Rows of the matrix: [key, label], grouped. */
const ROWS = [
  ["Video decode (WebCodecs)", null],
  ...["h264", "hevc", "vp8", "vp9", "av1"].flatMap((c) => [
    [`decode.${c}.1080p`, `${NAMES(c)} 1080p`],
    [`decode.${c}.2160p`, `${NAMES(c)} 2160p`],
  ]),
  ["Video encode (WebCodecs, 1080p)", null],
  ...["h264", "hevc", "vp8", "vp9", "av1"].map((c) => [`encode.${c}.1080p`, NAMES(c)]),
  ["Audio (WebCodecs, 48 kHz stereo)", null],
  ["decode.aac", "AAC decode"],
  ["decode.opus", "Opus decode"],
  ["decode.mp3", "MP3 decode"],
  ["encode.aac", "AAC encode"],
  ["encode.opus", "Opus encode"],
  ["WebCodecs classes", null],
  ["webcodecs.VideoDecoder", "VideoDecoder (page)"],
  ["webcodecs.VideoEncoder", "VideoEncoder (page)"],
  ["webcodecs.AudioDecoder", "AudioDecoder (page)"],
  ["webcodecs.AudioEncoder", "AudioEncoder (page)"],
  ["worker.VideoDecoder", "VideoDecoder (worker)"],
  ["worker.VideoEncoder", "VideoEncoder (worker)"],
  ["Graphics", null],
  ["webgl2.page", "WebGL 2 (page)"],
  ["webgl2.halfFloatTarget", "Half-float render target (page)"],
  ["webgl2.EXT_color_buffer_float", "EXT_color_buffer_float"],
  ["webgl2.EXT_color_buffer_half_float", "EXT_color_buffer_half_float"],
  ["webgl2.OES_texture_float_linear", "OES_texture_float_linear"],
  ["webgl2.EXT_disjoint_timer_query_webgl2", "EXT_disjoint_timer_query_webgl2"],
  ["webgl2.WEBGL_lose_context", "WEBGL_lose_context"],
  ["webgl2.maxTextureSize", "Largest texture side"],
  ["OffscreenCanvas", "OffscreenCanvas"],
  ["OffscreenCanvas.transfer", "Canvas handed to a worker"],
  ["worker.offscreenWebgl2", "WebGL 2 on OffscreenCanvas (worker)"],
  ["worker.halfFloatTarget", "Half-float render target (worker)"],
  ["webgpu.adapter", "WebGPU adapter"],
  ["Sound and timing", null],
  ["AudioWorklet", "AudioWorklet"],
  ["crossOriginIsolated", "Cross-origin isolated"],
  ["SharedArrayBuffer", "SharedArrayBuffer"],
  ["Atomics.waitAsync", "Atomics.waitAsync"],
  ["Files and storage", null],
  ["opfs", "Origin private file system (OPFS)"],
  ["opfs.createWritable", "createWritable (async writes)"],
  ["opfs.write", "OPFS write and read back"],
  ["worker.syncAccessHandle", "OPFS sync access handle (worker)"],
  ["showOpenFilePicker", "showOpenFilePicker"],
  ["showSaveFilePicker", "showSaveFilePicker"],
  ["showDirectoryPicker", "showDirectoryPicker"],
  ["dataTransfer.getAsFileSystemHandle", "Dropped files as handles"],
  ["FileSystemObserver", "FileSystemObserver"],
  ["storage.persist", "Persistent storage request"],
  ["Tabs, app and interface", null],
  ["navigator.locks", "Web Locks"],
  ["BroadcastChannel", "BroadcastChannel"],
  ["serviceWorker", "Service worker"],
  ["DecompressionStream", "DecompressionStream"],
  ["CompressionStream", "CompressionStream"],
  ["Intl.Segmenter", "Intl.Segmenter"],
  ["WebAssembly", "WebAssembly"],
  ["css.zoom", "CSS zoom (currentCSSZoom)"],
  ["fullscreen.enabled", "Fullscreen API allowed"],
  ["popover.attribute", "popover attribute"],
  ["dialog.element", "`<dialog>`"],
  ["userAgentData.highEntropy", "Client hints (device budgets)"],
  ["navigator.deviceMemory", "navigator.deviceMemory"],
];

function NAMES(codec) {
  return { h264: "H.264", hevc: "HEVC", vp8: "VP8", vp9: "VP9", av1: "AV1" }[codec];
}

const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

async function startServer() {
  if (await up()) throw new Error(`Port ${PORT} is already in use. Stop it and try again.`);
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await up()) return server;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The dev server did not start");
}

async function stop(server) {
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill();
    }
  }
}

async function measure(entry) {
  let browser;
  try {
    browser = await entry.type.launch({ ...entry.options, headless: !headed });
  } catch (error) {
    const first = String(error instanceof Error ? error.message : error).split("\n")[0];
    // No machine paths in the published document.
    return {
      measured: false,
      reason: /Executable doesn't exist|is not found at/.test(first)
        ? "not installed (Playwright's build for this playwright-core version, or the channel)"
        : first.replace(/[A-Z]:\\[^\s]+|\/[^\s]+\//g, "…").slice(0, 160),
    };
  }
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE}/`);
    // The dev hook appears once the home screen's module has loaded.
    await page.waitForFunction(() => typeof globalThis.renderlyCapabilities === "function", null, {
      timeout: 60_000,
      polling: 100,
    });
    const values = await page.evaluate(() => globalThis.renderlyCapabilities());
    return { measured: true, version: browser.version(), headless: !headed, values };
  } catch (error) {
    return {
      measured: false,
      version: browser.version(),
      reason: String(error instanceof Error ? error.message : error)
        .split("\n")[0]
        .slice(0, 200),
    };
  } finally {
    await browser.close();
  }
}

const cell = (value) =>
  value === true ? "yes" : value === false ? "**no**" : value === null ? "?" : String(value);

function markdown(results, date) {
  const columns = BROWSERS.map((b) => ({ ...b, result: results[b.id] }));
  const lines = [
    "# Browser capability matrix",
    "",
    "Generated by `pnpm matrix` (`scripts/browser-matrix.mjs`). Do not edit by hand: run it again.",
    "Decision record: `docs/decisions/0026-browser-coverage.md`.",
    "",
    `Measured on ${date} on ${platform()} ${release()} (${arch()}), ${headed ? "windowed" : "headless"}, from the editor's dev server (cross-origin isolated).`,
    "Every value is the browser's own answer to the app's capability questions",
    "(`apps/editor/src/capabilities/measure.ts`): `yes` and **no** are answers, `?` means the",
    "question could not be asked (the API it depends on is missing, or it threw).",
    "Codec answers come from `isConfigSupported` and say what the browser *claims*; hardware",
    "decoders and headless mode can change them, and a claim is not a decoded file.",
    "",
    "## Browsers",
    "",
    "| Browser | Measured | Version | Note |",
    "|---|---|---|---|",
    ...columns.map(
      (c) =>
        `| ${c.name} | ${c.result.measured ? "yes" : "**no**"} | ${c.result.version ?? "–"} | ${
          c.result.measured ? "" : (c.result.reason ?? "").replace(/\|/g, "/")
        } |`,
    ),
    "",
    "Not measured anywhere here: Safari itself (it runs only on macOS and iOS) and the release",
    "builds of Firefox (Playwright's Firefox is a patched build). Playwright's WebKit is not",
    "Safari: on Windows it is WebKit's own Windows port, without Safari's media stack, so its",
    "missing WebCodecs, AudioWorklet and OffscreenCanvas say nothing about Safari. Columns of",
    "browsers that could not be started stay empty rather than filled in from documentation.",
    "",
    "## Capabilities",
    "",
    `| Capability | ${columns.map((c) => c.name).join(" | ")} |`,
    `|---|${columns.map(() => "---").join("|")}|`,
  ];
  for (const [key, label] of ROWS) {
    if (label === null) {
      lines.push(`| **${key}** |${columns.map(() => " ").join("|")}|`);
      continue;
    }
    lines.push(
      `| ${label} | ${columns
        .map((c) => (c.result.measured ? cell(c.result.values[key]) : "not measured"))
        .join(" | ")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  log(`starting the dev server on ${PORT}`);
  const server = await startServer();
  const results = {};
  try {
    for (const entry of BROWSERS) {
      log(`measuring ${entry.name}`);
      results[entry.id] = await measure(entry);
      log(
        results[entry.id].measured
          ? `  ${results[entry.id].version}`
          : `  not measured: ${results[entry.id].reason}`,
      );
    }
  } finally {
    await stop(server);
  }
  const date = new Date().toISOString().slice(0, 10);
  const out = new URL("../docs/release/", import.meta.url);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    new URL("browser-matrix.json", out),
    `${JSON.stringify({ date, platform: `${platform()} ${release()} ${arch()}`, headed, results }, null, 2)}\n`,
  );
  writeFileSync(new URL("browser-matrix.md", out), markdown(results, date));
  log("wrote docs/release/browser-matrix.md and .json");
}

await main();
