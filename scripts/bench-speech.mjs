// Speech recognition benchmark (S4.7), run by scripts/bench.mjs as the `speech` scenario. It uses
// the editor's ai-lab page (the recogniser is the editor's), so it starts the editor's dev server
// on its own port (`port`), downloads the models from test-media/models through it (no network)
// and transcribes the recordings in test-media/speech: a 10-minute talk with WebGPU and with the
// WebAssembly fallback, and Hindi and Arabic. Reports the real-time factor (seconds of work per
// second of media), the word error rate against each recording's text, and a cache hit's time.
//
// Needs `node scripts/fetch-ai-models.mjs` and `node scripts/make-speech-media.mjs`.

import { execSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wer } from "./ai-e2e.mjs";

/** The runs: model, recording, device, language (auto: detected). --quick keeps the short ones. */
const RUNS = [
  ["whisper-base", "en-talk", "webgpu", "auto"],
  ["whisper-base", "en-talk", "wasm", "auto"],
  ["whisper-large-v3-turbo", "en-talk", "webgpu", "auto"],
  ["whisper-large-v3-turbo", "en-short", "wasm", "auto"],
  ["whisper-base", "hi-fleurs", "webgpu", "auto"],
  ["whisper-base", "ar-fleurs", "webgpu", "auto"],
  ["whisper-small", "hi-fleurs", "webgpu", "auto"],
  ["whisper-small", "ar-fleurs", "webgpu", "auto"],
  ["whisper-large-v3-turbo", "hi-fleurs", "webgpu", "auto"],
  ["whisper-large-v3-turbo", "ar-fleurs", "webgpu", "auto"],
];
const QUICK = [
  ["whisper-base", "en-short", "webgpu", "auto"],
  ["whisper-base", "en-short", "wasm", "auto"],
];

const up = (base) =>
  fetch(`${base}/`).then(
    () => true,
    () => false,
  );

async function startEditor(root, port) {
  const base = `http://localhost:${port}`;
  if (await up(base)) throw new Error(`Port ${port} is already in use`);
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${port} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await up(base)) return server;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The editor's dev server did not start");
}

async function stopEditor(server, port) {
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
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await up(`http://localhost:${port}`)))
    await new Promise((resolve) => setTimeout(resolve, 200));
}

/** Seconds of sound in a 16-bit PCM WAV file (the recordings make-speech-media.mjs writes). */
function wavSeconds(path) {
  const bytes = readFileSync(path);
  const rate = bytes.readUInt32LE(24);
  const blockAlign = bytes.readUInt16LE(32);
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("ascii", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === "data") return size / blockAlign / rate;
    at += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data chunk`);
}

export async function speechBenchmark(context, { root, port, quick, log }) {
  const speech = join(root, "test-media", "speech");
  if (!existsSync(join(root, "test-media", "models")) || !existsSync(join(speech, "en-talk.wav")))
    return {
      error:
        "no models or test speech: run node scripts/fetch-ai-models.mjs and node scripts/make-speech-media.mjs",
    };
  const base = `http://localhost:${port}`;
  const fs = `${base}/@fs/${root.replace(/\\/g, "/").replace(/\/$/, "")}`;
  const server = await startEditor(root, port);
  const page = await context.newPage();
  page.on("pageerror", (error) => log("page error:", error.message));
  try {
    await page.goto(`${base}/ai-lab.html?source=${encodeURIComponent(`${fs}/test-media/models/`)}`);
    await page.waitForFunction(() => window.aiLabReady === true, null, { timeout: 120_000 });
    page.setDefaultTimeout(3_600_000);
    const webgpu = await page.evaluate(() => window.aiLab.webgpu());
    const runs = [];
    const downloads = {};
    const staged = new Set();
    for (const [model, recording, device, language] of quick ? QUICK : RUNS) {
      if (device === "webgpu" && !webgpu) {
        runs.push({ model, recording, device, error: "no WebGPU adapter" });
        continue;
      }
      const models = await page.evaluate(() => window.aiLab.refresh());
      if (models.find((m) => m.id === model)?.state !== "installed") {
        const d = await page.evaluate((id) => window.aiLab.download(id), model);
        if (!d.result.ok) {
          runs.push({ model, recording, device, error: JSON.stringify(d.result) });
          continue;
        }
        downloads[model] = Math.round(d.ms);
      }
      if (!staged.has(recording)) {
        await page.evaluate(
          ([url, name]) => window.aiLab.stage(url, name),
          [`${fs}/test-media/speech/${recording}.wav`, `${recording}.wav`],
        );
        staged.add(recording);
      }
      await page.evaluate(() => window.aiLab.clearCache());
      const options = { name: `${recording}.wav`, model, device, language };
      log(`speech: ${model} ${recording} ${device}`);
      const run = await page.evaluate((o) => window.aiLab.transcribe(o), options);
      if (!run.result.words) {
        runs.push({ model, recording, device, error: JSON.stringify(run.result) });
        continue;
      }
      const again = await page.evaluate((o) => window.aiLab.transcribe(o), options);
      const seconds = wavSeconds(join(speech, `${recording}.wav`));
      const score = wer(
        readFileSync(join(speech, `${recording}.txt`), "utf8"),
        run.result.words.map((w) => w.text).join(" "),
      );
      runs.push({
        model,
        recording,
        device,
        language: run.result.language,
        mediaSeconds: Math.round(seconds * 10) / 10,
        seconds: Math.round(run.ms / 100) / 10,
        realTimeFactor: Math.round((run.ms / 1000 / seconds) * 1000) / 1000,
        timesRealTime: Math.round((seconds / (run.ms / 1000)) * 100) / 100,
        wordErrorRate: Math.round(score.rate * 1000) / 10,
        referenceWords: score.words,
        words: run.result.words.length,
        cacheHitMs: Math.round(again.ms * 10) / 10,
        cacheHit: again.result.cached === true,
      });
    }
    return { webgpu, downloadsMs: downloads, runs };
  } finally {
    await page.close();
    await stopEditor(server, port);
  }
}
