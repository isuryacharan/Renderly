// Release engineering in a real browser (R.6, docs/decisions/0029 and 0030): the production build
// served exactly as the shipped `_headers` file says, at /app/ as the hosted site serves it.
//
// - csp: every response carries the headers `_headers` lists (cross-origin isolation, the content
//   security policy, caching: hashed files immutable, the page and sw.js revalidated). The app
//   runs under the policy: home, a new project, the editor with its workers, a text drawn by the
//   text engine (WebAssembly in the render worker), playback, the pack store (a signed index, a
//   pack installed, stills and previews from the store's origin), fonts from the mirror,
//   diagnostics sent, "Report a problem". The policy carries a report-uri, so a violation anywhere
//   (the page or any worker) reaches this server: there must be none. Then three things the policy
//   must stop are tried (a fetch to an origin it does not list, an inline script, a blob: worker)
//   and each must be refused and reported, which shows the reports would have caught a violation.
// - update: version 2 is deployed while a project is open in version 1. The project is not
//   interrupted (no reload), "A new version is ready" shows; a second tab on the home screen is
//   refused while the project is open elsewhere; "Restart to update" saves and restarts into
//   version 2 with the project open again. Version 3 is then applied by itself when the person goes
//   back to the home screen (no project open anywhere).
// - report: the problem report shows the person's words, the version, browser features and a
//   scrubbed error, and the issue address is prefilled with it; nothing is sent.
//
//   pnpm test:release                  all scenarios, installed Edge
//   pnpm test:release --browser chrome
//   pnpm test:release --only update
//   pnpm test:release --network        also fetch a speech model file from Hugging Face through
//                                      its redirect, under the policy
//   PORT=5880 (default): the app on PORT, the store on PORT + 1, the font mirror and the
//   diagnostics address on PORT + 2; PORT + 3 is an origin the policy does not list.

import { execSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

register("../packages/cli/bin/ts-hooks.mjs", import.meta.url);
const { headersFor, parseHeadersFile } = await import("../apps/editor/pwa/headers.ts");
const packs = await import("../packages/packs/src/index.ts");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const network = process.argv.includes("--network");
const PORT = Number(process.env.PORT ?? 5880);
const APP = `http://localhost:${PORT}`;
const STORE = `http://localhost:${PORT + 1}`;
const MIRROR = `http://localhost:${PORT + 2}`;
const ELSEWHERE = `http://localhost:${PORT + 3}`;
const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(root, "test-results", "release-e2e");
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

class Failure extends Error {}
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

/** Waits for `fn` to be true in the page, checking every 100 ms; says what it waited for. */
function until(page, fn, arg, options = {}) {
  return page.waitForFunction(fn, arg, { polling: 100, ...options }).catch((error) => {
    const condition = String(fn).replace(/\s+/g, " ").slice(0, 160);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} — waiting for: ${condition}`,
    );
  });
}

/** Waits for a condition in this process (a server's request log), every 100 ms. */
async function waitFor(fn, what, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Failure(`timed out waiting for ${what}`);
}

// --- builds ---

const STORE_KEYS = await packs.generateSigningKeys();

/**
 * Builds the editor for /app/ with this test's addresses and `version`, outside the repository
 * (a build inside it would be linted and formatted as source).
 */
function build(name, version) {
  const outDir = join(tmpdir(), `renderly-release-e2e-${PORT}`, name);
  execSync(
    `pnpm --filter @renderly/editor exec vite build --base=/app/ --outDir "${outDir}" --emptyOutDir`,
    {
      cwd: root,
      stdio: "ignore",
      env: {
        ...process.env,
        VITE_RENDERLY_VERSION: version,
        VITE_RENDERLY_STORE_URL: `${STORE}/`,
        VITE_RENDERLY_STORE_KEYS: STORE_KEYS.publicKey,
        VITE_RENDERLY_FONT_MIRROR: `${MIRROR}/fonts/`,
        VITE_RENDERLY_DIAGNOSTICS_URL: `${MIRROR}/diagnostics`,
      },
    },
  );
  return outDir;
}

// --- servers ---

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".zip": "application/zip",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".sig": "application/json",
};

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "localhost", () => resolve(server));
  });
}

/**
 * The app's host: `/app/*` from the build being served, with the headers its `_headers` file
 * gives (as Netlify joins them) and a report-uri added to the policy. Requests and violation
 * reports are logged for the checks.
 */
function appHost() {
  const state = { dir: null, rules: [], requests: [], reports: [] };
  const server = createServer((req, res) => {
    const url = new URL(req.url, APP);
    if (req.method === "POST" && url.pathname === "/__csp-report") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        try {
          const report = JSON.parse(body)["csp-report"] ?? JSON.parse(body);
          state.reports.push(report);
        } catch {
          state.reports.push({ unreadable: body });
        }
        res.writeHead(204).end();
      });
      return;
    }
    state.requests.push(url.pathname);
    if (!url.pathname.startsWith("/app/")) return res.writeHead(404).end();
    let file = url.pathname.slice("/app/".length) || "index.html";
    file = join(state.dir, ...decodeURIComponent(file).split("/"));
    if (!file.startsWith(state.dir) || !existsSync(file) || statSync(file).isDirectory())
      return res.writeHead(404).end();
    const headers = Object.fromEntries(headersFor(state.rules, url.pathname));
    if (headers["content-security-policy"])
      headers["content-security-policy"] += "; report-uri /__csp-report";
    headers["content-type"] = TYPES[extname(file)] ?? "application/octet-stream";
    res.writeHead(200, headers).end(readFileSync(file));
  });
  return {
    state,
    serve(dir) {
      state.dir = dir;
      state.rules = parseHeadersFile(readFileSync(join(dir, "_headers"), "utf8"));
    },
    start: () => listen(server, PORT),
    stop: () => new Promise((resolve) => server.close(resolve)),
    server,
  };
}

/** A pack folder as a file map. */
function readFolder(dir, prefix = "", out = {}) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) readFolder(path, `${prefix}${name}/`, out);
    else out[`${prefix}${name}`] = new Uint8Array(readFileSync(path));
  }
  return out;
}

/** The test store: the store's own publish code over two packs, the index signed with a test key. */
async function storeHost() {
  const previews = join(root, "packs", "previews", "items");
  const sources = [
    join(root, "apps", "store-site", "test-store", "credit-tint-1.0.0"),
    join(root, "docs", "packs", "examples", "retro-vhs"),
  ].map((dir) => ({ files: readFolder(dir), builtin: false }));
  const media = (pack, version, item) => {
    const base = `${pack}@${version}/${item}`;
    const out = {};
    if (existsSync(join(previews, `${base}.webp`))) out.thumbnail = `previews/${base}.webp`;
    if (existsSync(join(previews, `${base}.webm`))) out.preview = `previews/${base}.webm`;
    return out;
  };
  const built = await packs.publishCatalogue({ sources, media, store: true });
  if (built.problems.length > 0) throw new Error(built.problems.join("\n"));
  const files = new Map(built.files);
  for (const item of built.index.items)
    for (const file of [item.thumbnail, item.preview])
      if (file) files.set(file, readFileSync(join(previews, file.slice("previews/".length))));
  files.set(
    "index.json.sig",
    await packs.signIndex(files.get("index.json"), STORE_KEYS.privateKey),
  );
  const requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, STORE).pathname.slice(1));
    requests.push(path);
    const data = files.get(path);
    if (!data) return res.writeHead(404, { "access-control-allow-origin": "*" }).end();
    res
      .writeHead(200, {
        "content-type": TYPES[extname(path)] ?? "application/octet-stream",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
      })
      .end(data);
  });
  await listen(server, PORT + 1);
  return { requests, stop: () => new Promise((resolve) => server.close(resolve)) };
}

/** The font mirror (one stylesheet and its font) and the diagnostics address. */
async function mirrorHost(fontFile) {
  const requests = [];
  const diagnostics = [];
  const css = `@font-face { font-family: "Probe"; src: url(probe.woff2) format("woff2"); }\n`;
  const server = createServer((req, res) => {
    const url = new URL(req.url, MIRROR);
    requests.push(`${req.method} ${url.pathname}`);
    const cors = {
      "access-control-allow-origin": req.headers.origin ?? "*",
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type",
      "access-control-allow-methods": "GET, POST",
      "cross-origin-resource-policy": "cross-origin",
    };
    if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
    if (req.method === "POST" && url.pathname === "/diagnostics") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        diagnostics.push(body);
        res.writeHead(204, cors).end();
      });
      return;
    }
    if (url.pathname === "/fonts/probe/preview.css")
      return res.writeHead(200, { ...cors, "content-type": "text/css" }).end(css);
    if (url.pathname === "/fonts/probe/probe.woff2")
      return res.writeHead(200, { ...cors, "content-type": "font/woff2" }).end(fontFile);
    res.writeHead(404, cors).end();
  });
  await listen(server, PORT + 2);
  return { requests, diagnostics, stop: () => new Promise((resolve) => server.close(resolve)) };
}

// --- the app ---

/** Opens the app's home screen and waits for it. */
async function openHome(context) {
  const page = await context.newPage();
  await page.goto(`${APP}/app/`);
  await page.getByRole("button", { name: "New project" }).waitFor({ timeout: 30_000 });
  return page;
}

/** Creates a project from the home screen and waits for the editor. */
async function newProject(page, name) {
  await page.getByRole("button", { name: "New project" }).click();
  await until(page, () => {
    const field = document.activeElement;
    return field instanceof HTMLInputElement && field.closest("dialog[open]") !== null;
  });
  await page.keyboard.press("Control+A");
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await until(page, () => location.hash.startsWith("#/project/"));
  await page.getByRole("button", { name: "Home" }).waitFor({ timeout: 30_000 });
}

/** The version the page runs, read from "Report a problem". */
async function versionShown(page) {
  await page.getByRole("button", { name: "Report a problem" }).click();
  const dialog = page.getByRole("dialog", { name: "Report a problem" });
  const text = await dialog.locator("[data-problem-report]").textContent();
  await dialog.getByRole("button", { name: "Close" }).click();
  return /Version: (\S+)/.exec(text ?? "")?.[1] ?? null;
}

/** Screenshots of the page in dark and light, for the owner to look at (test-results/release-e2e). */
async function bothThemes(page, name) {
  for (const theme of ["dark", "light"]) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await until(page, () =>
      document
        .getAnimations()
        .every((a) => !(a instanceof CSSTransition) || a.playState !== "running"),
    );
    await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
}

const controlled = (page) =>
  until(page, () => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });

const deployed = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration?.update();
  });

// --- scenarios ---

const scenarios = {
  async "csp: the production build under its own headers: no violation anywhere; what it forbids is refused and reported"({
    context,
    host,
    store,
    mirror,
    builds,
  }) {
    host.serve(builds.v1);
    // 1. The headers, as the host sends them for the page, a hashed file and the worker.
    const assets = readdirSync(join(builds.v1, "assets"));
    const script = assets.find((f) => /^index-.*\.js$/.test(f));
    const headersOf = async (path) => (await fetch(`${APP}${path}`)).headers;
    const page0 = await headersOf("/app/");
    const asset = await headersOf(`/app/assets/${script}`);
    const sw = await headersOf("/app/sw.js");
    for (const [what, h] of [
      ["the page", page0],
      ["a hashed file", asset],
      ["sw.js", sw],
    ]) {
      check(h.get("cross-origin-opener-policy") === "same-origin", `${what}: COOP`);
      check(h.get("cross-origin-embedder-policy") === "require-corp", `${what}: COEP`);
      check(
        /script-src 'self' 'wasm-unsafe-eval';/.test(h.get("content-security-policy") ?? ""),
        `${what}: CSP`,
      );
      check(h.get("x-content-type-options") === "nosniff", `${what}: nosniff`);
    }
    check(page0.get("cache-control") === "no-cache", `the page: ${page0.get("cache-control")}`);
    check(sw.get("cache-control") === "no-cache", `sw.js: ${sw.get("cache-control")}`);
    check(
      asset.get("cache-control") === "public, max-age=31536000, immutable",
      `a hashed file: ${asset.get("cache-control")}`,
    );
    const csp = page0.get("content-security-policy");
    for (const origin of [STORE, MIRROR]) check(csp.includes(origin), `the policy lists ${origin}`);
    check(!csp.includes(ELSEWHERE), "the policy does not list the other origin");

    // 2. The app at work.
    const page = await openHome(context);
    check(await page.evaluate(() => crossOriginIsolated), "the page is cross-origin isolated");
    await controlled(page);
    await newProject(page, "Policy");
    await waitFor(
      () => host.state.requests.some((p) => /render-worker-.*\.js$/.test(p)),
      "the render worker",
    );
    // A text: laid out by HarfBuzz (WebAssembly) in the render worker.
    await page
      .locator("body")
      .click({ position: { x: 5, y: 300 } })
      .catch(() => {});
    await page.keyboard.press("t");
    await waitFor(() => host.state.requests.some((p) => /harfbuzz-.*\.wasm$/.test(p)), "HarfBuzz");
    // Its font is decoded from WOFF2 by the decoder rewritten without `new Function` (no-eval.ts).
    await waitFor(
      () => host.state.requests.some((p) => /decompress-.*\.js$/.test(p)),
      "the WOFF2 decoder",
    );
    // Playback (the audio worklet and the render worker's clock): the playhead moves, then stops.
    const timecode = () => document.querySelector(".viewer__timecode")?.textContent ?? "";
    const before = await page.evaluate(timecode);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await until(
      page,
      (t) => document.querySelector(".viewer__timecode")?.textContent !== t,
      before,
      {
        timeout: 15_000,
      },
    );
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByRole("button", { name: "Play", exact: true }).waitFor();

    // The pack store: a signed index, a pack's page with stills and a preview, an install.
    await page.getByRole("button", { name: "Pack store" }).click();
    const dialog = page.getByRole("dialog", { name: "Pack store" });
    await until(
      page,
      () => document.querySelectorAll("dialog[open] .r-store__card").length === 2,
      undefined,
      {
        timeout: 30_000,
      },
    );
    await dialog.locator('.r-store__card[data-pack="example.retro-vhs"] .r-store__open').click();
    await until(page, () =>
      [...document.querySelectorAll("dialog[open] .r-store__item img")].some(
        (i) => i.naturalWidth > 0,
      ),
    );
    await dialog.locator(".r-store__item").first().hover();
    await until(
      page,
      () => (document.querySelector("dialog[open] .r-store__item video")?.readyState ?? 0) >= 2,
    );
    await dialog.getByRole("button", { name: "Back to the store" }).click();
    await dialog.locator('.r-store__card[data-pack="test.credits"] .r-store__open').click();
    await dialog.getByRole("button", { name: "Install 1.0.0" }).click();
    await waitFor(() => store.requests.includes("test.credits@1.0.0.zip"), "the archive");
    await until(page, () => /Credit Tint installed/.test(document.body.textContent ?? ""));
    await dialog.getByRole("button", { name: "Close" }).click();

    // Fonts from the mirror: the stylesheet by fetch, the font file through FontFace, as the
    // font picker does.
    const font = await page.evaluate(async (mirror) => {
      const css = await (await fetch(`${mirror}/fonts/probe/preview.css`)).text();
      const face = new FontFace("Probe", `url("${mirror}/fonts/probe/probe.woff2")`);
      await face.load();
      return { css: css.length > 0, loaded: face.status };
    }, MIRROR);
    check(font.css && font.loaded === "loaded", `fonts from the mirror: ${JSON.stringify(font)}`);

    // Diagnostics on, an error recorded, the page hidden: the report goes to its address.
    await page.getByRole("button", { name: "Home" }).click();
    await page.getByRole("button", { name: "Diagnostics" }).click();
    await page.getByRole("switch", { name: /Send anonymous crash reports/ }).check();
    await page
      .getByRole("dialog", { name: "Diagnostics" })
      .getByRole("button", { name: "Close" })
      .click();
    await page.evaluate(() =>
      setTimeout(() => Promise.reject(new Error("probe at C:\\Users\\x\\a.mp4"))),
    );
    await page.evaluate(() => dispatchEvent(new Event("pagehide")));
    await waitFor(() => mirror.diagnostics.length > 0, "a diagnostics report");
    check(!mirror.diagnostics[0].includes("a.mp4"), "the report's message is scrubbed");

    // A speech model file from Hugging Face, through its redirect to the content network.
    if (network) {
      const model = await page.evaluate(async () => {
        const url =
          "https://huggingface.co/onnx-community/whisper-base_timestamped/resolve/608c49e61301901684bc36cac8f74b95ff6b5a8e/onnx/decoder_model_merged_q4.onnx";
        const controller = new AbortController();
        const response = await fetch(url, { signal: controller.signal });
        controller.abort();
        return {
          ok: response.ok,
          redirected: response.redirected,
          host: new URL(response.url).host,
        };
      });
      check(model.ok && model.redirected, `the model host: ${JSON.stringify(model)}`);
      log(`  model file through ${model.host}`);
    }

    // 3. Nothing was refused.
    writeFileSync(join(OUT, "csp-reports.json"), JSON.stringify(host.state.reports, null, 1));
    const seen = host.state.reports.length;
    check(seen === 0, `violations reported: ${JSON.stringify(host.state.reports, null, 1)}`);

    // 4. The controls: each must be refused and reported.
    const tried = await page.evaluate(async (elsewhere) => {
      const out = {};
      try {
        await fetch(`${elsewhere}/x`);
        out.fetch = "allowed";
      } catch {
        out.fetch = "refused";
      }
      const script = document.createElement("script");
      script.textContent = "window.__inline = 1";
      document.head.append(script);
      out.inline = window.__inline === 1 ? "ran" : "refused";
      // A worker refused by the policy is created, then fails to load: it reports an error
      // instead of the message its script would send.
      out.worker = await new Promise((resolve) => {
        try {
          const blob = new Blob(["postMessage(1)"], { type: "text/javascript" });
          const worker = new Worker(URL.createObjectURL(blob));
          worker.onmessage = () => resolve("ran");
          worker.onerror = () => resolve("refused");
        } catch {
          resolve("refused");
        }
      });
      return out;
    }, ELSEWHERE);
    check(
      tried.fetch === "refused" && tried.inline === "refused" && tried.worker === "refused",
      `the controls: ${JSON.stringify(tried)}`,
    );
    await waitFor(() => host.state.reports.length >= 3, "the controls' reports", 10_000);
    const directives = host.state.reports.map(
      (r) => r["effective-directive"] ?? r["violated-directive"],
    );
    for (const directive of ["connect-src", "script-src-elem", "worker-src"])
      check(directives.includes(directive), `reported ${directive}: ${directives.join(", ")}`);
    await page.close();
    return `headers right on the page, a hashed file and sw.js; 0 violations through editor, text, playback, store, fonts, diagnostics${network ? ", a model file" : ""}; controls refused and reported (${directives.join(", ")})`;
  },

  async "update: a new version never interrupts an open project; restart by choice; applied by itself on the home screen"({
    context,
    host,
    builds,
  }) {
    host.serve(builds.v1);
    const page = await openHome(context);
    await controlled(page);
    await newProject(page, "Updating");
    const project = await page.evaluate(() => location.hash);
    await page.evaluate(() => (window.__notReloaded = true));
    check((await versionShown(page)) === "1.0.0-test.1", "version 1 runs");

    // Version 2 is deployed: offered, nothing reloads.
    host.serve(builds.v2);
    await deployed(page);
    const banner = page.locator('[data-update="ready"]');
    await banner.waitFor({ timeout: 30_000 });
    check(
      /Your project stays open/.test((await banner.textContent()) ?? ""),
      "the editor says the project stays open",
    );
    check(await page.evaluate(() => window.__notReloaded === true), "the editor was not reloaded");
    check((await page.evaluate(() => location.hash)) === project, "the project is still open");
    await bothThemes(page, "update-editor");

    // A second tab on the home screen: offered, but refused while the project is open here.
    const home = await openHome(context);
    await home.locator('[data-update="ready"]').waitFor({ timeout: 30_000 });
    await home.evaluate(() => (window.__notReloaded = true));
    await home.getByRole("button", { name: "Restart now" }).click();
    await until(home, () => /Another tab has a project open/.test(document.body.textContent ?? ""));
    await bothThemes(home, "update-home-refused");
    check(await home.evaluate(() => window.__notReloaded === true), "the home tab did not restart");
    check(await page.evaluate(() => window.__notReloaded === true), "the editor was not reloaded");
    await home.close();

    // The person restarts: the project opens again in version 2.
    await page.getByRole("button", { name: "Restart to update" }).click();
    await until(page, () => window.__notReloaded === undefined, undefined, { timeout: 30_000 });
    await page.getByRole("button", { name: "Home" }).waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => location.hash)) === project, "the project opened again");
    check((await versionShown(page)) === "1.0.0-test.2", "version 2 runs after the restart");
    check((await page.locator('[data-update="ready"]').count()) === 0, "no notice after updating");

    // Version 3 while the project is open, then back to the home screen: applied by itself.
    host.serve(builds.v3);
    await page.evaluate(() => (window.__notReloaded = true));
    await deployed(page);
    await page.locator('[data-update="ready"]').waitFor({ timeout: 30_000 });
    check(await page.evaluate(() => window.__notReloaded === true), "not reloaded for version 3");
    await page.getByRole("button", { name: "Home" }).click();
    await until(page, () => window.__notReloaded === undefined, undefined, { timeout: 30_000 });
    await page.getByRole("button", { name: "New project" }).waitFor({ timeout: 30_000 });
    check((await versionShown(page)) === "1.0.0-test.3", "version 3 runs on the home screen");
    await page.close();
    return "2 offered in the editor without a reload, refused from home while open, restarted by choice into the project; 3 applied on returning home";
  },

  async "report: the person reads the whole report, copies it or opens a prefilled issue; nothing is sent"({
    context,
    host,
    mirror,
    builds,
  }) {
    host.serve(builds.v1);
    const page = await openHome(context);
    const sentBefore = mirror.diagnostics.length;
    await page.evaluate(() =>
      setTimeout(() => {
        throw new Error('Cannot read "Holiday.mp4" at D:\\Media\\Holiday.mp4');
      }),
    );
    await page.getByRole("button", { name: "Report a problem" }).click();
    const dialog = page.getByRole("dialog", { name: "Report a problem" });
    await dialog.getByRole("textbox", { name: /What happened/ }).fill("The export stopped at 40%.");
    // The features measured in the background (the graphics processor's) arrive in the report.
    await until(
      page,
      () =>
        !/not known yet/.test(document.querySelector("[data-problem-report]")?.textContent ?? "x"),
    );
    const report = (await dialog.locator("[data-problem-report]").textContent()) ?? "";
    for (const words of [
      "The export stopped at 40%.",
      "Version: 1.0.0-test.1",
      "Browser features",
      "Projects in a disk folder:",
      "Cannot read <text> at <path>",
    ])
      check(report.includes(words), `the report has "${words}":\n${report}`);
    check(!report.includes("Holiday"), "the report leaves out the file name");
    await bothThemes(page, "report-problem");
    const opened = new Promise((resolve) => context.once("page", resolve));
    await context.route("https://github.com/**", (route) =>
      route.fulfill({ status: 200, body: "issue" }),
    );
    await dialog.getByRole("button", { name: "Open an issue on GitHub" }).click();
    const issue = await opened;
    await issue.waitForURL(/github\.com/);
    const address = new URL(issue.url());
    check(address.pathname.endsWith("/issues/new"), `the issue address: ${address.href}`);
    const body = address.searchParams.get("body") ?? "";
    check(
      body === report,
      `the issue is prefilled with the report as shown (${address.href.length} characters):\n--- body\n${body}\n--- shown\n${report}`,
    );
    await issue.close();
    await context.unroute("https://github.com/**");
    check(mirror.diagnostics.length === sentBefore, "nothing was sent to the diagnostics address");
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.close();
    return `report of ${report.split("\n").length} lines; issue prefilled; nothing sent`;
  },
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  const names = Object.keys(scenarios).filter((name) => !only || name.includes(only));
  log("building versions 1, 2 and 3 for /app/");
  const builds = {
    v1: build("v1", "1.0.0-test.1"),
    v2: build("v2", "1.0.0-test.2"),
    v3: build("v3", "1.0.0-test.3"),
  };
  const host = appHost();
  await host.start();
  const store = await storeHost();
  const font = readFileSync(
    join(
      builds.v1,
      "assets",
      readdirSync(join(builds.v1, "assets")).find((f) =>
        /^geist-latin-wght-normal.*\.woff2$/.test(f),
      ),
    ),
  );
  const mirror = await mirrorHost(font);
  const browser = await chromium.launch({ channel, headless: true });
  let failed = 0;
  try {
    for (const name of names) {
      // A fresh profile each: no service worker, cache or storage from the last scenario.
      const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      host.state.reports.length = 0;
      const started = Date.now();
      try {
        const summary = await scenarios[name]({ context, host, store, mirror, builds });
        log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s): ${summary}`);
      } catch (error) {
        failed++;
        log(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await host.stop();
    await store.stop();
    await mirror.stop();
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
