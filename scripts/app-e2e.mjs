// App quality checks in a real browser (S2.11):
// - accessibility on home, the editor (and its effects library, S3.4) and the export dialog: every control, image and dialog has
//   an accessible name (Chrome's own accessibility tree), no positive tabindex, every control is
//   reached with Tab and shows a focus ring when it is;
// - the first-run tour by keyboard: shown once, remembered, opened again from Help;
// - the performance HUD while playing, and preview quality 1/2 and 1/4 (export stays full size);
// - the error screen saves a copy of the project and reloads;
// - the M2 exit: several clips, picture-in-picture, a colour adjustment, music under speech and a
//   speed change, exported from the dialog, and the file decoded back (frames and duration);
// - Pack Studio (S3.6): a pack folder opened, hot reload on save, compile and validation errors
//   with their file and line while the last good version draws, the determinism check passing
//   and failing, a transition's ends, the frame time, and no revision or cached pack;
// - fonts (S4.2): fonts added from the picker (a local mirror on the next port up) and from a file
//   are saved in the project folder and load from it, byte for byte, in a fresh profile with the
//   network blocked, drawing the same canvas; a missing font is named and stood in for; the
//   picker scrolls the whole catalogue (frame times); with --network, ten families from Google;
// - the text editor (S4.3, S4.5): text added by key and button, its words, a font from the picker
//   saved into the project, size, a gradient, strokes, shadow, box, the size of a range selected
//   in the viewer's text editor, keys through the property
//   row, a preset and an in animation, each one undo step that undo takes back byte for byte;
// - interface scale (decision 0025): at 90 % and 150 % clips are hit where drawn, drags and a
//   viewer handle move by the pointer, canvases keep one backing pixel per device pixel, the
//   setting survives a reload, and the accessibility check passes at 150 %;
// - images (decision 0064): every format imported, shown, exported, reopened and relinked;
// - offline: a production build served by `vite preview`, loaded once, then with the network off
//   it reloads (still cross-origin isolated), every built file comes from the service worker, and
//   a project is created and edited and the edit survives another offline reload.
// Screenshots in dark and light go to test-results/app-e2e/.
//
//   pnpm test:app                    installed Edge
//   pnpm test:app --browser chrome   installed Chrome
//   pnpm test:app --browser firefox  Playwright's Firefox (webkit: Playwright's WebKit, not Safari)
//   pnpm test:app --only offline     scenarios whose name contains "offline"
//   PORT=5350 pnpm test:app          on another port (the fonts mirror takes PORT + 1)
//   pnpm test:app --only fonts --network   also the ten families fetched from Google

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright-core";
import { chooseTab, tabNames } from "./tabs.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
const PORT = Number(process.env.PORT ?? 5186);
const BASE = `http://localhost:${PORT}`;
const SECOND = 705_600_000;
const OUT = new URL("../test-results/app-e2e/", import.meta.url);
const out = (name) => fileURLToPath(new URL(name, OUT));
const root = new URL("..", import.meta.url);

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const up = () =>
  fetch(`${BASE}/`).then(
    () => true,
    () => false,
  );

/** Starts the dev server (`dev`) or `vite preview` of the build (`preview`). */
async function startServer(kind) {
  if (await up())
    throw new Error(
      `Port ${PORT} is already in use, probably by a server from an earlier run. Stop it and try again.`,
    );
  const command =
    kind === "dev"
      ? `pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`
      : `pnpm --filter @renderly/editor exec vite preview --port ${PORT} --strictPort`;
  const server = spawn(command, {
    detached: process.platform !== "win32",
    cwd: root,
    shell: true,
    stdio: "ignore",
  });
  const deadline = Date.now() + 60_000;
  const ready = kind === "dev" ? "/media-lab.html" : "/sw.js";
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}${ready}`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The ${kind} server did not start`);
}

let running = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(
    signal,
    () => void (running ? stop(running) : Promise.resolve()).then(() => process.exit(130)),
  );

/** Stops a server and everything it started, and waits until its port is free. */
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
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await up()))
    await new Promise((resolve) => setTimeout(resolve, 200));
}

/** The core package, as the dev server serves it: the checks work out what they expect with it. */
const CORE = `/@fs/${fileURLToPath(new URL("packages/core/src/index.ts", root)).replaceAll("\\", "/")}`;

/** Waits for `fn` to be true in the page, checking every 100 ms; says what it waited for. */
function until(target, fn, arg, options = {}) {
  return target.waitForFunction(fn, arg, { polling: 100, ...options }).catch((error) => {
    const condition = String(fn).replace(/\s+/g, " ").slice(0, 160);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} — waiting for: ${condition}`,
    );
  });
}

class Failure extends Error {}
const pageErrors = [];
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

/** Sets the theme and waits for its colour transitions to end, so a picture shows the theme. */
const setTheme = async (page, theme) => {
  await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
  await until(page, () =>
    document
      .getAnimations()
      .every((a) => !(a instanceof CSSTransition) || a.playState !== "running"),
  );
};

/** A screenshot of `target` in dark and in light. */
async function shots(page, target, name) {
  await setTheme(page, "dark");
  await target.screenshot({ path: out(`${name}-dark.png`) });
  await setTheme(page, "light");
  await target.screenshot({ path: out(`${name}-light.png`) });
  await setTheme(page, "dark");
}

/** The save picker writes into browser storage: outside/<window.saveAs or the suggested name>. */
function stubSavePicker() {
  window.showSaveFilePicker = async (options) => {
    window.pickerOptions = options;
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("outside", { create: true });
    return dir.getFileHandle(window.saveAs ?? options.suggestedName, { create: true });
  };
}

/**
 * Makes the page a browser without the File System Access pickers, handles from drops and
 * FileSystemObserver (R.3), and with `encoders: true` also without WebCodecs encoders on the page.
 * Runs before the app's code, after the save picker stub, which it removes again.
 */
function degrade({ encoders }) {
  delete window.showSaveFilePicker;
  delete window.showOpenFilePicker;
  delete window.showDirectoryPicker;
  delete window.FileSystemObserver;
  delete DataTransferItem.prototype.getAsFileSystemHandle;
  // The media lab makes the test clips with the encoders: only the app loses them.
  if (encoders && !location.pathname.includes("media-lab")) {
    delete window.VideoEncoder;
    delete window.AudioEncoder;
  }
}

function watch(page) {
  page.on("crash", () => log("page crashed:", page.url()));
  page.on("pageerror", (error) => {
    log("page error:", error.message);
    pageErrors.push(error.message);
  });
  return page;
}

async function openLab(context) {
  const page = watch(await context.newPage());
  await page.goto(`${BASE}/media-lab.html`);
  await until(page, () => window.labReadyAt !== undefined, null, { timeout: 60_000 });
  return page;
}

async function openEditor(context, folder, page = null) {
  page ??= watch(await context.newPage());
  await page.goto(`${BASE}/#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 20_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
  return page;
}

/** A project with the given test clips imported ([path, seconds, label, beeps]). */
async function projectWith(context, name, clips) {
  const lab = await openLab(context);
  const folder = await lab.evaluate(
    async ({ name, clips }) => {
      for (const [path, seconds, label, beeps] of clips)
        await mediaLab.makeClip(path, seconds, label, beeps);
      const folder = await mediaLab.createProject(name);
      await mediaLab.open(folder);
      await mediaLab.importOutside(clips.map(([path]) => path));
      await mediaLab.close();
      return folder;
    },
    { name, clips },
  );
  await lab.close();
  return folder;
}

/**
 * A folder on disk for automation (decision 0062). A headless browser cannot be given a disk
 * folder with leave to write (the prompt has no answer), so the page's folder picker gives one in
 * browser storage and this mirrors the two: everything but the browser's own disk handle is real,
 * the script's process and files included.
 */
async function automationFolder(page) {
  const path = mkdtempSync(join(tmpdir(), "renderly-automation-"));
  const channel = join(path, "renderly-automation");
  await page.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle("automation", { create: true });
  });
  let open = true;
  const sent = new Set();
  let before = new Map();
  const mirror = (async () => {
    while (open) {
      const requests = existsSync(join(channel, "requests"))
        ? readdirSync(join(channel, "requests")).filter((n) => !n.endsWith(".part") && !sent.has(n))
        : [];
      const given = requests.map((name) => {
        sent.add(name);
        return [name, readFileSync(join(channel, "requests", name), "utf8")];
      });
      const files = await page
        .evaluate(
          async ({ given, known }) => {
            const root = await (
              await navigator.storage.getDirectory()
            ).getDirectoryHandle("automation", { create: true });
            const dir = await root.getDirectoryHandle("renderly-automation").catch(() => null);
            if (!dir) return [];
            for (const [name, text] of given) {
              const to = await dir.getDirectoryHandle("requests", { create: true });
              const w = await (await to.getFileHandle(name, { create: true })).createWritable();
              await w.write(text);
              await w.close();
            }
            const found = [];
            const walk = async (at, prefix) => {
              for await (const entry of at.values()) {
                if (entry.name === "requests" || entry.name.endsWith(".crswap")) continue;
                if (entry.kind === "directory") {
                  await walk(entry, `${prefix}${entry.name}/`);
                  continue;
                }
                const file = await entry.getFile();
                const stamp = `${file.lastModified}:${file.size}`;
                const name = prefix + entry.name;
                let data = null;
                if (file.size > 0 && known[name] !== stamp) {
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  let text = "";
                  for (let i = 0; i < bytes.length; i += 0x8000)
                    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                  data = btoa(text);
                }
                found.push([name, stamp, data]);
              }
            };
            await walk(dir, "");
            return found;
          },
          { given, known: Object.fromEntries(before) },
        )
        .catch(() => null);
      if (files) {
        mkdirSync(join(channel, "requests"), { recursive: true });
        // Pictures before the replies that name them.
        for (const [name, , data] of files.sort((a, b) => a[0].localeCompare(b[0])))
          if (data !== null) {
            mkdirSync(join(channel, name, ".."), { recursive: true });
            writeFileSync(join(channel, name), Buffer.from(data, "base64"));
          }
        const now = new Map(files.map(([name, stamp]) => [name, stamp]));
        for (const name of before.keys())
          if (!now.has(name)) rmSync(join(channel, name), { force: true });
        before = now;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  })();
  return {
    path,
    /** Runs a script of this repository as its own process, given the folder; its output. */
    run: (script, ...args) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, path, ...args], { cwd: root });
        let text = "";
        let errors = "";
        child.stdout.on("data", (d) => (text += d));
        child.stderr.on("data", (d) => (errors += d));
        child.on("close", (code) => (code === 0 ? resolve(text) : reject(new Error(errors))));
      }),
    async until(condition, timeout = 15_000) {
      for (const end = Date.now() + timeout; !condition();) {
        if (Date.now() > end) throw new Error(`waited ${timeout} ms for ${condition}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close() {
      open = false;
      void mirror.then(() => rmSync(path, { recursive: true, force: true }));
    },
  };
}

/** Decodes outside/<path> in a media lab page. */
async function inspect(context, path) {
  const lab = await openLab(context);
  try {
    return await lab.evaluate((path) => mediaLab.inspectExport(path), path);
  } finally {
    await lab.close();
  }
}

// --- the accessibility check ---

/** The names of the inspector's tabs for the selection. */
const inspectorTabs = (page) => tabNames(page, "Inspector sections");

/** Shows the inspector's tab `name`. */
async function inspectorTab(page, name) {
  await page.getByRole("tablist", { name: "Inspector sections" }).waitFor({ timeout: 10000 });
  // The tab may come with the selection a moment later; it may sit behind "More".
  const deadline = Date.now() + 10000;
  while (!(await tabNames(page, "Inspector sections")).includes(name)) {
    if (Date.now() > deadline) throw new Error(`no inspector tab ${name}`);
    await page.waitForTimeout(100);
  }
  const tab = page
    .getByRole("tablist", { name: "Inspector sections" })
    .getByRole("tab", { name, exact: true });
  if ((await tab.count()) === 0 || (await tab.getAttribute("aria-selected")) !== "true")
    await chooseTab(page, "Inspector sections", name);
  await until(
    page,
    (name) =>
      [
        ...document.querySelectorAll(
          '[role="tablist"][aria-label="Inspector sections"] [role="tab"]',
        ),
      ]
        .find((t) => t.textContent === name)
        ?.getAttribute("aria-selected") === "true",
    name,
  );
}

/** Chooses the option labelled `label` of a design-system select (a combobox and its list). */
async function choose(page, field, label) {
  await field.click();
  await page
    .locator(`[id="${await field.getAttribute("aria-controls")}"]`)
    .getByRole("option", { name: label, exact: true })
    .click();
}

/**
 * Waits until the page draws frames again: two display frames in a row, each within 250 ms. On a
 * software GPU the viewer's work (a first text or caption draw compiling its shaders) can hold the
 * GPU process for seconds, and a screenshot waits behind it. The limit is the screenshot's own
 * 30 s on CI's two cores, and 10 s on a developer's machine (the longest wait here is about 3 s),
 * so `pnpm verify` fails a page held too long before CI does: a burst of composites held it 30 s
 * here, just inside the screenshot's limit, and past it on CI.
 */
async function framesFlow(page, timeout = process.env.CI ? 30_000 : 10_000) {
  const end = Date.now() + timeout;
  let fast = 0;
  while (fast < 2) {
    const started = Date.now();
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    fast = Date.now() - started < 250 ? fast + 1 : 0;
    if (fast < 2 && Date.now() > end)
      throw new Error(`the page drew no steady frames within ${timeout / 1000} s`);
  }
}

/** True when control `id` (data-a11y) looks different focused and unfocused, around its box. */
async function ringShows(page, id) {
  const box = await page.evaluate((id) => {
    const r = document.querySelector(`[data-a11y="${id}"]`).getBoundingClientRect();
    return { x: r.x - 4, y: r.y - 4, width: r.width + 8, height: r.height + 8 };
  }, id);
  const clip = {
    x: Math.max(0, box.x),
    y: Math.max(0, box.y),
    width: Math.max(1, box.width),
    height: Math.max(1, box.height),
  };
  await framesFlow(page);
  const focused = await page.screenshot({ clip, animations: "disabled" });
  await page.evaluate(() => document.activeElement?.blur());
  await framesFlow(page);
  const blurred = await page.screenshot({ clip, animations: "disabled" });
  await page.evaluate((id) => document.querySelector(`[data-a11y="${id}"]`)?.focus(), id);
  return !focused.equals(blurred);
}

/** Roles that must have an accessible name, as Chrome's accessibility tree reports them. */
const NAMED_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "listbox",
  "option",
  "image",
  "img",
  "dialog",
  "alertdialog",
  "meter",
  "progressbar",
]);

/**
 * Checks the page as it is (a modal dialog makes the rest inert, so with one open only the
 * dialog is checked). Returns a list of problems; empty means it passes.
 * Rules:
 * 1. every named role in the accessibility tree has a non-empty name;
 * 2. no positive tabindex; aria-labelledby and aria-describedby point at elements that exist;
 *    the page has a language and a title; every visible canvas, img and svg is named or hidden;
 * 3. every visible, enabled control is reached with Tab, and each one Tab reaches shows a focus
 *    ring (an outline or a box shadow that the unfocused control does not have).
 */
async function accessibility(page) {
  const problems = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  await cdp.send("DOM.enable");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  for (const node of nodes) {
    if (node.ignored) continue;
    const role = node.role?.value;
    if (!NAMED_ROLES.has(role)) continue;
    const name = String(node.name?.value ?? "").trim();
    if (name) continue;
    let what = role;
    if (node.backendDOMNodeId) {
      const { node: dom } = await cdp.send("DOM.describeNode", {
        backendNodeId: node.backendDOMNodeId,
      });
      const attrs = [];
      for (let i = 0; i < (dom.attributes ?? []).length; i += 2)
        attrs.push(`${dom.attributes[i]}="${dom.attributes[i + 1]}"`);
      what = `${role} <${dom.localName} ${attrs.join(" ")}>`;
    }
    problems.push(`no accessible name: ${what}`);
  }
  await cdp.detach();

  problems.push(
    ...(await page.evaluate(() => {
      const found = [];
      const describe = (el) =>
        `<${el.localName}${el.id ? `#${el.id}` : ""}${el.className && typeof el.className === "string" ? `.${el.className.trim().split(/\s+/).join(".")}` : ""}>`;
      const inert = (el) =>
        !!el.closest("[inert]") ||
        (document.querySelector("dialog[open]:modal") && !el.closest("dialog[open]"));
      if (!document.documentElement.lang) found.push("the page has no lang");
      if (!document.title.trim()) found.push("the page has no title");
      for (const el of document.querySelectorAll("[tabindex]"))
        if (el.tabIndex > 0) found.push(`positive tabindex ${el.tabIndex}: ${describe(el)}`);
      // Only what is showing: a closed dialog renders no title, and needs none.
      for (const el of document.querySelectorAll("[aria-labelledby], [aria-describedby]"))
        if (el.checkVisibility())
          for (const attr of ["aria-labelledby", "aria-describedby"])
            for (const id of (el.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean))
              if (!document.getElementById(id))
                found.push(`${attr} points at no #${id}: ${describe(el)}`);
      for (const el of document.querySelectorAll("canvas, img, svg")) {
        if (!el.checkVisibility() || el.closest("[aria-hidden='true']") || inert(el)) continue;
        if (el.localName === "svg" && el.closest("button, a, [role]")) continue; // an icon in a named control
        if (el.getAttribute("role") === "presentation" || el.getAttribute("role") === "none")
          continue;
        // alt="" marks a decorative picture (a thumbnail beside its name).
        const name =
          el.getAttribute("aria-label") ||
          el.hasAttribute("alt") ||
          el.getAttribute("aria-labelledby");
        if (!name) found.push(`unnamed ${el.localName}: ${describe(el)}`);
      }
      return found;
    })),
  );

  // Tab through: every control is reached and shows its focus.
  const total = await page.evaluate(() => {
    const controls = [
      ...document.querySelectorAll(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(
      (el) =>
        !el.disabled &&
        el.tabIndex >= 0 &&
        el.checkVisibility() &&
        !el.closest("[inert]") &&
        !(document.querySelector("dialog[open]:modal") && !el.closest("dialog[open]")),
    );
    controls.forEach((el, i) => el.setAttribute("data-a11y", String(i)));
    window.a11yControls = controls.length;
    return controls.length;
  });
  const reached = new Set();
  const noRing = new Map();
  const compared = new Set();
  for (let i = 0; i < total * 2 + 4; i++) {
    await page.keyboard.press("Tab");
    const step = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const ring =
        (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) ||
        (style.boxShadow !== "none" && style.boxShadow !== "");
      return {
        id: el.getAttribute("data-a11y"),
        ring,
        what: `${el.localName} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`,
      };
    });
    if (!step) continue;
    if (step.id !== null) reached.add(step.id);
    // No ring on the control itself: fields, sliders and cards draw theirs on a wrapper or a
    // part (the field's edge, the slider's thumb). Compare the picture focused and unfocused.
    if (!step.ring && step.id !== null && !compared.has(step.id)) {
      compared.add(step.id);
      if (!(await ringShows(page, step.id))) noRing.set(step.what, true);
    }
  }
  const missed = await page.evaluate(
    (reached) =>
      [...document.querySelectorAll("[data-a11y]")]
        .filter((el) => !reached.includes(el.getAttribute("data-a11y")) && el.checkVisibility())
        .map(
          (el) =>
            `${el.localName} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`,
        ),
    [...reached],
  );
  await page.evaluate(() =>
    document.querySelectorAll("[data-a11y]").forEach((el) => el.removeAttribute("data-a11y")),
  );
  for (const what of missed) problems.push(`not reached with Tab: ${what}`);
  for (const what of noRing.keys()) problems.push(`no visible focus: ${what}`);
  return { problems, controls: total };
}

// --- Fonts (S4.2) ---

/** `--network`: also run the fonts scenario that fetches ten families from Google (not in CI). */
const NETWORK = process.argv.includes("--network");
/** The local font mirror: the next port up, so a run stays inside its own port range. */
const MIRROR_PORT = PORT + 1;
const MIRROR = `http://localhost:${MIRROR_PORT}/fonts/`;
const FONTSOURCE = new URL("../packages/ui/node_modules/@fontsource-variable/", import.meta.url);
const GEIST_MONO_FILE = new URL("geist-mono/files/geist-mono-latin-wght-normal.woff2", FONTSOURCE);
/** The ten-family scenario: nine catalogue styles ([family, style, scripts]) and one local file. */
const TEN_FAMILIES = [
  ["Roboto", { weight: 400, italic: false }],
  ["Inter", { weight: 700, italic: false }, ["latin", "cyrillic", "greek"]],
  ["Merriweather", { weight: 400, italic: true }],
  ["Playfair Display", { weight: 400, italic: false }],
  ["Noto Sans Devanagari", { weight: 400, italic: false }],
  ["Noto Naskh Arabic", { weight: 400, italic: false }],
  ["Noto Sans Hebrew", { weight: 400, italic: false }],
  ["Noto Sans Thai", { weight: 400, italic: false }],
  ["Kosugi Maru", { weight: 400, italic: false }],
];

/**
 * The local mirror's files, laid out as the Renderly mirror is (`<slug>/<variant>.css` and
 * `<slug>/preview.css`, stylesheets in the catalogue servers' own form): Geist, made from the
 * fontsource copy the design system already installs, so nothing is fetched from outside.
 */
function buildMirror() {
  const files = new Map();
  const dir = new URL("geist/", FONTSOURCE);
  const rules = (italic) => {
    const css = readFileSync(new URL(italic ? "wght-italic.css" : "wght.css", dir), "utf8");
    const out = [];
    for (const [, name, range] of css.matchAll(
      /\/\* geist-([a-z-]+)-wght-(?:normal|italic) \*\/[\s\S]*?unicode-range: ([^;]+);/g,
    )) {
      const file = `geist/${name}-${italic ? "italic" : "normal"}.woff2`;
      files.set(
        file,
        readFileSync(
          new URL(`files/geist-${name}-wght-${italic ? "italic" : "normal"}.woff2`, dir),
        ),
      );
      out.push(
        `/* ${name} */\n@font-face {\n  font-family: 'Geist';\n  font-style: ${italic ? "italic" : "normal"};\n  font-weight: 100 900;\n  font-display: swap;\n  src: url(${MIRROR}${file}) format('woff2');\n  unicode-range: ${range};\n}\n`,
      );
    }
    return out;
  };
  const upright = rules(false);
  files.set("geist/variable.css", upright.join(""));
  files.set("geist/variable-italic.css", rules(true).join(""));
  files.set("geist/preview.css", upright.filter((r) => r.startsWith("/* latin */")).join(""));
  return files;
}

/** Serves the mirror's files (CORS and CORP, as a font server must for this page); logs requests. */
async function startMirror(files) {
  const { createServer } = await import("node:http");
  const requests = [];
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, MIRROR).pathname).replace(
      /^\/fonts\//,
      "",
    );
    requests.push(path);
    const body = files.get(path);
    const headers = {
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    };
    if (body === undefined) {
      response.writeHead(404, headers).end();
      return;
    }
    const type = path.endsWith(".css") ? "text/css" : "font/woff2";
    response.writeHead(200, { ...headers, "content-type": type }).end(body);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MIRROR_PORT, "localhost", resolve);
  });
  return {
    requests,
    // `close` alone waits for the browser's kept-alive connections, which stay open while the
    // page does (about ten minutes in Chrome); the mirror is done with them, so end them.
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Opens a project with the font source set (and the local mirror's address on the page). */
async function openWithFonts(context, folder, source) {
  const page = watch(await context.newPage());
  await page.addInitScript((source) => {
    const key = "renderly:fonts:v1";
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ version: 1, source, favourites: [], recent: [] }));
  }, source);
  await page.goto(`${BASE}/?font-mirror=${encodeURIComponent(MIRROR)}#/project/browser/${folder}`);
  await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
    timeout: 20_000,
  });
  await until(page, () => !window.renderlyTimeline["options"].readOnly(), null, {
    timeout: 10_000,
  });
  await until(page, () => window.renderlyFonts !== undefined);
  await page.evaluate(() => window.renderlyFonts.ready());
  // The viewer starts after the device is measured (decision 0022), so it can come after the rest.
  await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
  return page;
}

/**
 * Every project font file as loaded (where from, its SHA-256 against the recorded one) and a
 * canvas drawn with every face through `FontFace`: a row per file in its script, the picture's
 * SHA-256, and whether each row differs from the same text in the browser's fallback font.
 */
function fontSnapshot(page) {
  return page.evaluate(async () => {
    const SAMPLES = {
      latin: "Hamburgefonstiv 0123",
      "latin-ext": "ĄĘŁŃŚŹŻ őű",
      cyrillic: "Съешь же ещё",
      "cyrillic-ext": "Ґґ Ѣѣ Ѳѳ",
      greek: "Ξεσκεπάζω ψυχή",
      vietnamese: "Tiếng Việt ở đây",
      devanagari: "नमस्ते दुनिया",
      arabic: "مرحبا بالعالم",
      hebrew: "שלום עולם",
      thai: "สวัสดีชาวโลก",
      japanese: "こんにちは世界",
      all: "Hamburgefonstiv 0123",
    };
    const hex = async (bytes) =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const fonts = window.renderlyFonts;
    const faces = fonts["store"].project.fonts;
    const files = [];
    const rows = [];
    for (const face of faces) {
      const loaded = await fonts.files(face);
      for (const file of face.files) {
        const got = loaded.find((l) => l.file.hash === file.hash);
        files.push({
          face: face.family,
          subset: file.subset,
          file: file.file,
          from: got?.from ?? null,
          recorded: file.hash,
          hash: got ? `sha256-${await hex(got.bytes)}` : null,
          size: got?.bytes.length ?? 0,
        });
      }
      const name = await fonts.cssFamily(face);
      const subsets = [...new Set(face.files.map((f) => f.subset.replace(/-\d+$/, "")))];
      for (const subset of subsets)
        rows.push({ face, name, text: SAMPLES[subset] ?? SAMPLES.latin, subset });
    }
    await document.fonts.ready;
    const height = 44;
    const canvas = new OffscreenCanvas(900, Math.max(1, rows.length) * height);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    const drawRow = (row, family, y) => {
      g.font = `${row.face.italic ? "italic " : ""}${row.face.weight} 30px "${family}"`;
      g.fillStyle = "#000";
      g.textBaseline = "middle";
      g.fillText(row.text, 8, y + height / 2);
    };
    const rowPixels = (y) => g.getImageData(0, y, canvas.width, height).data;
    const differs = [];
    rows.forEach((row, i) => {
      const y = i * height;
      g.fillStyle = "#fff";
      g.fillRect(0, y, canvas.width, height);
      drawRow(row, "renderly-no-such-font", y);
      const fallback = rowPixels(y);
      g.fillStyle = "#fff";
      g.fillRect(0, y, canvas.width, height);
      drawRow(row, row.name, y);
      const drawn = rowPixels(y);
      let changed = 0;
      for (let p = 0; p < drawn.length; p += 4) if (drawn[p] !== fallback[p]) changed++;
      differs.push({ face: row.face.family, subset: row.subset, changed });
    });
    const picture = g.getImageData(0, 0, canvas.width, canvas.height).data;
    return {
      faces: faces.map((f) => ({ family: f.family, variable: Boolean(f.axes) })),
      files,
      rows: differs,
      canvas: await hex(picture),
    };
  });
}

/** The offline snapshot must equal the online one: the same files, bytes and picture. */
function compareSnapshots(online, offline) {
  check(
    offline.files.length === online.files.length,
    `offline ${offline.files.length} files, online ${online.files.length}`,
  );
  for (const file of online.files) {
    const away = offline.files.find((f) => f.file === file.file);
    check(away !== undefined, `offline, ${file.file} is not in the project`);
    check(away.from === "project", `offline, ${file.file} came from ${away.from}`);
    check(
      away.hash === file.hash && away.hash === file.recorded,
      `offline, ${file.file} has ${away.hash}, online ${file.hash}, recorded ${file.recorded}`,
    );
  }
  const plain = online.rows.filter((r) => r.changed === 0);
  check(
    plain.length === 0,
    `rows drawn in the fallback font: ${plain.map((r) => `${r.face} ${r.subset}`).join(", ")}`,
  );
  check(offline.canvas === online.canvas, "the canvas drawn offline differs from the online one");
}

/**
 * Base64 characters moved between the page and this script in one answer. A project with large
 * fonts is tens of MB; returned in one answer, Chrome sometimes never delivers it and the page
 * stops responding (about 1 run in 4 with the ten families' 52 MB), so files move in pieces.
 */
const PIECE = 4 * 1024 * 1024;

/** A project folder's files (base64 by path), read from browser storage. */
async function readFolder(page, folder) {
  const sizes = await page.evaluate(async (folder) => {
    const opfs = await navigator.storage.getDirectory();
    const projects = await opfs.getDirectoryHandle("projects");
    const out = {};
    const walk = async (dir, prefix) => {
      for await (const entry of dir.values()) {
        if (entry.kind === "directory") await walk(entry, `${prefix}${entry.name}/`);
        else {
          const file = await entry.getFile().catch(() => null);
          if (!file || entry.name.endsWith(".crswap")) continue;
          const bytes = new Uint8Array(await file.arrayBuffer());
          let text = "";
          for (let i = 0; i < bytes.length; i += 0x8000)
            text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          out[prefix + entry.name] = btoa(text);
        }
      }
    };
    await walk(await projects.getDirectoryHandle(folder), "");
    window.folderRead = out;
    return Object.fromEntries(Object.entries(out).map(([path, text]) => [path, text.length]));
  }, folder);
  const files = {};
  for (const [path, length] of Object.entries(sizes)) {
    const pieces = [];
    for (let at = 0; at < length; at += PIECE)
      pieces.push(
        await page.evaluate(
          ({ path, at, PIECE }) => window.folderRead[path].slice(at, at + PIECE),
          { path, at, PIECE },
        ),
      );
    files[path] = pieces.join("");
  }
  await page.evaluate(() => delete window.folderRead);
  return files;
}

/** Writes a project folder into another profile's browser storage. */
async function writeFolder(page, folder, files) {
  await page.evaluate(() => (window.folderWrite = {}));
  for (const [path, text] of Object.entries(files))
    for (let at = 0; at === 0 || at < text.length; at += PIECE)
      await page.evaluate(
        ({ path, piece }) => (window.folderWrite[path] = (window.folderWrite[path] ?? "") + piece),
        { path, piece: text.slice(at, at + PIECE) },
      );
  return page.evaluate(async (folder) => {
    const files = window.folderWrite;
    delete window.folderWrite;
    const opfs = await navigator.storage.getDirectory();
    const projects = await opfs.getDirectoryHandle("projects", { create: true });
    const root = await projects.getDirectoryHandle(folder, { create: true });
    for (const [path, base64] of Object.entries(files)) {
      const parts = path.split("/");
      let dir = root;
      for (const part of parts.slice(0, -1))
        dir = await dir.getDirectoryHandle(part, { create: true });
      const text = atob(base64);
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      const writable = await (
        await dir.getFileHandle(parts.at(-1), { create: true })
      ).createWritable();
      await writable.write(bytes);
      await writable.close();
    }
  }, folder);
}

/** A fresh profile: empty storage, and no network but the app's own server (blocked URLs kept). */
async function cleanProfile(context, blocked) {
  const fresh = await context.browser().newContext({ viewport: { width: 1600, height: 900 } });
  await fresh.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(BASE)) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  return fresh;
}

/** The preview's frame at `T` once a text has drawn (fonts arrive asynchronously): its hash. */
function settledTextFrame(page, T) {
  return page.evaluate(async (T) => {
    const hash = async (bytes) =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const lit = (bytes) => {
      let n = 0;
      for (let i = 0; i < bytes.length; i += 4) if (bytes[i] > 128) n++;
      return n;
    };
    const started = performance.now();
    let last = "";
    while (performance.now() - started < 30_000) {
      // The viewer's engine starts on its own; wait for it like everything else.
      if (!window.renderlyViewer) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      await window.renderlyViewer.settled();
      const bytes = await window.renderlyViewer.preview.readFrame(T);
      const h = await hash(bytes);
      if (lit(bytes) > 500 && h === last) {
        window.textFrame = bytes;
        return { hash: h, lit: lit(bytes), length: bytes.length };
      }
      last = h;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("the text never settled on the preview");
  }, T);
}

/** A WAV file's samples as planes of floats (16, 24 or 32-bit PCM, or 32-bit float). */
function readWav(bytes) {
  let at = 12;
  let format = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("ascii", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ")
      format = {
        code: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      };
    if (id === "data" && format) {
      const width = format.bits / 8;
      const frames = Math.floor(size / (width * format.channels));
      const planes = Array.from({ length: format.channels }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < format.channels; c++) {
          const o = body + (i * format.channels + c) * width;
          planes[c][i] =
            format.code === 3
              ? bytes.readFloatLE(o)
              : format.bits === 16
                ? bytes.readInt16LE(o) / 32768
                : format.bits === 24
                  ? bytes.readIntLE(o, 3) / 8388608
                  : bytes.readInt32LE(o) / 2147483648;
        }
      return { rate: format.rate, planes };
    }
    at = body + size + (size % 2);
  }
  throw new Error("not a WAV file with sound");
}

/**
 * Plays from `from` for `seconds` and keeps what the viewer shows, at most one picture a frame,
 * then rests on each of those frames and compares: the picture drawn live against the one played.
 * The frame is told by the picture itself, the nearest of the playhead's and its neighbours.
 */
const CAPTURE = async ({ from, seconds, every = 1 }) => {
  const link = window.renderlyViewer;
  const view = window.renderlyTimeline["options"].view;
  const { fps } = window.renderlyTimeline.sequence;
  const F = (705_600_000 * fps[1]) / fps[0];
  const canvas = document.querySelector(".viewer__canvas");
  const [w, h] = [canvas.width, canvas.height];
  const scratch = new OffscreenCanvas(w, h);
  const ctx = scratch.getContext("2d", { willReadFrequently: true });
  const grab = () => {
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const refresh = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const rest = async (k) => {
    view.set({ playhead: Math.round(k * F) });
    await link.settled();
    await link.preview.seek(Math.round(k * F));
    for (let i = 0; i < 4; i++) await refresh();
    return grab();
  };
  const difference = (a, b) => {
    let sum = 0;
    let max = 0;
    let far = 0;
    for (let i = 0; i < a.length; i += 4)
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[i + c] - b[i + c]);
        sum += d;
        if (d > max) max = d;
        if (d > 8) far++;
      }
    const n = (a.length / 4) * 3;
    return { mean: sum / n, max, far: far / n };
  };
  await rest(Math.round(from / F));
  await link.play();
  const taken = [];
  const started = performance.now();
  let last = -1;
  while (performance.now() - started < seconds * 1000 + 3000) {
    await refresh();
    const at = link.preview.readPlayhead().time;
    const k = Math.floor(at / F);
    if (at >= from + seconds * 705_600_000) break;
    if (!link.preview.readPlayhead().playing || k === last || k % every !== 0) continue;
    last = k;
    taken.push({ k, data: grab() });
  }
  const stats = link.stats;
  await link.pause();
  const frames = [];
  let shown = null;
  let best = null;
  for (const { k, data } of taken.filter((_, i) => i % Math.ceil(taken.length / 60) === 0)) {
    best = null;
    for (const at of [k, k - 1, k + 1, k - 2]) {
      if (at < 0) continue;
      const live = await rest(at);
      const d = { at, ...difference(data, live) };
      if (!best || d.mean < best.mean) best = { ...d, live, data };
      if (d.mean < 1.5) break;
    }
    frames.push([k, best.at - k, +best.mean.toFixed(3), best.max, +best.far.toFixed(5)]);
    if (k >= 30 && !shown) shown = best;
  }
  const png = async (data) => {
    ctx.putImageData(new ImageData(data, w, h), 0, 0);
    const blob = await scratch.convertToBlob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
  };
  return {
    frames,
    taken: taken.length,
    stats: { w, h, ranges: stats?.ranges, dropped: stats?.dropped },
    cached: await png((shown ?? best).data),
    live: await png((shown ?? best).live),
  };
};

/** A mono 16-bit WAV of `samples`. */
function writeWav(samples, rate) {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) =>
    bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2),
  );
  return bytes;
}

/** What undo has to bring back: the project without its revision. */
const projectBytes = (page) =>
  page.evaluate(() =>
    JSON.stringify({ ...window.renderlyTimeline["options"].store.project, revision: 0 }),
  );
const undoCount = (page) =>
  page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);

/** Waits until no toast is on screen (they would be in a screenshot). */
const settleToasts = (page) =>
  until(page, () => document.querySelectorAll(".r-toast").length === 0, null, { timeout: 15_000 });

/**
 * A project with a generated voice (phrases at known times, over hiss) on one audio track, 0.5 s
 * in and from 1 s into its file, and a tone as music on another (S8.3).
 */
async function soundToolsProject(context, name, { hiss }) {
  const { speechLike } = await import("../packages/audio/src/speech-signals.ts");
  const said = speechLike(
    16,
    [
      [2, 3.4],
      [4, 5.2],
      [8, 8.6],
      [10, 13],
    ],
    { rate: 44_100, seed: 12, hiss },
  );
  const wav = writeWav(said.samples, said.rate).toString("base64");
  const tone = writeWav(
    Float32Array.from(
      { length: 16 * 48_000 },
      (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / 48_000),
    ),
    48_000,
  ).toString("base64");
  const lab = await openLab(context);
  const folder = await lab.evaluate(
    async ({ name, files }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("outside", { create: true });
      for (const [file, data] of Object.entries(files)) {
        const out = await (await dir.getFileHandle(file, { create: true })).createWritable();
        await out.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
        await out.close();
      }
      const folder = await mediaLab.createProject(name);
      await mediaLab.open(folder);
      await mediaLab.importOutside(Object.keys(files));
      await mediaLab.close();
      return folder;
    },
    { name, files: { "voice.wav": wav, "music.wav": tone } },
  );
  await lab.close();
  const page = await openEditor(context, folder);
  await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
  const ids = await page.evaluate((s) => {
    const t = window.renderlyTimeline;
    const { store } = t["options"];
    const media = (name) => t["project"].media.find((m) => m.name === name).id;
    const ids = { voice: "c".repeat(16), music: "d".repeat(16) };
    for (const [type, payload] of [
      ["track.add", { sequence: t.sequence.id, id: "a".repeat(16), kind: "audio", name: "Voice" }],
      ["track.add", { sequence: t.sequence.id, id: "b".repeat(16), kind: "audio", name: "Music" }],
      [
        "clip.add",
        {
          track: "a".repeat(16),
          clips: [
            { id: ids.voice, media: media("voice.wav"), start: 0.5 * s, duration: 14 * s, in: s },
          ],
        },
      ],
      [
        "clip.add",
        {
          track: "b".repeat(16),
          clips: [{ id: ids.music, media: media("music.wav"), start: 0, duration: 16 * s }],
        },
      ],
    ]) {
      const result = store.dispatch({ type, payload });
      if (!result.ok) throw new Error(`${type}: ${result.error.message}`);
    }
    return ids;
  }, SECOND);
  await until(page, () =>
    window.renderlyExports.readable(window.renderlyTimeline["project"].media[0].id),
  );
  return { page, ...ids, phrases: said.phrases };
}

/**
 * A microphone that hears the app (S8.4): whatever the page sends to the speakers comes back from
 * getUserMedia after the delay `window.micDelay(inputSeconds)` sets: the output delay the browser
 * reports plus the microphone's own, which its track reports as its latency.
 */
function hearSpeakers() {
  const connect = AudioNode.prototype.connect;
  const loops = new WeakMap();
  let current = null;
  let input = 0;
  const loopOf = (context) => {
    let loop = loops.get(context);
    if (!loop) {
      loop = {
        context,
        delay: context.createDelay(2),
        out: context.createMediaStreamDestination(),
      };
      connect.call(loop.delay, loop.out);
      loops.set(context, loop);
    }
    return loop;
  };
  AudioNode.prototype.connect = function (target, ...rest) {
    if (target instanceof AudioDestinationNode) {
      current = loopOf(this.context);
      connect.call(this, current.delay);
    }
    return connect.call(this, target, ...rest);
  };
  window.micDelay = async (inputSeconds) => {
    input = inputSeconds;
    const { context, delay } = current;
    const seen = [];
    for (let i = 0; i < 40; i++) {
      const stamp = context.getOutputTimestamp();
      const heard = stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000;
      seen.push(context.currentTime - heard);
      await new Promise((r) => setTimeout(r, 20));
    }
    const output = seen.sort((a, b) => a - b)[20];
    delay.delayTime.value = output + inputSeconds;
    return output;
  };
  /** What handing sound through a MediaStream and back costs by itself, ms, for `n` new sources. */
  window.streamDelay = async (n) => {
    const { context } = current;
    const found = [];
    for (let i = 0; i < n; i++) {
      const out = context.createMediaStreamDestination();
      const source = context.createMediaStreamSource(out.stream);
      const merge = context.createChannelMerger(2);
      const take = context.createScriptProcessor(16384, 2, 1);
      const tone = context.createOscillator();
      tone.frequency.value = 1000;
      connect.call(source, merge, 0, 1);
      connect.call(tone, out);
      connect.call(tone, merge, 0, 0);
      connect.call(merge, take);
      connect.call(take, context.destination);
      await new Promise((r) => setTimeout(r, 300));
      const heard = new Promise((resolve) => {
        const first = [null, null];
        let base = 0;
        take.onaudioprocess = ({ inputBuffer }) => {
          for (const c of [0, 1])
            if (first[c] === null) {
              const at = inputBuffer.getChannelData(c).findIndex((v) => Math.abs(v) > 0.05);
              if (at >= 0) first[c] = base + at;
            }
          base += inputBuffer.length;
          if (first[0] !== null && first[1] !== null) resolve(first[1] - first[0]);
        };
      });
      tone.start();
      found.push(((await heard) / context.sampleRate) * 1000);
      tone.stop();
      take.disconnect();
      source.disconnect();
    }
    return found;
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const { stream } = current.out;
    const track = stream.getAudioTracks()[0].clone();
    const settings = track.getSettings.bind(track);
    track.getSettings = () => ({ ...settings(), latency: input });
    window.micTrack = track;
    return new MediaStream([track]);
  };
}

/** The project file on disk, and what is left of takes being recorded. */
const projectOnDisk = (page, folder) =>
  page.evaluate(async (folder) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
    const dir = await root.getDirectoryHandle(folder);
    const project = JSON.parse(
      await (await (await dir.getFileHandle("project.json")).getFile()).text(),
    );
    const media = await dir.getDirectoryHandle("media").catch(() => null);
    const takes = media && (await media.getDirectoryHandle(".takes").catch(() => null));
    const left = [];
    if (takes) for await (const name of takes.keys()) left.push(name);
    return { project, left };
  }, folder);

/** Where the sound of a landed take starts after silence, as times on the timeline, s. */
const takeOnsets = (page, clipId) =>
  page.evaluate(async (clipId) => {
    const t = window.renderlyTimeline;
    const clip = t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === clipId);
    const file = t["options"].status.get(clip.media).file;
    const view = new DataView(await file.arrayBuffer());
    const rate = view.getUint32(24, true);
    const frames = view.getUint32(40, true) / 3;
    const SECOND = 705_600_000;
    const onsets = [];
    let quiet = Infinity;
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      const at = 44 + i * 3;
      const v = Math.abs(((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 8_388_608);
      peak = Math.max(peak, v);
      if (v > 0.02) {
        if (quiet > rate * 0.2) onsets.push((clip.start - clip.in) / SECOND + i / rate);
        quiet = 0;
      } else quiet++;
    }
    return {
      onsets: onsets.filter((x) => x >= clip.start / SECOND),
      peak,
      seconds: frames / rate,
      start: clip.start / SECOND,
      duration: clip.duration / SECOND,
      name: file.name,
    };
  }, clipId);

const scenarios = {
  async "voice-over: a take recorded while the timeline plays lands where it was heard; one undo step; saved; past the end too"({
    context,
  }) {
    await context.addInitScript(hearSpeakers);
    const folder = await projectWith(context, "Voice", [["beeps.webm", 6, "beeps", true]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
    });
    await page.evaluate(() => window.renderlyViewer.settled());
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const state = (wanted, timeout = 15_000) =>
      until(page, (w) => window.renderlyVoiceOver.state === w, wanted, { timeout });

    // Nothing is asked of the microphone until the person turns it on.
    await page.getByRole("button", { name: "Record a voice-over", exact: true }).click();
    const bar = page.getByRole("region", { name: "Voice-over" });
    await bar.waitFor();
    check((await page.evaluate(() => window.micTrack)) === undefined, "asked before the person");
    await shots(page, page.locator(".timeline"), "voice-over-off");
    await bar.getByRole("button", { name: "Turn on the microphone" }).click();
    await state("ready");
    const own = await page.evaluate(() => window.streamDelay(6));
    const output = await page.evaluate(() => window.micDelay(0.04));
    await shots(page, page.locator(".timeline"), "voice-over-ready");

    // A take from 0.5 s, after the count-in.
    const before = await steps();
    await page.evaluate(
      (s) => window.renderlyTimeline["options"].view.set({ playhead: s * 0.5 }),
      SECOND,
    );
    const started = Date.now();
    await bar.getByRole("button", { name: "Start recording" }).click();
    await state("counting");
    const count = await page.locator(".viewer__count").textContent();
    check(/Recording starts in 3/.test(count), `the count-in says "${count}"`);
    await page.screenshot({ path: out("voice-over-counting.png") });
    await state("recording");
    const waited = Date.now() - started;
    check(waited >= 2900, `the 3 s count-in took ${waited} ms`);
    await until(
      page,
      (s) => window.renderlyTimeline["options"].view.get().playhead > 2 * s,
      SECOND,
    );
    await shots(page, page.locator(".editor"), "voice-over-recording");
    const during = await projectOnDisk(page, folder);
    check(during.left.length === 1, `${during.left.length} takes on disk while recording`);
    await until(
      page,
      (s) => window.renderlyTimeline["options"].view.get().playhead > 4.3 * s,
      SECOND,
      { timeout: 15_000 },
    );
    await bar.getByRole("button", { name: "Stop recording" }).click();
    await state("ready");
    check((await steps()) === before + 1, `the take is ${(await steps()) - before} undo steps`);
    const landed = () =>
      page.evaluate(() => window.renderlyTimeline["options"].view.get().selection[0]);
    const first = await landed();
    await until(
      page,
      (id) => {
        const t = window.renderlyTimeline;
        const clip = t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id);
        return t["options"].status.get(clip?.media)?.status === "online";
      },
      first,
    );
    const take = await takeOnsets(page, first);
    const measure = await page.evaluate(() => window.renderlyVoiceOver.lastMeasure);
    check(take.start === 0.5, `the take starts at ${take.start} s, not at the playhead, 0.5 s`);
    check(take.onsets.length >= 3, `heard ${take.onsets.length} beeps: ${take.onsets}`);
    const late = take.onsets.map((x) => (x - Math.round(x)) * 1000);
    const worst = Math.max(...late.map(Math.abs));
    log(
      `  beeps heard at ${take.onsets.map((x) => x.toFixed(4))}; off by ${late.map((x) => x.toFixed(2))} ms; output ${(output * 1000).toFixed(1)} ms; ${JSON.stringify(measure)}`,
    );
    check(worst < 1000 / 30, `the take is ${worst.toFixed(1)} ms off`);
    check(measure.lost === 0, `${measure.lost} samples lost`);
    const saved = await projectOnDisk(page, folder);
    check(
      saved.left.length === 0 && saved.project.media.length === 2,
      `after the take: ${saved.left.length} parts folders, ${saved.project.media.length} media`,
    );
    await shots(page, page.locator(".editor"), "voice-over-landed");

    // A second take that runs past the end of everything, ended with Pause.
    await page.evaluate((s) => {
      window.renderlyVoiceOver.setSettings({ countIn: 0 });
      window.renderlyTimeline["options"].view.set({ playhead: 5.5 * s });
    }, SECOND);
    await bar.getByRole("button", { name: "Start recording" }).click();
    await state("recording");
    await until(
      page,
      (s) => window.renderlyTimeline["options"].view.get().playhead > 8 * s,
      SECOND,
      { timeout: 15_000 },
    );
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await state("ready");
    const second = await landed();
    const past = await page.evaluate((id) => {
      const t = window.renderlyTimeline;
      const c = t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id);
      return { start: c.start, end: c.start + c.duration, tracks: t.sequence.tracks.length };
    }, second);
    check(second !== first && past.start === 5.5 * SECOND, "the second take is not at 5.5 s");
    check(past.end > 8 * SECOND, `the take ends at ${past.end / SECOND} s, before the stop`);
    check(past.tracks === 2, `${past.tracks} tracks: the second take got one of its own`);

    // Playback ends with the sequence again, and undo takes a take away in one step.
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    check((await steps()) === before + 1, "undo did not take back one take");
    await bar.getByRole("button", { name: "Close voice-over" }).click();
    await until(page, () => window.micTrack.readyState === "ended");
    return `takes off by ${late.map((x) => x.toFixed(1)).join(", ")} ms (output ${(output * 1000).toFixed(0)} ms + input 40 ms simulated; a stream handed through and back adds ${own.map((x) => x.toFixed(1)).join(", ")} ms by itself)`;
  },

  async "voice-over trouble: refused, no microphone, unplugged, the tab killed: plain words, and what was recorded is kept"({
    context,
  }) {
    const folder = await projectWith(context, "Trouble", [["beeps.webm", 4, "beeps", true]]);
    let page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      window.realMicrophone = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    });
    await page.evaluate(() => window.renderlyViewer.settled());
    await page.getByRole("button", { name: "Record a voice-over", exact: true }).click();
    const bar = page.getByRole("region", { name: "Voice-over" });
    const turnOn = bar.getByRole("button", { name: "Turn on the microphone" });
    for (const [name, words] of [
      ["NotAllowedError", /did not allow the microphone/],
      ["NotFoundError", /No microphone was found/],
      ["NotReadableError", /Another program may be using it/],
    ]) {
      await page.evaluate((name) => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("test", name));
      }, name);
      await turnOn.click();
      const alert = bar.getByRole("alert").filter({ hasText: words });
      await alert.waitFor({ timeout: 5000 });
      if (name === "NotAllowedError")
        await shots(page, page.locator(".timeline"), "voice-over-refused");
    }

    // Chrome's fake microphone (it beeps): a real getUserMedia, device list and level.
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async (c) =>
        (window.micStream = await window.realMicrophone(c));
      window.renderlyVoiceOver.setSettings({ countIn: 0 });
    });
    await turnOn.click();
    const state = (page, wanted) =>
      until(page, (w) => window.renderlyVoiceOver.state === w, wanted, { timeout: 15_000 });
    await state(page, "ready");
    const devices = await page.evaluate(() => window.renderlyVoiceOver.devices.map((d) => d.label));
    check(devices.length >= 2, `devices: ${devices}`);
    const processing = await page.evaluate(() => {
      const s = window.micStream.getAudioTracks()[0].getSettings();
      return [s.echoCancellation, s.noiseSuppression, s.autoGainControl];
    });
    check(
      processing.every((x) => !x),
      `the browser processes the voice: ${processing}`,
    );

    // Unplugged while recording: the take up to there is kept, and the bar says what happened.
    const played = (page, seconds) =>
      until(
        page,
        (t) => window.renderlyTimeline["options"].view.get().playhead > t,
        seconds * SECOND,
        { timeout: 20_000 },
      );
    const record = async (page, at) => {
      await page.evaluate(
        (at) => window.renderlyTimeline["options"].view.set({ playhead: at }),
        at,
      );
      await page.getByRole("button", { name: "Start recording" }).click();
      await state(page, "recording");
    };
    await record(page, SECOND);
    await played(page, 3);
    await page.evaluate(() =>
      window.micStream.getAudioTracks()[0].dispatchEvent(new Event("ended")),
    );
    await state(page, "off");
    await bar.getByRole("alert").filter({ hasText: "was disconnected" }).waitFor();
    const kept = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const c = t.sequence.tracks
        .flatMap((x) => x.clips)
        .find((c) => t["project"].media.find((m) => m.id === c.media)?.name === "Voice-over 1.wav");
      return c && { start: c.start, duration: c.duration };
    });
    check(
      kept?.start === SECOND && kept.duration > 1.8 * SECOND,
      `what was recorded before the unplug: ${JSON.stringify(kept)}`,
    );

    // The tab killed while recording: the take is put back when the project opens again.
    await turnOn.click();
    await state(page, "ready");
    await record(page, 10 * SECOND);
    await played(page, 15.5);
    const crashed = page.waitForEvent("crash");
    const cdp = await context.newCDPSession(page);
    void cdp.send("Page.crash").catch(() => undefined); // never answers: the renderer is gone
    await crashed;
    await page.close();
    page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 3, null, {
      timeout: 15_000,
    });
    const back = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const item = t["project"].media.find((m) => m.name === "Voice-over 2.wav");
      const c = t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.media === item?.id);
      return c && { start: c.start, duration: c.duration, steps: t["options"].store.undoLabels };
    });
    check(back?.start === 10 * SECOND, `the take came back as ${JSON.stringify(back)}`);
    check(
      back.duration > 3 * SECOND && back.duration <= 5.6 * SECOND,
      `${back.duration / SECOND} s of the 5.5 s came back`,
    );
    await page.getByText("A voice-over take that was cut short").waitFor({ timeout: 5000 });
    await until(page, () => window.renderlyTimeline["options"].store.undoLabels.length === 1);
    let after;
    for (let i = 0; i < 50 && (after = await projectOnDisk(page, folder)).left.length > 0; i++)
      await page.waitForTimeout(100);
    check(after.left.length === 0, "the parts were left behind");
    return `${(kept.duration / SECOND).toFixed(2)} s kept of about 2 s before the unplug; ${(back.duration / SECOND).toFixed(2)} s of about 5.5 s after the kill; microphones: ${devices.join(", ")}`;
  },

  async "beats: marked within a frame of the known beats, in one undo step; they follow a trim and a speed change; the second time comes from the cache"({
    context,
  }) {
    const { BEAT_SIGNALS } = await import("../packages/audio/src/beat-signals.ts");
    const signal = BEAT_SIGNALS["drums 128"]({ seconds: 30, rate: 44_100 });
    const wav = writeWav(signal.samples, signal.rate).toString("base64");
    const lab = await openLab(context);
    const folder = await lab.evaluate(async (wav) => {
      await mediaLab.makeClip("tone.webm", 4, "tone", false);
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("outside", { create: true });
      const file = await (await dir.getFileHandle("song.wav", { create: true })).createWritable();
      await file.write(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)));
      await file.close();
      const folder = await mediaLab.createProject("Beats");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["tone.webm", "song.wav"]);
      await mediaLab.close();
      return folder;
    }, wav);
    await lab.close();
    let page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
    const clip = await page.evaluate((s) => {
      const t = window.renderlyTimeline;
      const { store, view } = t["options"];
      const media = (name) => t["project"].media.find((m) => m.name === name);
      t.addMedia(media("tone.webm"), 0, null);
      const track = crypto.randomUUID && "a".repeat(16);
      const clip = "b".repeat(16);
      for (const [type, payload] of [
        ["track.add", { sequence: t.sequence.id, id: track, kind: "audio" }],
        [
          "clip.add",
          {
            track,
            clips: [
              { id: clip, media: media("song.wav").id, start: s, duration: 20 * s, in: 2 * s },
            ],
          },
        ],
      ]) {
        const result = store.dispatch({ type, payload });
        if (!result.ok) throw new Error(result.error.message);
      }
      view.set({ selection: [clip] });
      return clip;
    }, SECOND);
    await until(page, () => window.renderlyBeats.targets().length === 1);
    const markers = (page) =>
      page.evaluate((id) => {
        const t = window.renderlyTimeline;
        const c = t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id);
        return {
          start: c.start,
          in: c.in,
          duration: c.duration,
          speed: c.speed,
          t: (c.markers ?? []).map((m) => m.t),
        };
      }, clip);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const before = await steps();
    const button = (page) =>
      page.getByRole("button", { name: "Mark the beats of the selected clips", exact: true });
    const started = Date.now();
    await button(page).click();
    await until(
      page,
      () =>
        window.renderlyBeats.busy === false &&
        window.renderlyTimeline.sequence.tracks.some((t) => t.clips.some((c) => c.markers?.length)),
      null,
      { timeout: 30_000 },
    );
    const first = Date.now() - started;
    check((await steps()) === before + 1, "marking beats is not one undo step");
    const marked = await markers(page);
    const wanted = signal.beats.filter((b) => b >= 2 && b < 22);
    const found = marked.t.map((x) => x / SECOND);
    const misses = wanted.filter((b) => !found.some((f) => Math.abs(f - b) <= 1 / 30));
    const extra = found.filter((f) => !wanted.some((b) => Math.abs(f - b) <= 1 / 30));
    const errors = wanted.map((b) => Math.min(...found.map((f) => Math.abs(f - b))) * 1000);
    check(misses.length === 0, `beats missed at ${misses}`);
    check(extra.length === 0, `markers where no beat is: ${extra}`);
    await shots(page, page.locator(".timeline"), "beats-marked");
    const message = await page.locator(".r-toast").allTextContents();

    // Twice the speed and a trim: the marks stay on the same sound.
    const onTimeline = await page.evaluate(
      ({ id, s }) => {
        const t = window.renderlyTimeline;
        const { store } = t["options"];
        for (const command of [
          { type: "clip.speed", payload: { clips: [id], speed: 2 } },
          { type: "clip.trim", payload: { clips: [id], edge: "start", delta: 3 * s } },
        ]) {
          const r = store.dispatch(command);
          if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
        }
        return t["options"].store.undoLabels.length;
      },
      { id: clip, s: SECOND },
    );
    check(onTimeline === before + 3, "the edits were not two steps");
    const moved = await markers(page);
    check(
      JSON.stringify(moved.t) === JSON.stringify(marked.t),
      "an edit moved the marks in the sound",
    );
    check(moved.in === 8 * SECOND, `the trimmed clip starts at ${moved.in / SECOND} s of the song`);

    // Undone and marked again: from the cache, with the same marks, without another job.
    await page.evaluate(() => {
      const { store } = window.renderlyTimeline["options"];
      for (let i = 0; i < 3; i++) store.undo();
    });
    check((await markers(page)).t.length === 0, "undo left beat markers");
    const jobs = () =>
      page.evaluate(
        () => window.renderlyExports.jobs.list().filter((j) => j.kind === "beats").length,
      );
    const ran = await jobs();
    check(ran === 1, `${ran} beats jobs after one detection`);
    const again = async (page) =>
      page.evaluate(async () => {
        const t0 = performance.now();
        const result = await window.renderlyBeats.mark();
        return { ms: performance.now() - t0, result };
      });
    const second = await again(page);
    check(second.result.ok && (await jobs()) === 1, "the second detection ran again");
    check(JSON.stringify((await markers(page)).t) === JSON.stringify(marked.t), "the marks differ");
    // And after the project is opened again: the cache is on disk.
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    await page.waitForTimeout(0);
    await page.goto("about:blank");
    page = await openEditor(context, folder, page);
    await page.evaluate(
      (id) => window.renderlyTimeline["options"].view.set({ selection: [id] }),
      clip,
    );
    await until(page, () => window.renderlyBeats.targets().length === 1);
    const reopened = await again(page);
    check(
      reopened.result.ok &&
        (await page.evaluate(
          () => window.renderlyExports.jobs.list().filter((j) => j.kind === "beats").length,
        )) === 0,
      "the reopened project looked for the beats again",
    );
    check(
      JSON.stringify((await markers(page)).t) === JSON.stringify(marked.t),
      "the marks differ after reopening",
    );
    // A cancel from the jobs list ends it, with nothing kept and nothing said.
    const cancelled = await page.evaluate(async () => {
      const t = window.renderlyTimeline;
      const item = t["project"].media.find((m) => m.name === "tone.webm");
      const { jobs } = window.renderlyExports;
      const looking = window.renderlyBeats.analyse(item.id);
      while (!jobs.list().some((j) => j.kind === "beats"))
        await new Promise((r) => setTimeout(r, 1));
      jobs.cancel(jobs.list().find((j) => j.kind === "beats").id);
      const first = await looking;
      const second = await window.renderlyBeats.analyse(item.id);
      return { first, second, jobs: jobs.list().filter((j) => j.kind === "beats").length };
    });
    check(
      cancelled.first.reason === "cancelled" && cancelled.second.ok && cancelled.jobs === 2,
      `a cancelled detection: ${JSON.stringify(cancelled).slice(0, 300)}`,
    );
    return `${wanted.length} beats, 0 missed, 0 extra, mean ${(errors.reduce((a, b) => a + b, 0) / errors.length).toFixed(2)} ms, worst ${Math.max(...errors).toFixed(2)} ms off; found in ${first} ms, again in ${second.ms.toFixed(1)} ms, after reopening ${reopened.ms.toFixed(1)} ms; said ${JSON.stringify(message)}`;
  },

  async "prerender: a rendered range plays in place of live drawing, frame for frame; edits, undo, export and broken files"({
    context,
  }) {
    const lab = await openLab(context);
    const folder = await lab.evaluate(async () => {
      // MP4: its frame times are exact, so a frame at rest is the frame that played.
      await mediaLab.makeLongGop("cards.mp4", {
        seconds: 10,
        width: 1920,
        height: 1080,
        fps: 30,
        gop: 1,
      });
      const folder = await mediaLab.createProject("Prerender");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["cards.mp4"]);
      await mediaLab.close();
      return folder;
    });
    await lab.close();
    let page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    // Ten seconds of footage under a graded, turned copy of itself and a text: five ranges.
    const ids = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const run = (type, payload) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) throw new Error(result.error.message);
      };
      t.addMedia(t["project"].media[0], 0, null);
      const [track, top] = ["v100000000000000", "v200000000000000"];
      run("track.add", { sequence: t.sequence.id, id: track, kind: "video" });
      const base = t.sequence.tracks.flatMap((x) => x.clips)[0];
      run("clip.add", {
        track,
        clips: [{ id: top, media: base.media, start: 0, duration: base.duration }],
      });
      const set = (component, field, value) =>
        run("component.setMany", { clips: [top], component, field, value });
      set("transform", "scale", [0.5, 0.5]);
      set("transform", "rotation", 12);
      set("transform", "position", [0.15, 0.1]);
      set("adjust", "contrast", 0.4);
      set("adjust", "saturation", 0.3);
      return { base: base.id, top };
    });
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyViewer.settled());
    const S = SECOND;
    const marks = () =>
      page.evaluate(
        (S) =>
          window.renderlyPrerender
            .marks()
            .map(({ start, end, state }) => [
              state,
              +(start / S).toFixed(3),
              +(end / S).toFixed(3),
            ]),
        S,
      );
    const idle = () => page.evaluate(() => window.renderlyPrerender.idle());
    const jobs = () =>
      page.evaluate(() =>
        window.renderlyExports.jobs
          .list()
          .filter((j) => j.kind === "prerender")
          .map((j) => ({ state: j.state, result: j.result })),
      );
    const expectMarks = async (wanted, what) => {
      let found;
      for (const limit = Date.now() + 5000; ;) {
        await idle();
        found = JSON.stringify(await marks());
        if (found === JSON.stringify(wanted) || Date.now() > limit) break;
        await page.waitForTimeout(50);
      }
      check(found === JSON.stringify(wanted), `${what}: ${found}`);
    };
    const reopen = async (target = null) => {
      page = await openEditor(context, folder, target);
      await until(page, () => window.renderlyViewer.updates > 0);
      await page.evaluate(() => window.renderlyViewer.settled());
      await page.evaluate(async () => {
        while (!window.renderlyPrerender) await new Promise((r) => setTimeout(r, 20));
      });
      await idle();
    };
    await expectMarks([], "marks before anything was rendered");

    // "Render the selection" from the timeline's menu, for the marked first four seconds.
    await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      const { store, view } = t["options"];
      store.dispatch({
        type: "sequence.mark",
        payload: { sequence: t.sequence.id, in: 0, out: 4 * S },
      });
      view.set({ selection: [] });
    }, S);
    const menu = page.getByRole("button", { name: "Rendered parts" });
    await menu.click();
    await page.getByRole("menuitem", { name: "Render the selection for playback" }).click();
    await page.getByText("Rendering 2 parts").waitFor({ timeout: 5000 });
    await expectMarks([["cached", 0, 4]], "marks after rendering four seconds");

    // Played: the rendered parts, then live drawing, every picture the one drawn at rest.
    const seen = await page.evaluate(CAPTURE, { from: 0, seconds: 5 });
    const inside = seen.frames.filter(([k, off]) => k + off > 0 && k + off < 120);
    const beyond = seen.frames.filter(([k, off]) => k + off >= 121);
    const worst = Math.max(...inside.map(([, , mean]) => mean));
    const far = Math.max(...inside.map(([, , , , far]) => far));
    log(`  ${JSON.stringify(seen.stats.ranges)} ${inside.length} + ${beyond.length} pictures`);
    check(
      seen.stats.ranges.entered === 2 && seen.stats.ranges.presented >= 115,
      `the rendered parts were not played: ${JSON.stringify(seen.stats)}`,
    );
    check(seen.stats.ranges.dropped === 0, `${seen.stats.ranges.dropped} rendered frames dropped`);
    // The picture is the playhead's frame, or the one before it where the page read it just ahead
    // of the screen, exactly as while drawing live.
    check(
      inside.length >= 30 && inside.every(([, off]) => off === 0 || off === -1),
      `a rendered part showed another frame: ${JSON.stringify(inside)}`,
    );
    check(
      worst < 0.6 && far < 0.01,
      `rendered pictures are ${worst} steps off, ${far} of them far`,
    );
    check(
      beyond.length >= 5 && beyond.every(([, , mean]) => mean < 0.01),
      `live drawing after a rendered part differs: ${JSON.stringify(beyond)}`,
    );

    // Only the moving picture: at rest, while scrubbing, for scopes and for the eyedropper the
    // frame is drawn live.
    const showing = (wanted) =>
      until(page, (w) => window.renderlyViewer.stats?.ranges.showing === w, wanted, {
        timeout: 5000,
      });
    const playFrom = (t) =>
      page.evaluate(async (t) => {
        window.renderlyTimeline["options"].view.set({ playhead: t });
        await window.renderlyViewer.preview.seek(t);
        await window.renderlyViewer.play();
      }, t);
    await playFrom(0);
    await showing(true);
    const rested = await page.evaluate(async () => {
      const link = window.renderlyViewer;
      const canvas = document.querySelector(".viewer__canvas");
      const grab = async () => {
        for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
        const c = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
        c.drawImage(canvas, 0, 0);
        return c.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      await link.pause();
      const t = window.renderlyTimeline["options"].view.get().playhead;
      // The exact frame is decoded first; until then the part's own picture stays.
      const first = await grab();
      let paused = first;
      const limit = performance.now() + 5000;
      while (paused.every((v, i) => v === first[i]) && performance.now() < limit)
        paused = await grab();
      await link.preview.seek(0);
      await link.preview.seek(t);
      const sought = await grab();
      return paused.reduce((n, v, i) => n + (v !== sought[i] ? 1 : 0), 0);
    });
    check(rested === 0, `${rested} bytes of the paused picture are not the live one`);
    await playFrom(0);
    await showing(true);
    await page.evaluate(() => window.renderlyActions.run("layout.scopes"));
    await showing(false);
    await page.evaluate(() => window.renderlyActions.run("layout.scopes"));
    await page.evaluate(() => window.renderlyViewer.pause());
    await playFrom(0);
    await showing(true);
    const picked = await page.evaluate(
      (clip) => window.renderlyViewer.pickKeyColour(clip, 0.06, 0.9),
      ids.base,
    );
    check(picked.ok, `the eyedropper found no colour: ${JSON.stringify(picked)}`);
    await page.evaluate(() => window.renderlyViewer.pause());

    // All of it; then an edit inside one part makes that one old and no other, undo brings it back.
    const renderAll = async () => {
      await page.evaluate(() => window.renderlyPrerender.render(0, 1e12));
      await idle();
    };
    await renderAll();
    await expectMarks([["cached", 0, 10]], "marks with everything rendered");
    const before = (await jobs()).length;
    await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      const result = t["options"].store.dispatch({
        type: "text.add",
        payload: {
          track: t.sequence.tracks.find((x) => x.kind === "text").id,
          id: "t100000000000000",
          start: 6.5 * S,
          duration: S,
          content: "Only here",
        },
      });
      if (!result.ok) throw new Error(result.error.message);
    }, S);
    await expectMarks(
      [
        ["cached", 0, 6],
        ["cached", 8, 10],
      ],
      "marks after an edit between 6.5 and 7.5 s",
    );
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    await expectMarks([["cached", 0, 10]], "marks after undoing it");
    check((await jobs()).length === before, "undoing an edit rendered something again");

    // Exports: the same file with everything rendered and with nothing.
    const exportTo = (name) =>
      page.evaluate(async (name) => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("outside", { create: true });
        const handle = await dir.getFileHandle(name, { create: true });
        const result = await window.renderlyExports.start(
          {
            kind: "video",
            preset: "hd",
            container: "mp4",
            videoCodec: "avc",
            size: 720,
            rate: "sequence",
            quality: "high",
            videoMbps: 8,
            audioCodec: "aac",
            audioKbps: 192,
            audioFormat: "wav",
            gifWidth: 480,
            gifFps: 15,
            captions: "burn",
            sidecar: "none",
          },
          null,
          handle,
        ).done;
        if (!result.ok) throw new Error(JSON.stringify(result));
        const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
        // The creation and modification times every MP4 export stamps (mvhd, tkhd, mdhd).
        const tag = (i, t) => [...t].every((c, k) => bytes[i + k] === c.charCodeAt(0));
        for (let i = 4; i < bytes.length - 24; i++)
          if (tag(i, "mvhd") || tag(i, "tkhd") || tag(i, "mdhd"))
            bytes.fill(0, i + 8, i + (bytes[i + 4] === 1 ? 24 : 16));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        return `${bytes.length} ${[...digest].map((b) => b.toString(16)).join("")}`;
      }, name);
    const withRendered = await exportTo("with.mp4");

    // The line on the ruler says it in words; pictures of it for the record.
    const ruler = await page.evaluate(() => {
      const box = window.renderlyTimeline.canvas.getBoundingClientRect();
      return { x: box.x, y: box.y };
    });
    await page.mouse.move(ruler.x + 60, ruler.y + 8);
    await until(page, () => window.renderlyTimeline.canvas.title.startsWith("Rendered:"));

    // Broken files. One cut short is not whole: deleted, and drawn live. One damaged inside fails
    // while it plays: dropped, and the play goes on live.
    const damage = (how) =>
      page.evaluate(
        async ({ folder, how }) => {
          const key = window.renderlyPrerender.ranges().ranges[how === "cut" ? 1 : 0].key;
          let dir = await navigator.storage.getDirectory();
          for (const part of ["projects", folder, "cache", "prerender"])
            dir = await dir.getDirectoryHandle(part);
          const handle = await dir.getFileHandle(`${key}.mp4`);
          const size = (await handle.getFile()).size;
          const writable = await handle.createWritable({ keepExistingData: true });
          if (how === "cut") await writable.truncate(Math.floor(size / 2));
          else
            await writable.write({ type: "write", position: 0, data: new Uint8Array(size - 16) });
          await writable.close();
          return key;
        },
        { folder, how },
      );
    await damage("cut");
    await damage("inside");
    await page.close();
    await reopen();
    await expectMarks(
      [
        ["cached", 0, 2],
        ["cached", 4, 10],
      ],
      "marks after a file was cut short",
    );
    await playFrom(0);
    await until(page, (S) => window.renderlyViewer.preview.readPlayhead().time > 1.5 * S, S, {
      timeout: 15_000,
    });
    await page.evaluate(() => window.renderlyViewer.pause());
    await expectMarks([["cached", 4, 10]], "marks after a damaged file was played");
    const wrong = await page.evaluate(() =>
      [...document.querySelectorAll(".r-toast--danger")].map((x) => x.textContent),
    );
    check(wrong.length === 0, `a broken rendered file showed ${JSON.stringify(wrong)}`);

    // Deleted from the menu, the export is the same; then the tab is killed while rendering.
    await page.evaluate(() => window.renderlyActions.run("prerender.clear"));
    await expectMarks([], "marks after deleting the rendered parts");
    const without = await exportTo("without.mp4");
    check(withRendered === without, `exports differ: ${withRendered} and ${without}`);
    await page.evaluate(() => void window.renderlyPrerender.render(0, 1e12));
    await until(page, () => window.renderlyPrerender.marks().some((m) => m.state === "cached"));
    const cdp = await context.newCDPSession(page);
    const died = page.waitForEvent("crash", { timeout: 10_000 });
    cdp.send("Page.crash").catch(() => undefined);
    await died;
    await reopen(watch(await context.newPage()));
    const left = await marks();
    check(
      left.length > 0 && left.every(([state]) => state === "cached"),
      `marks after the tab was killed: ${JSON.stringify(left)}`,
    );
    const whole = await page.evaluate(CAPTURE, { from: 0, seconds: 3 });
    check(
      whole.frames.every(([, off, mean]) => (off === 0 || off === -1) && mean < 0.6),
      `pictures after the tab was killed: ${JSON.stringify(whole.frames)}`,
    );

    // The limit: no more than it is kept, what is on the timeline now last to go, and said.
    await renderAll();
    await expectMarks([["cached", 0, 10]], "marks with everything rendered again");
    const kept = await page.evaluate(async () => {
      const p = window.renderlyPrerender;
      const used = (await p.usage()).bytes;
      p["store"]["options"].limitBytes = Math.round(used * 1.1);
      const t = window.renderlyTimeline;
      t["options"].store.dispatch({
        type: "component.setMany",
        payload: {
          clips: ["v200000000000000"],
          component: "transform",
          field: "rotation",
          value: 30,
        },
      });
      await p.render(0, 1e12);
      await p.idle();
      return { limit: p["store"]["options"].limitBytes, ...(await p.usage()) };
    });
    check(kept.bytes <= kept.limit, `kept ${kept.bytes} bytes, the limit is ${kept.limit}`);
    await expectMarks([["cached", 0, 10]], "marks with a limit for one version");

    // By itself: five more layers for a second are more than this machine's decoders.
    await page.evaluate((S) => {
      const p = window.renderlyPrerender;
      p["store"]["options"].limitBytes = undefined;
      const t = window.renderlyTimeline;
      const { store } = t["options"];
      const media = t["project"].media[0].id;
      for (let i = 0; i < 5; i++) {
        const track = `w${i}00000000000000`;
        for (const [type, payload] of [
          ["track.add", { sequence: t.sequence.id, id: track, kind: "video" }],
          [
            "clip.add",
            { track, clips: [{ id: `x${i}00000000000000`, media, start: 4 * S, duration: S }] },
          ],
          [
            "component.setMany",
            {
              clips: [`x${i}00000000000000`],
              component: "transform",
              field: "scale",
              value: [0.2, 0.2],
            },
          ],
        ]) {
          const result = store.dispatch({ type, payload });
          if (!result.ok) throw new Error(result.error.message);
        }
      }
    }, S);
    await expectMarks(
      [
        ["cached", 0, 4],
        ["needed", 4, 6],
        ["cached", 6, 10],
      ],
      "marks with a part over budget",
    );
    const bar = {
      clip: { x: ruler.x - 160, y: ruler.y - 44, width: 1200, height: 200 },
    };
    const picture = async (name) => {
      for (const theme of ["dark", "light"]) {
        await setTheme(page, theme);
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
        );
        await page.screenshot({ path: out(`prerender-${name}-${theme}.png`), ...bar });
      }
      await setTheme(page, "dark");
    };
    await picture("ruler");
    await page.getByRole("button", { name: "Rendered parts" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Render slow parts automatically" }).waitFor();
    await shots(page, page, "prerender-menu");
    await page.getByRole("menuitemcheckbox", { name: "Render slow parts automatically" }).click();
    // Paused as it begins: no frame more until it goes on.
    const job = await page.evaluate(async () => {
      const { jobs } = window.renderlyExports;
      const p = window.renderlyPrerender;
      while (!p.marks().some((m) => m.state === "rendering"))
        await new Promise((resolve) => p.subscribe(resolve));
      const { id } = jobs.list().find((j) => j.kind === "prerender" && j.state === "running");
      jobs.pause(id);
      return id;
    });
    await picture("rendering");
    check(
      (await marks()).some(([state]) => state === "rendering"),
      `a paused job went on: ${JSON.stringify(await marks())}`,
    );
    await page.evaluate((id) => window.renderlyExports.jobs.resume(id), job);
    await expectMarks([["cached", 0, 10]], "marks after automatic rendering");
    check(
      (await jobs()).every((job) => job.state !== "failed"),
      `a job failed: ${JSON.stringify(await jobs())}`,
    );
    return `${inside.length} rendered pictures at most ${worst} steps of 255 off on average, ${(far * 100).toFixed(2)}% of values more than 8; ${kept.bytes} of ${kept.limit} bytes kept; killed tab kept ${JSON.stringify(left)}`;
  },

  async "noise reduction: learns the noise and takes it out of the pauses, in one undo step; preview and export mix the same samples"({
    context,
  }) {
    const { page, voice } = await soundToolsProject(context, "Noise", { hiss: 0.02 });
    const select = (id) =>
      page.evaluate((id) => window.renderlyTimeline["options"].view.set({ selection: [id] }), id);
    const bytes = () => projectBytes(page);
    // The voice alone: the music would hide the pauses.
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const track = t.sequence.tracks.find((x) => x.name === "Music").id;
      const payload = { tracks: [track], muted: true };
      const result = t["options"].store.dispatch({ type: "track.set", payload });
      if (!result.ok) throw new Error(result.error.message);
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    const mixed = (from, seconds) =>
      page.evaluate(([f, s]) => window.renderlyViewer.compareMix(f, s), [from * SECOND, seconds]);
    const pause = [8.2, 0.6];
    const before = await mixed(...pause);
    await select(voice);
    await inspectorTab(page, "Audio");
    const section = page.getByRole("region", { name: "Clip effects" });
    const original = await bytes();
    const steps = await undoCount(page);
    const node = () =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === id)
            .components.find((c) => c.type === "audioNoise") ?? null,
        voice,
      );
    const started = Date.now();
    await section.getByRole("button", { name: "Noise", exact: true }).click();
    await section.getByRole("group", { name: "Noise reduction" }).waitFor({ timeout: 30_000 });
    const took = Date.now() - started;
    check((await undoCount(page)) === steps + 1, "adding noise reduction is not one undo step");
    const added = await node();
    check(added.profile?.length === 77, "the noise was not learned");
    await section.getByText("It takes out the steady noise").waitFor();

    const whole = await mixed(0.7, 4);
    check(whole.peak > 0.05, `the voice is gone: peak ${whole.peak}`);
    check(
      whole.maxDifference <= 1e-6,
      `preview and export differ by ${whole.maxDifference} with noise reduction on`,
    );
    const after = await mixed(...pause);
    check(after.maxDifference <= 1e-6, `the pause differs by ${after.maxDifference}`);
    const down = 20 * Math.log10(before.peak / after.peak);
    check(down > 8, `the pause's peak fell by only ${down.toFixed(1)} dB`);

    await section.scrollIntoViewIfNeeded();
    await settleToasts(page);
    await shots(page, section, "noise-reduction");
    // Learned again: one step more, with the same noise.
    await section.getByRole("button", { name: "Learn the noise again" }).click();
    await until(
      page,
      (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
      steps + 2,
      { timeout: 30_000 },
    );
    check(
      JSON.stringify((await node()).profile) === JSON.stringify(added.profile),
      "learning the same noise again gave another profile",
    );
    await page.evaluate(() => {
      const { store } = window.renderlyTimeline["options"];
      store.undo();
      store.undo();
    });
    check((await bytes()) === original, "undo did not restore the project");

    // Cancelled from the jobs list: nothing changes and nothing is said.
    const cancelled = await page.evaluate(async () => {
      const { jobs } = window.renderlyExports;
      const learning = window.renderlyNoise.add({
        clips: window.renderlyTimeline["options"].view.get().selection,
      });
      const job = jobs.list().find((j) => j.kind === "noise" && j.state === "running");
      jobs.cancel(job.id);
      return { outcome: await learning };
    });
    check(
      cancelled.outcome.ok === false && cancelled.outcome.message === "",
      `a cancelled learning: ${JSON.stringify(cancelled)}`,
    );
    check((await bytes()) === original, "a cancelled learning changed the project");
    return `learned in ${took} ms; a pause's peak ${down.toFixed(1)} dB lower; preview against export ${whole.maxDifference} over ${whole.frames} samples`;
  },

  async "ducking: the music goes down under detected speech with volume keys that can be edited; again replaces it, undo restores the bytes"({
    context,
  }) {
    const { page, voice, music, phrases } = await soundToolsProject(context, "Ducking", {
      hiss: 0.002,
    });
    const keys = () =>
      page.evaluate((id) => {
        const clip = window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id);
        return (clip.components.find((c) => c.type === "audio")?.keys?.gain ?? []).map((k) => ({
          t: k.t + clip.start,
          v: k.v,
        }));
      }, music);
    const dispatch = (type, payload) =>
      page.evaluate(
        ([type, payload]) => {
          const r = window.renderlyTimeline["options"].store.dispatch({ type, payload });
          if (!r.ok) throw new Error(`${type}: ${r.error.message}`);
        },
        [type, payload],
      );
    const speechJobs = () =>
      page.evaluate(
        () => window.renderlyExports.jobs.list().filter((j) => j.kind === "speech-activity").length,
      );
    await page.evaluate(
      (id) => window.renderlyTimeline["options"].view.set({ selection: [id] }),
      music,
    );
    await inspectorTab(page, "Audio");
    const section = page.getByRole("region", { name: "Ducking" });
    const original = await projectBytes(page);
    const steps = await undoCount(page);
    const started = Date.now();
    await section.getByRole("button", { name: "Duck under speech" }).click();
    await section.getByRole("button", { name: "Duck again" }).waitFor({ timeout: 30_000 });
    const took = Date.now() - started;
    check((await undoCount(page)) === steps + 1, "ducking is not one undo step");
    const ducked = await keys();
    // The voice starts 1 s into its file and 0.5 s along the timeline. Phrases closer than the
    // hold (1 s) are one; each other one starts where the fade down ends.
    const spoken = [];
    for (const p of phrases) {
      const span = { from: p.from - 0.5, to: p.to - 0.5 };
      const last = spoken.at(-1);
      if (last && span.from - last.to <= 1) last.to = span.to;
      else spoken.push(span);
    }
    check(ducked.length === spoken.length * 4, `keys: ${JSON.stringify(ducked)}`);
    const errors = spoken.flatMap((s, i) => [
      ducked[i * 4 + 1].t / SECOND - s.from,
      ducked[i * 4 + 2].t / SECOND - s.to,
    ]);
    const worst = Math.max(...errors.map(Math.abs));
    check(worst < 0.05, `the ducking is ${worst} s off the speech`);
    check(
      ducked.every((k, i) => Math.abs(k.v - ([1, 2].includes(i % 4) ? -12 : 0)) < 1e-9),
      `levels: ${ducked.map((k) => k.v)}`,
    );
    const once = await projectBytes(page);

    await settleToasts(page);
    await shots(page, section, "ducking-inspector");
    await shots(page, page.locator(".timeline"), "ducking-timeline");
    await shots(page, page, "ducking-editor");

    // The keys are ordinary ones: one moves and takes a value like any other.
    const second = ducked[1].t;
    await dispatch("keyframe.move", {
      clip: music,
      component: "audio",
      fields: ["gain"],
      from: second,
      to: second + SECOND / 10,
    });
    await dispatch("component.setMany", {
      clips: [music],
      component: "audio",
      field: "gain",
      value: -20,
      time: second + SECOND / 10,
    });
    const edited = await keys();
    check(
      edited[1].t === second + SECOND / 10 && edited[1].v === -20,
      `the edited key: ${JSON.stringify(edited[1])}`,
    );
    // Again: the edit is replaced, the speech comes from the cache.
    await section.getByRole("button", { name: "Duck again" }).click();
    await until(
      page,
      (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
      steps + 4,
    );
    check(JSON.stringify(await keys()) === JSON.stringify(ducked), "ducking again differs");
    check((await speechJobs()) === 1, "the speech was looked for again");

    // Preview and export play the keys alike; removed, the clip is as it was.
    const mix = await page.evaluate((s) => window.renderlyViewer.compareMix(0.2 * s, 2), SECOND);
    check(mix.maxDifference <= 1e-6, `preview and export differ by ${mix.maxDifference}`);
    await section.getByRole("button", { name: "Remove ducking" }).click();
    await until(page, () => !document.body.textContent.includes("Duck again"));
    check((await keys()).length === 0, "removing the ducking left keys");
    for (let i = 0; i < 4; i++)
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    check((await projectBytes(page)) === once, "undo did not restore the first ducking");
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    check((await projectBytes(page)) === original, "undo did not restore the project");

    // The music as its own voice has nothing to say; a clip without speech says so.
    const none = await page.evaluate(
      async ([voice, music]) => {
        const { view } = window.renderlyTimeline["options"];
        view.set({ selection: [voice] });
        window.renderlyDucking.setVoice({ clips: [music] });
        const outcome = await window.renderlyDucking.run();
        window.renderlyDucking.setVoice({ others: true });
        return outcome;
      },
      [voice, music],
    );
    check(none.message === "No speech was found in the voice.", JSON.stringify(none));
    return `${spoken.length} stretches of speech, worst corner ${(worst * 1000).toFixed(1)} ms off; found and ducked in ${took} ms`;
  },

  async "proxies: a proxied 4K long-GOP scrub is frame-exact at display rate; export is the same with proxies on or off; removal and a missing proxy fall back"({
    context,
  }) {
    const FPS = 60;
    const lab = await openLab(context);
    const folder = await lab.evaluate(async () => {
      await mediaLab.makeLongGop("gop4k.mp4", {
        seconds: 6,
        width: 3840,
        height: 2160,
        fps: 60,
        gop: 2,
      });
      const folder = await mediaLab.createProject("Proxies");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["gop4k.mp4"]);
      await mediaLab.close();
      return folder;
    });
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    const media = await page.evaluate((fps) => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const set = store.dispatch({
        type: "sequence.set",
        payload: { sequence: t.sequence.id, fps: [fps, 1] },
      });
      if (!set.ok) throw new Error(set.error.message);
      t.addMedia(t["project"].media[0], 0, null);
      return t["project"].media[0].id;
    }, FPS);
    await until(page, () => window.renderlyViewer.updates > 0);

    // The footage is long-GOP: proxies are suggested (keyframes 2 s apart).
    await until(page, () => window.renderlyProxies?.suggestion() === "long-gop", null, {
      timeout: 15_000,
    });

    // Scrubs along random frames at the display's rate; the renderer's scrub figures after.
    const scrub = async (count) => {
      const stats = await page.evaluate(
        async ({ count, fps }) => {
          const view = window.renderlyTimeline["options"].view;
          const F = 705_600_000 / fps;
          const frames = 6 * fps;
          let seed = 7;
          const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % frames;
          view.set({ scrubbing: true });
          const started = performance.now();
          for (let i = 0; i < count; i++) {
            // 60 requests a second (a 60 Hz display), whatever rate this page's frames run at.
            const due = started + (i * 1000) / 60;
            await new Promise((resolve) => requestAnimationFrame(resolve));
            while (performance.now() < due) await new Promise((r) => setTimeout(r, 1));
            // The middle of a frame: exactness is about the frame shown, not rounding at edges.
            view.set({ playhead: Math.round((next() + 0.5) * F) });
          }
          const seconds = (performance.now() - started) / 1000;
          await new Promise((resolve) => requestAnimationFrame(resolve));
          view.set({ scrubbing: false });
          // The renderer reports once a second.
          await new Promise((resolve) => setTimeout(resolve, 1300));
          return { seconds, ...window.renderlyViewer.stats.scrub };
        },
        { count, fps: FPS },
      );
      return { ...stats, perSecond: stats.updates / stats.seconds };
    };
    await page.evaluate(() => window.renderlyViewer.settled());
    const original = await scrub(120);
    log(`  original scrub: ${JSON.stringify(original)}`);

    // Export with proxies off (the default).
    const exportTo = (name) =>
      page.evaluate(async (name) => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("outside", { create: true });
        const handle = await dir.getFileHandle(name, { create: true });
        const { done } = window.renderlyExports.start(
          {
            kind: "video",
            preset: "hd",
            container: "mp4",
            videoCodec: "avc",
            size: 1080,
            rate: "sequence",
            quality: "high",
            videoMbps: 16,
            audioCodec: "aac",
            audioKbps: 192,
            audioFormat: "wav",
            gifWidth: 480,
            gifFps: 15,
            captions: "burn",
            sidecar: "none",
          },
          null,
          handle,
        );
        const result = await done;
        return result.ok ? "done" : JSON.stringify(result);
      }, name);
    check((await exportTo("off.mp4")) === "done", "the export with proxies off failed");

    // Make the proxy from the suggestion: proxies on, and a job in the jobs list, with progress in
    // frames.
    await page.bringToFront();
    const banner = page.locator("[data-proxy-suggestion]");
    await shots(page, page.locator(".editor__viewer"), "proxies-suggestion");
    await banner.getByRole("button", { name: "Make proxies" }).click();
    await until(page, () => !document.querySelector("[data-proxy-suggestion]"));
    const toggle = page.getByRole("button", { name: "Play proxies" });
    check((await toggle.getAttribute("aria-pressed")) === "true", "Make proxies left proxies off");
    const made = await page.evaluate(
      () => window.renderlyExports.jobs.list().filter((j) => j.kind === "proxy").length,
    );
    check(made === 1, `${made} proxy jobs started, not 1`);
    await until(
      page,
      () =>
        window.renderlyExports.jobs
          .list()
          .some((j) => j.kind === "proxy" && ["done", "failed"].includes(j.state)),
      null,
      { timeout: 120_000 },
    );
    const job = await page.evaluate(() =>
      JSON.parse(
        JSON.stringify(window.renderlyExports.jobs.list().find((j) => j.kind === "proxy")),
      ),
    );
    check(job.state === "done", `the proxy job ended ${job.state}: ${JSON.stringify(job.result)}`);
    check(job.progress?.total === 360, `the job counted ${job.progress?.total} frames, not 360`);
    const key = await page.evaluate((m) => window.renderlyProxies.state(m)?.key, media);
    const proxyPath = `projects/${folder}/cache/proxies/${key}`;
    const lab2 = await openLab(context);
    const compared = await lab2.evaluate(
      ({ proxyPath }) => mediaLab.compareProxy("gop4k.mp4", proxyPath),
      { proxyPath },
    );
    log(`  proxy: ${JSON.stringify(compared)} in ${job.ms} ms`);
    check(compared.proxyFrames === compared.sourceFrames, "the proxy has another frame count");
    check(compared.decoded === compared.sourceFrames, "not every proxy frame decodes");
    check(compared.maxTimeDiff < 1e-9, `proxy frame times are off by ${compared.maxTimeDiff} s`);
    check(compared.proxyKeys === compared.proxyFrames, "the proxy is not all-intra");
    check(compared.width === 960 && compared.height === 540, "the proxy is not 960×540");
    check(compared.codesWrong === 0, `${compared.codesWrong} proxy frames show another frame`);
    check(compared.proxyTimescale === compared.sourceTimescale, "the proxy's timescale differs");

    await page.bringToFront();
    const item = page.locator(`[data-media-id="${media}"]`);
    await item.getByText("Proxy", { exact: true }).waitFor();
    await shots(page, item, "proxies-bin-badge");
    await shots(page, page.locator(".viewer__header"), "proxies-toggle-on");
    // Proxies on: the pictures come from the proxy, the sound still from the original.
    await page.evaluate(() => window.renderlyViewer.settled());
    const sources = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(
      sources.length === 1 && sources[0].name === key,
      `the pictures come from ${JSON.stringify(sources)}`,
    );
    const proxied = await scrub(240);
    log(`  proxied scrub: ${JSON.stringify(proxied)}`);
    check(
      proxied.keyframes > 0 && proxied.keyframesOnFrame === proxied.keyframes,
      `${proxied.keyframes - proxied.keyframesOnFrame} of ${proxied.keyframes} scrub pictures were not the frame asked for`,
    );
    check(
      proxied.updates >= proxied.requests * 0.95 && proxied.perSecond >= 55,
      `${proxied.perSecond.toFixed(1)} scrub pictures a second, not 60`,
    );

    // Proxies off from the toggle: the original; on again: the proxy.
    await toggle.click();
    await page.evaluate(() => window.renderlyViewer.settled());
    const offSources = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(
      offSources[0]?.name === "gop4k.mp4",
      "with proxies off the pictures are not the original",
    );
    await toggle.click();
    await page.evaluate(() => window.renderlyViewer.settled());
    const onSources = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(onSources[0]?.name === key, "with proxies on again the pictures are not the proxy");

    // Export with proxies on: the same file.
    check((await exportTo("on.mp4")) === "done", "the export with proxies on failed");
    const same = await lab2.evaluate(async () => {
      const read = async (name) =>
        new Uint8Array(
          await (
            await (
              await (await navigator.storage.getDirectory()).getDirectoryHandle("outside")
            ).getFileHandle(name)
          )
            .getFile()
            .then((f) => f.arrayBuffer()),
        );
      const a = await read("off.mp4");
      const b = await read("on.mp4");
      const differ = [];
      for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) differ.push(i);
      // The creation and modification times every MP4 export stamps (mvhd, tkhd, mdhd).
      const stamps = [];
      const tag = (i, t) => [...t].every((c, k) => a[i + k] === c.charCodeAt(0));
      for (let i = 4; i < a.length - 4; i++)
        if (tag(i, "mvhd") || tag(i, "tkhd") || tag(i, "mdhd"))
          stamps.push([i + 8, i + (a[i + 4] === 1 ? 24 : 16)]);
      const outside = differ.filter((i) => !stamps.some(([from, to]) => i >= from && i < to));
      return { a: a.length, b: b.length, differ: differ.length, outside: outside.length };
    });
    log(`  exports: ${JSON.stringify(same)}`);
    // Byte for byte, but for the creation time (whole seconds) every MP4 export stamps.
    check(same.a === same.b, `the exports differ in length: ${same.a} and ${same.b}`);
    check(same.outside === 0, `the exports differ in ${same.outside} bytes besides their stamps`);

    // A proxy deleted outside the app: the original is played again once the window has focus.
    await lab2.evaluate(async (proxyPath) => {
      let dir = await navigator.storage.getDirectory();
      const parts = proxyPath.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      await dir.removeEntry(parts.at(-1));
    }, proxyPath);
    await lab2.close();
    await lab.close();
    await page.evaluate(async () => {
      dispatchEvent(new Event("focus"));
      await window.renderlyProxies.idle();
      await window.renderlyViewer.settled();
    });
    const fallback = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(
      fallback.length === 1 && fallback[0].name === "gop4k.mp4",
      `a missing proxy left the pictures on ${JSON.stringify(fallback)}`,
    );

    // Made again, while held as on a low-spec device playing: no frame is made until it lets go.
    // Then removed: the file goes and the original plays.
    await page.evaluate(() => {
      window.renderlyProxies.playing(true, true);
      window.renderlyProxies.make();
    });
    const heldAt = await page.evaluate(async () => {
      // A fixed wait is the check itself here: nothing may happen during it.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const job = window.renderlyExports.jobs
        .list()
        .find((j) => j.kind === "proxy" && j.state === "running");
      return { state: job?.state ?? null, done: job?.progress?.done ?? 0 };
    });
    check(
      heldAt.state === "running" && heldAt.done === 0,
      `a held proxy job went on: ${JSON.stringify(heldAt)}`,
    );
    await page.evaluate(() => window.renderlyProxies.playing(false, true));
    await until(page, (m) => window.renderlyProxies.state(m)?.file != null, media, {
      timeout: 120_000,
    });
    await page.evaluate(() => window.renderlyViewer.settled());
    const again = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(again[0]?.name === key, "the proxy made again is not played");
    // Removed from the item's menu in the bin.
    await item.locator(".r-bin__menu button").first().click();
    const removeItem = page.getByRole("menuitem", { name: "Remove proxy" });
    await removeItem.waitFor();
    await shots(page, page, "proxies-bin-menu");
    await removeItem.click();
    await until(page, (m) => window.renderlyProxies.state(m)?.file === null, media);
    // A proxy deleted, made again and removed never stops the sound (the audio decoder once
    // failed every file when one could not be read).
    const errors = await page.evaluate(() =>
      [...document.querySelectorAll(".r-toast")]
        .map((t) => t.textContent)
        .filter((t) => /error/i.test(t)),
    );
    check(errors.length === 0, `errors shown: ${JSON.stringify(errors)}`);
    await page.evaluate(() => window.renderlyViewer.settled());
    const after = await page.evaluate(() => window.renderlyViewer.pictureSources());
    check(after[0]?.name === "gop4k.mp4", "after removal the pictures are not the original");
    const gone = await page.evaluate(async (path) => {
      let dir = await navigator.storage.getDirectory();
      const parts = path.split("/");
      try {
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        await dir.getFileHandle(parts.at(-1));
        return false;
      } catch {
        return true;
      }
    }, proxyPath);
    check(gone, "the removed proxy's file is still there");
    return `scrub ${original.perSecond.toFixed(1)}/s with ${original.keyframesOnFrame} of ${original.keyframes} on frame, proxied ${proxied.perSecond.toFixed(1)}/s with ${proxied.keyframesOnFrame} of ${proxied.keyframes}; proxy ${compared.bytes} bytes (source ${compared.sourceBytes}) in ${job.ms} ms; exports differ only in their time stamps (${same.differ} bytes)`;
  },
  async "accessibility: home, the editor and the export dialog"({ context }) {
    const results = [];
    // Each part logged as it passes, so a failure (a timeout above all) shows where it stopped.
    const started = Date.now();
    const done = (part) => {
      results.push(part);
      log(`  accessibility: ${part} (${Date.now() - started} ms)`);
    };
    const home = watch(await context.newPage());
    await home.goto(`${BASE}/`);
    await until(
      home,
      () => document.querySelector("main") !== null && window.appReadyAt !== undefined,
    );
    const h = await accessibility(home);
    done(`home ${h.controls} controls`);
    check(h.problems.length === 0, `home:\n  ${h.problems.join("\n  ")}`);
    // The check catches a broken page: an unnamed button, a hidden focus ring, a positive tabindex.
    await home.evaluate(() => {
      const style = document.createElement("style");
      style.textContent =
        "*:focus-visible, *:focus-visible::before { outline: none !important; box-shadow: none !important; }";
      document.head.append(style);
      const button = document.createElement("button");
      button.tabIndex = 2;
      document.querySelector("main").append(button);
    });
    const broken = (await accessibility(home)).problems.join("\n");
    check(
      broken.includes("no accessible name: button") &&
        broken.includes("positive tabindex") &&
        broken.includes("no visible focus"),
      `the check missed a broken page:\n${broken}`,
    );
    await home.close();

    const folder = await projectWith(context, "Accessible", [["a.webm", 2, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    // A clip selected, so the inspector shows its sections.
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ selection: [t.sequence.tracks[0].clips[0].id] });
    });
    await until(page, () => document.querySelector('section[aria-label="Transform"]') !== null);
    const e = await accessibility(page);
    done(`editor ${e.controls}`);
    check(e.problems.length === 0, `editor:\n  ${e.problems.join("\n  ")}`);

    // The voice-over bar (S8.4) with the microphone on (the browser's made-up one, so Chromium).
    if (!["firefox", "webkit"].includes(channel)) {
      await page.evaluate(() => {
        window.renderlyActions.run("voiceOver.open");
        return window.renderlyVoiceOver.turnOn();
      });
      await until(page, () => document.querySelector(".voice-over__meter") !== null);
      const v = await accessibility(page);
      done(`voice-over bar ${v.controls}`);
      check(v.problems.length === 0, `voice-over bar:\n  ${v.problems.join("\n  ")}`);
      await page.evaluate(() => window.renderlyActions.run("voiceOver.open"));
    }

    // The Colour tab (S2.6, S6.1-S6.3): adjust, colour wheels, curves and HSL.
    await inspectorTab(page, "Colour");
    await until(page, () => document.querySelectorAll(".r-colour-wheel").length === 4);
    const c = await accessibility(page);
    done(`Colour tab ${c.controls}`);
    check(c.problems.length === 0, `Colour tab:\n  ${c.problems.join("\n  ")}`);
    await inspectorTab(page, "Video");
    // The scopes panel (S6.4) in the Colour layout, every scope on, and the magnifier's reading.
    await page.evaluate(() => window.renderlyActions.run("layout.colour"));
    for (const kind of ["histogram", "parade"])
      await page.evaluate((id) => window.renderlyActions.run(id), `scopes.${kind}`);
    await until(page, () => document.querySelectorAll(".scopes__canvas").length === 4);
    await page.evaluate(() => window.renderlyActions.run("viewer.magnifier"));
    const stage = await page.locator(".viewer__stage").boundingBox();
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await until(page, () => document.querySelector(".viewer__magnifier") !== null);
    const sc = await accessibility(page);
    done(`scopes ${sc.controls}`);
    check(sc.problems.length === 0, `scopes:\n  ${sc.problems.join("\n  ")}`);
    await page.evaluate(() => window.renderlyActions.run("viewer.magnifier"));
    await page.evaluate(() => window.renderlyActions.run("layout.edit"));
    // The graph editor (S5.3) in the timeline's place, on a clip with position keys.
    const keyedSteps = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const id = t.sequence.tracks[0].clips[0].id;
      const steps = store.undoLabels.length;
      for (const time of [0, 705_600_000]) {
        const result = store.dispatch({
          type: "keyframe.add",
          payload: { clips: [id], component: "transform", fields: ["position"], time },
        });
        if (!result.ok) throw new Error(JSON.stringify(result.error));
      }
      window.renderlyActions.run("graph.toggle");
      return store.undoLabels.length - steps;
    });
    await until(page, () => window.renderlyGraph?.pointAt(0) != null);
    const gr = await accessibility(page);
    done(`graph editor ${gr.controls}`);
    check(
      gr.problems.length === 0,
      `graph editor:
  ${gr.problems.join("\n  ")}`,
    );
    await page.evaluate((n) => {
      window.renderlyActions.run("graph.toggle");
      for (let i = 0; i < n; i++) window.renderlyTimeline["options"].store.undo();
    }, keyedSteps);

    // The effects library (S3.4): its tab, tiles and their buttons; and an effect in the
    // inspector with its generated controls.
    await page
      .getByRole("tablist", { name: "Library contents" })
      .getByRole("tab", { name: "Effects" })
      .click();
    await until(page, () => document.querySelectorAll(".r-library__item").length >= 16);
    await page
      .locator('.r-library__item[data-key="builtin.effects/lens-flare@1.0.0"] .r-library__apply')
      .click();
    await inspectorTab(page, "Effects");
    await until(page, () => document.querySelector(".inspector__effect") !== null);
    const l = await accessibility(page);
    done(`effects library and an effect ${l.controls}`);
    check(l.problems.length === 0, `effects library:\n  ${l.problems.join("\n  ")}`);
    // The Presets and Stickers tabs (S3.10).
    for (const name of ["Presets", "Stickers"]) {
      await chooseTab(page, "Library contents", name);
      await until(
        page,
        (kind) => document.querySelector(`[data-library="${kind}"] .r-library__item`) !== null,
        name === "Presets" ? "preset" : "sticker",
      );
      const p = await accessibility(page);
      done(`${name} tab ${p.controls}`);
      check(p.problems.length === 0, `${name} tab:\n  ${p.problems.join("\n  ")}`);
    }
    // The Captions tab (S4.6), with a caption page selected (its word strip and tools showing).
    await chooseTab(page, "Library contents", "Captions");
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const S = 705_600_000;
      store.dispatch({
        type: "captions.addTrack",
        payload: { sequence: t.sequence.id, id: "captrack00000000" },
      });
      const text = "Captions are checked for names too".split(" ");
      store.dispatch({
        type: "captions.add",
        payload: {
          track: "captrack00000000",
          id: "capc1p0000000000",
          start: 0,
          duration: 4 * S,
          words: text.map((w, i) => ({ start: (i * S) / 2, end: ((i + 1) * S) / 2, text: w })),
          paginate: true,
        },
      });
    });
    await page.locator(".captions__row").first().click();
    await until(page, () => document.querySelector(".captions__strip") !== null);
    const cap = await accessibility(page);
    done(`Captions tab ${cap.controls}`);
    check(cap.problems.length === 0, `Captions tab:\n  ${cap.problems.join("\n  ")}`);
    // The caption clip's own look in the inspector.
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ selection: ["capc1p0000000000"] }),
    );
    await inspectorTab(page, "Captions");
    const look = await accessibility(page);
    done(`inspector Captions ${look.controls}`);
    check(look.problems.length === 0, `inspector Captions:\n  ${look.problems.join("\n  ")}`);
    await page.getByRole("tab", { name: "Media" }).click();
    // Every other tab of the inspector, each on its own (only the shown tab's sections exist).
    for (const tab of ["Animation", "Colour", "Transition", "Audio", "Speed", "Video"]) {
      if ((await inspectorTabs(page)).includes(tab)) {
        await inspectorTab(page, tab);
        const i = await accessibility(page);
        done(`inspector ${tab} ${i.controls}`);
        check(i.problems.length === 0, `inspector ${tab}:\n  ${i.problems.join("\n  ")}`);
      }
    }
    // A text clip (S4.3): its Text and Animation tabs.
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    for (const tab of ["Text", "Animation"]) {
      await inspectorTab(page, tab);
      const i = await accessibility(page);
      done(`text ${tab} ${i.controls}`);
      check(i.problems.length === 0, `text inspector ${tab}:\n  ${i.problems.join("\n  ")}`);
    }
    // Focus out of the inspector's fields, so the export shortcut is not typed into one.
    await page.getByRole("tab", { name: "Media" }).focus();

    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    const d = await accessibility(page);
    done(`export dialog ${d.controls}`);
    check(d.problems.length === 0, `export dialog:\n  ${d.problems.join("\n  ")}`);
    return `no problems; ${results.join(", ")}`;
  },

  async "tour: shown once, by keyboard, remembered, opened again from Help"({ context }) {
    const folder = await projectWith(context, "Tour", [["a.webm", 1, "a", false]]);
    const page = watch(await context.newPage());
    await page.goto(`${BASE}/`);
    await page.evaluate(() => localStorage.setItem("renderly:tour:v1", "pending"));
    await openEditor(context, folder, page);
    const tour = page.getByRole("dialog", { name: "Welcome to Renderly" });
    await tour.waitFor({ timeout: 5000 });
    check(
      await page.evaluate(() => !!document.activeElement?.closest("dialog[open]")),
      "focus is not inside the tour",
    );
    await shots(page, tour, "tour-1");
    const titles = [];
    for (let step = 1; step <= 4; step++) {
      await until(page, (n) => document.querySelector(".tour")?.dataset.step === String(n), step);
      titles.push(await page.locator(".tour__title").textContent());
      // Keyboard only: Tab to the primary button and press Enter.
      const primary = step === 4 ? "Start editing" : "Next";
      for (let i = 0; i < 6; i++) {
        const name = await page.evaluate(() => document.activeElement?.textContent?.trim());
        if (name === primary) break;
        await page.keyboard.press("Tab");
      }
      if (step === 4) await shots(page, tour, "tour-4");
      await page.keyboard.press("Enter");
    }
    await until(page, () => !document.querySelector("dialog[open]"));
    check(
      (await page.evaluate(() => localStorage.getItem("renderly:tour:v1"))) === "done",
      "the tour was not remembered",
    );
    // Not again after a reload.
    await page.reload();
    await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 20_000 });
    check(
      !(await page.evaluate(() => !!document.querySelector("dialog[open]"))),
      "the tour came back",
    );
    // From Help; Escape dismisses it and focus returns to the button.
    await page.getByRole("button", { name: "Show the tour" }).click();
    await tour.waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await until(page, () => !document.querySelector("dialog[open]"));
    const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    check(focused === "Show the tour", `focus went to ${focused}, not back to the Help button`);
    return `steps: ${titles.join(" → ")}; remembered; reopened from Help and dismissed with Escape`;
  },

  async "playback: a timeline of text alone plays to its end"({ context }) {
    // A title card and nothing else: no video to decode, no sound. The renderer used to refuse to
    // play (it counted only decoded clips as pictures) and the editor said "Playback did not
    // start." after two seconds.
    const folder = await projectWith(context, "Title card", []);
    const page = await openEditor(context, folder);
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    await until(page, () => window.renderlyTimeline.sequence.tracks.some((t) => t.clips.length));
    await until(page, () => window.renderlyViewer.updates > 0);
    const end = await page.evaluate(() =>
      Math.max(
        ...window.renderlyTimeline.sequence.tracks.flatMap((t) =>
          t.clips.map((c) => c.start + c.duration),
        ),
      ),
    );
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await until(page, () => window.renderlyTimeline["options"].view.get().playhead > 0, null, {
      timeout: 10_000,
    });
    const seconds = end / SECOND;
    await until(page, () => !window.renderlyTimeline["options"].view.get().playing, null, {
      timeout: seconds * 1000 + 15_000,
    });
    const playhead = await page.evaluate(
      () => window.renderlyTimeline["options"].view.get().playhead,
    );
    check(
      Math.abs(playhead - end) <= SECOND / 30,
      `stopped at ${(playhead / SECOND).toFixed(3)} s, the text ends at ${seconds.toFixed(3)} s`,
    );
    const toast = await page.getByText("Playback did not start.").count();
    check(toast === 0, "the editor said playback did not start");
    return `played the ${seconds.toFixed(2)} s text alone and stopped at its end`;
  },

  async "motion blur: the switch and the canvas settings are one undo step each; preview at full samples equals export; fewer at 1/2, said"({
    context,
  }) {
    const folder = await projectWith(context, "Motion blur", [["spin.webm", 3, "spin", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    const T = Math.round(1.2 * SECOND);
    // A clip turning a full turn over two seconds (keys through the commands, as the inspector
    // makes them); the edits under test below go through the interface.
    const clip = await page.evaluate(
      ({ SECOND, T }) => {
        const t = window.renderlyTimeline;
        t.addMedia(t["project"].media[0], 0, null);
        const id = t.sequence.tracks[0].clips[0].id;
        const store = t["options"].store;
        for (const command of [
          {
            type: "keyframe.add",
            payload: { clips: [id], component: "transform", fields: ["rotation"], time: 0 },
          },
          {
            type: "keyframe.add",
            payload: {
              clips: [id],
              component: "transform",
              fields: ["rotation"],
              time: 2 * SECOND,
            },
          },
          {
            type: "component.setMany",
            payload: {
              clips: [id],
              component: "transform",
              field: "rotation",
              value: 360,
              time: 2 * SECOND,
            },
          },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(JSON.stringify(result.error));
        }
        t["options"].view.set({ selection: [id], playhead: T });
        return id;
      },
      { SECOND, T },
    );
    // The preview's frame at T once two reads in a row agree.
    const frame = () =>
      page.evaluate(async (T) => {
        let last = null;
        const started = performance.now();
        while (performance.now() - started < 30_000) {
          await window.renderlyViewer.settled();
          const bytes = await window.renderlyViewer.preview.readFrame(T);
          if (last && last.length === bytes.length && last.every((b, i) => b === bytes[i])) {
            window.blurFrame = bytes;
            return bytes.length;
          }
          last = bytes;
          await new Promise((r) => setTimeout(r, 200));
        }
        throw new Error("the preview never settled");
      }, T);
    const keep = (name) => page.evaluate((name) => (window[name] = window.blurFrame), name);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyTimeline["options"].store.undoLabels.length === n + 1, n);
    const differs = (a, b) =>
      page.evaluate(
        ({ a, b }) => {
          let max = 0;
          for (let i = 0; i < window[a].length; i++)
            max = Math.max(max, Math.abs(window[a][i] - window[b][i]));
          return max;
        },
        { a, b },
      );
    await until(page, () => window.renderlyViewer.updates > 0);
    await frame();
    await keep("sharp");

    // The switch: one undo step, and the picture changes.
    await inspectorTab(page, "Video");
    let before = await steps();
    await page
      .getByRole("group", { name: "Motion blur" })
      .getByRole("button", { name: "On" })
      .click();
    await oneMore(before);
    await frame();
    await keep("blurred");
    const blurDiff = await differs("sharp", "blurred");
    check(blurDiff > 20, `motion blur changed the frame by only ${blurDiff} steps`);

    // The canvas settings, with nothing selected: shutter typed, samples chosen; one step each.
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ selection: [] }));
    before = await steps();
    const shutter = page.getByRole("textbox", { name: "Shutter value" });
    await shutter.fill("270");
    await shutter.press("Enter");
    await oneMore(before);
    before = await steps();
    await page.getByRole("combobox", { name: "Samples" }).click();
    await page.getByRole("option", { name: "16 per frame" }).click();
    await oneMore(before);
    const settings = await page.evaluate(() => window.renderlyTimeline.sequence.motionBlur);
    check(
      settings.shutter === 270 && settings.samples === 16,
      `settings ${JSON.stringify(settings)}`,
    );
    await frame();
    await keep("wide");
    check((await differs("blurred", "wide")) > 0, "a wider shutter did not change the frame");

    // Preview at full quality equals export.
    const versus = await page.evaluate(async (T) => {
      const exported = await window.renderlyExports.exportPixels(T);
      const shown = window.wide;
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);

    // At 1/2 the preview takes 8 of the 16 samples and says so.
    await page.getByRole("button", { name: /^Quality: / }).click();
    await page.getByRole("menuitem", { name: "Preview quality: 1/2" }).click();
    await until(page, () =>
      [...document.querySelectorAll("button")].some((b) =>
        b.getAttribute("aria-label")?.includes("blur 8/16"),
      ),
    );
    await page.getByRole("button", { name: /^Quality: / }).click();
    await page.getByRole("menuitem", { name: "Preview quality: Full" }).click();
    await until(
      page,
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          b.getAttribute("aria-label")?.includes("blur"),
        ),
    );
    // Undo all three steps: the sharp frame again, byte for byte.
    await page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      store.undo();
      store.undo();
      store.undo();
    });
    await frame();
    await keep("undone");
    check((await differs("sharp", "undone")) === 0, `undo did not restore the frame (${clip})`);
    return `motion blur on changed the frame by up to ${blurDiff} steps; switch, shutter 270° and 16 samples one undo step each; preview at full samples equals export (max 0); 1/2 quality says blur 8/16; undo restores the sharp frame byte for byte`;
  },

  async "M5 exit: a curved path with an overshoot from the graph editor, blurred; one step a gesture, preview equals export, cold equals played"({
    context,
  }) {
    const folder = await projectWith(context, "M5 exit", [["spin.webm", 3, "spin", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    // The core as the editor runs it (Vite serves the workspace's sources), to read the motion.
    const core = `/@fs/${fileURLToPath(new URL("../packages/core/src/keyframes.ts", import.meta.url)).replace(/\\/g, "/")}`;
    const id = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      const id = t.sequence.tracks[0].clips[0].id;
      t["options"].view.set({ selection: [id], playhead: 0 });
      return id;
    });
    const view = (change) =>
      page.evaluate((c) => window.renderlyTimeline["options"].view.set(c), change);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = async (n, what) => {
      const now = await steps();
      check(now === n + 1, `${what}: ${now - n} undo steps, not one`);
    };
    const position = () =>
      page.evaluate((id) => {
        const clip = window.renderlyTimeline.sequence.tracks[0].clips.find((c) => c.id === id);
        return clip.components.find((c) => c.type === "transform").keys?.position ?? [];
      }, id);
    const drag = async (from, dx, dy, { alt = false } = {}) => {
      await page.mouse.move(from.x, from.y);
      if (alt) await page.keyboard.down("Alt");
      await page.mouse.down();
      for (let i = 1; i <= 12; i++)
        await page.mouse.move(from.x + (dx * i) / 12, from.y + (dy * i) / 12);
      await page.mouse.up();
      if (alt) await page.keyboard.up("Alt");
    };
    await until(page, () => window.renderlyViewer.updates > 0);

    // A smaller picture (record mode off: a plain value, no key), so it has room to move.
    await inspectorTab(page, "Video");
    const scaleField = page.locator('input[aria-label="Scale value"]');
    await scaleField.click();
    await scaleField.fill("35");
    await page.keyboard.press("Enter");
    const T = Math.round(0.5 * SECOND);
    // The preview's frame at T once two reads in a row agree, kept in the page as window[name].
    const frame = (name) =>
      page.evaluate(
        async ({ T, name }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(T);
            if (last && last.length === bytes.length && last.every((b, i) => b === bytes[i])) {
              window[name] = bytes;
              return bytes.length;
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error("the preview never settled");
        },
        { T, name },
      );
    const largest = (a, b) =>
      page.evaluate(
        ({ a, b }) => window[a].reduce((m, x, i) => Math.max(m, Math.abs(x - window[b][i])), 0),
        { a, b },
      );
    await view({ playhead: T });
    await frame("m5Still");
    const first = await steps();

    // Record mode (S5.2): three drags of the picture key its position at 0, 1 and 2 s, one undo
    // step each (Alt: a free drag, no snapping).
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Shift+R");
    await until(page, () => window.renderlyTimeline["options"].view.get().record === true);
    const moves = [
      [0, -220, 90],
      [SECOND, 320, -170],
      [2 * SECOND, -60, 200],
    ];
    for (const [time, dx, dy] of moves) {
      await view({ playhead: time });
      await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
      const from = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
      const before = await steps();
      await drag(from, dx, dy, { alt: true });
      await oneMore(before, `the record-mode drag at ${time / SECOND} s`);
    }
    const keyed = await position();
    check(
      keyed.length === 3 && keyed.map((k) => k.t).join() === [0, SECOND, 2 * SECOND].join(),
      `record mode keyed position at 0, 1 and 2 s: ${JSON.stringify(keyed.map((k) => k.t))}`,
    );
    await page.keyboard.press("Shift+R");
    await until(page, () => window.renderlyTimeline["options"].view.get().record === false);

    // A smooth path through the keys (S5.4), then the middle key's out tangent dragged in the
    // viewer: one undo step each.
    let before = await steps();
    await page.evaluate(() => window.renderlyActions.run("keyframes.smoothPath"));
    await oneMore(before, "smoothing the path");
    await view({ playhead: SECOND });
    await until(page, () => window.renderlyOverlay.pathHandleAt(1, "pathOut") !== null);
    const tangent = await page.evaluate(() => window.renderlyOverlay.pathHandleAt(1, "pathOut"));
    const tangentBefore = (await position())[1].pathOut;
    before = await steps();
    await drag(tangent, 60, 70);
    await oneMore(before, "the tangent drag");
    const tangentAfter = (await position())[1].pathOut;
    check(
      JSON.stringify(tangentAfter) !== JSON.stringify(tangentBefore),
      `the tangent drag changed the path: ${JSON.stringify([tangentBefore, tangentAfter])}`,
    );

    // The graph editor (S5.3), speed graph: the first key's out handle dragged far up gives the
    // motion such speed that its ease carries it past the second key and back (an overshoot).
    await page.evaluate(() => window.renderlyActions.run("graph.toggle"));
    await page.getByRole("button", { name: "Position", exact: true }).click();
    await page.evaluate(() => window.renderlyActions.run("graph.speedGraph"));
    await until(page, () => window.renderlyGraph?.pointAt(0, "out") != null);
    const handle = await page.evaluate(() => window.renderlyGraph.pointAt(0, "out"));
    before = await steps();
    await drag(handle, 0, 24 - handle.y);
    await oneMore(before, "the graph handle drag");
    const progress = await page.evaluate(
      async ({ core, keys }) => {
        const { progressAt } = await import(core);
        let most = 0;
        for (let n = 0; n <= 30; n++)
          most = Math.max(most, progressAt(keys, (n * 705_600_000) / 30).p);
        return most;
      },
      { core, keys: await position() },
    );
    check(
      progress > 1.05,
      `the ease overshoots: progress reaches ${progress.toFixed(3)}; keys ${JSON.stringify((await position()).map((k) => [k.t, k.ease, k.out, k.in]))}`,
    );
    await page.evaluate(() => window.renderlyActions.run("graph.toggle"));

    // Motion blur on (S5.6): one undo step, and the frame changes.
    await view({ playhead: T });
    await inspectorTab(page, "Video");
    before = await steps();
    await page
      .getByRole("group", { name: "Motion blur" })
      .getByRole("button", { name: "On" })
      .click();
    await oneMore(before, "the motion blur switch");
    await frame("m5Cold");

    // Preview equals export.
    const versus = await page.evaluate(async (T) => {
      const shown = window.m5Cold;
      const exported = await window.renderlyExports.exportPixels(T);
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);

    // Frame N cold equals frame N after playing from 0 through it.
    await view({ playhead: 0 });
    await page.evaluate(() => window.renderlyActions.run("playback.toggle"));
    await until(
      page,
      (T) => window.renderlyTimeline["options"].view.get().playhead > T + 705_600_000 / 2,
      T,
      {
        timeout: 15_000,
      },
    );
    await page.evaluate(() => window.renderlyActions.run("playback.toggle"));
    await until(page, () => window.renderlyTimeline["options"].view.get().playing === false);
    await view({ playhead: T });
    await frame("m5Played");
    const playedDiff = await largest("m5Cold", "m5Played");
    check(playedDiff === 0, `frame N after playing differs by ${playedDiff}`);
    check((await largest("m5Still", "m5Cold")) > 20, "the motion did not change the frame");

    // Every step undone: the frame before any of them, byte for byte.
    const made = (await steps()) - first;
    await page.evaluate((n) => {
      const store = window.renderlyTimeline["options"].store;
      for (let i = 0; i < n; i++) store.undo();
    }, made);
    await frame("m5Undone");
    const undoneDiff = await largest("m5Still", "m5Undone");
    check(undoneDiff === 0, `undo did not restore the frame (${undoneDiff})`);
    return `3 record-mode drags, the smooth path, a tangent drag, a graph handle drag (progress to ${progress.toFixed(2)}) and the blur switch one undo step each (${made}); preview equals export (max 0); frame at 0.5 s cold equals played; undo restores the frame`;
  },

  async "reverse and smooth slow motion"({ context }) {
    const lab = await openLab(context);
    const folder = await lab.evaluate(async () => {
      await mediaLab.makeMotionClip("motion.webm", 2, 40);
      const folder = await mediaLab.createProject("Retime");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["motion.webm"]);
      await mediaLab.close();
      return folder;
    });
    await lab.close();
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    const id = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      const clip = t.sequence.tracks[0].clips[0];
      t["options"].view.set({ selection: [clip.id], playhead: 0 });
      return clip.id;
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    const FRAME = SECOND / 30;
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const dispatch = (command) =>
      page.evaluate((command) => {
        const result = window.renderlyTimeline["options"].store.dispatch(command);
        if (!result.ok) throw new Error(JSON.stringify(result));
      }, command);
    /** Reads the preview's frames at `times` into window.frames[name]. */
    const read = (name, times) =>
      page.evaluate(
        async ({ name, times }) => {
          window.frames_ ??= {};
          await window.renderlyViewer.settled();
          const out = [];
          for (const t of times) out.push(await window.renderlyViewer.preview.readFrame(t));
          window.frames_[name] = out;
        },
        { name, times },
      );
    const largest = (a, b) =>
      page.evaluate(
        ({ a, b }) => {
          const worst = (x, y) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0);
          return window.frames_[a].map((x, i) => worst(x, window.frames_[b][i]));
        },
        { a, b },
      );
    /** The exporter's frames at `times` against the preview's kept as `name`. */
    const versus = (name, times) =>
      page.evaluate(
        async ({ name, times }) => {
          const out = [];
          for (const [i, t] of times.entries()) {
            const e = await window.renderlyExports.exportPixels(t);
            const p = window.frames_[name][i];
            out.push(p.reduce((m, v, k) => Math.max(m, Math.abs(v - e[k])), 0));
          }
          return out;
        },
        { name, times },
      );
    const at = (...frames) => frames.map((k) => Math.round(k * FRAME));

    // Backwards: frame k is the source's frame 59 - k, exactly. (Not every third source frame:
    // WebM rounds those up to the next millisecond, so playing forwards shows the one before.)
    const sources = [0, 7, 30, 45, 58];
    await read("forward", at(...sources));
    let before = await steps();
    await inspectorTab(page, "Speed");
    const direction = page.getByRole("group", { name: "Direction" });
    await direction.getByRole("button", { name: "Backwards" }).click();
    check((await steps()) === before + 1, "reversing is one undo step");
    await read("back", at(...sources.map((k) => 59 - k)));
    const reversed = await largest("forward", "back");
    check(
      reversed.every((d) => d <= 1),
      `reversed frames differ from the source's by ${reversed}`,
    );
    const exportedBack = await versus("back", at(...sources.map((k) => 59 - k)));
    check(
      exportedBack.every((d) => d === 0),
      `the reversed export differs from the preview by ${exportedBack}`,
    );
    // Its sound falls where the source's rises, and preview and export mix the same samples.
    const mix = await page.evaluate(() => window.renderlyViewer.compareMix(0, 1.5));
    check(
      mix.peak > 0.2 && mix.maxDifference <= 1e-6,
      `reversed sound: peak ${mix.peak}, preview against export ${mix.maxDifference}`,
    );
    const pitch = await page.evaluate(async () => {
      const { left, first } = await window.renderlyViewer.captureMix(0, 1.9);
      const hz = (t) => {
        const from = Math.round(t * 48_000) - first;
        let crossings = 0;
        for (let i = from; i < from + 4800; i++) if (left[i] <= 0 && left[i + 1] > 0) crossings++;
        return crossings * 10;
      };
      return [hz(0.3), hz(1.0), hz(1.6)];
    });
    // Reversed time t is source time 2 - t, where the tone is at 400 + 400 (2 - t) Hz.
    for (const [i, t] of [0.3, 1.0, 1.6].entries())
      check(
        Math.abs(pitch[i] - (400 + 400 * (2 - t - 0.05))) <= 25,
        `the reversed tone at ${t} s is ${pitch[i]} Hz`,
      );
    await shots(page, page.locator("body"), "reverse-speed-tab");
    before = await steps();
    await direction.getByRole("button", { name: "Forwards" }).click();
    check((await steps()) === before + 1, "playing forwards again is one undo step");

    // A quarter of the speed. Motion of the disc per output frame, away from the cut at frame 40.
    await dispatch({ type: "clip.speed", payload: { clips: [id], speed: 0.25 } });
    const times = at(...Array.from({ length: 41 }, (_, k) => 40 + k));
    const centres = (name) =>
      page.evaluate((name) => {
        return window.frames_[name].map((p) => {
          const w = 1920;
          const h = p.length / 4 / w;
          let sum = 0;
          let n = 0;
          for (let y = 0; y < h; y += 3)
            for (let x = 0; x < w; x += 1) {
              const i = (y * w + x) * 4;
              const v = Math.min(p[i], p[i + 1], p[i + 2]);
              if (v > 150) {
                sum += x * (v - 150);
                n += v - 150;
              }
            }
          return sum / n;
        });
      }, name);
    const spread = (c) => {
      const moves = c.slice(1).map((x, i) => x - c[i]);
      const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
      const deviation = Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / moves.length);
      return { mean, deviation, most: Math.max(...moves.map((m) => Math.abs(m - mean))) };
    };
    const set = (value) =>
      dispatch({
        type: "component.setMany",
        payload: { clips: [id], component: "retime", field: "interpolation", value },
      });
    const motion = {};
    const between = page.getByRole("group", { name: "In between" });
    for (const [mode, label] of [
      ["nearest", "Nearest"],
      ["blend", "Blend"],
      ["flow", "Smooth"],
    ]) {
      before = await steps();
      await between.getByRole("button", { name: label }).click();
      // "Nearest" is what a clip starts with: choosing it again changes nothing.
      check(
        (await steps()) === before + (mode === "nearest" ? 0 : 1),
        `choosing ${label} is one undo step`,
      );
      await read(mode, times);
      motion[mode] = spread(await centres(mode));
    }
    const say = (m) =>
      `${m.mean.toFixed(2)} ± ${m.deviation.toFixed(2)} px (worst ${m.most.toFixed(2)})`;
    log(
      `  motion per output frame at 0.25x: nearest ${say(motion.nearest)}, blend ${say(motion.blend)}, flow ${say(motion.flow)}`,
    );
    // The disc moves 24 px of the 1920 a source frame: 6 px an output frame.
    check(Math.abs(motion.flow.mean - 6) < 0.1, `flow moves ${say(motion.flow)}`);
    check(motion.flow.most < 1, `slow motion stutters: ${say(motion.flow)}`);
    check(motion.nearest.most > 5, "the measure sees nearest-frame stutter");
    for (const mode of ["blend", "flow"]) {
      await set(mode);
      await page.evaluate(() => window.renderlyViewer.settled());
      const d = await versus(
        mode,
        times.filter((_, i) => i < 8),
      );
      check(
        d.every((x) => x === 0),
        `${mode}: export differs from the preview by ${d}`,
      );
    }
    // The footage blur: typed in its row, the frame changes, and export still equals the preview.
    await set("flow");
    const blur = page.getByRole("textbox", { name: "Blur value", exact: true });
    await blur.fill("180");
    await blur.press("Enter");
    await read("blurred", at(41, 46));
    check(
      Math.max(...(await versus("blurred", at(41, 46)))) === 0,
      "with the footage blur the export differs from the preview",
    );
    const changed = await page.evaluate(() => {
      const [a, b] = [window.frames_.blurred[0], window.frames_.flow[1]];
      return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
    });
    check(changed > 20, `the footage blur changed the frame by ${changed} steps at most`);
    await shots(page, page.locator("body"), "retime-speed-tab");
    await blur.fill("0");
    await blur.press("Enter");
    // Across the cut nothing is made up: every frame is one of the two beside it.
    const around = [156, 157, 158, 159, 160];
    await read("cut", at(...around));
    await set("nearest");
    await read("cutNearest", at(...around));
    const cut = await largest("cut", "cutNearest");
    check(
      cut.every((d) => d <= 1),
      `frames made across the cut differ from the footage's: ${cut}`,
    );
    return `reversed frames within ${Math.max(...reversed)} step of the source's, export equal (max 0), reversed tone ${pitch.join(", ")} Hz, sound equal (${mix.maxDifference}); at 0.25x: nearest ${say(motion.nearest)}, blend ${say(motion.blend)}, flow ${say(motion.flow)}; preview equals export; the cut holds`;
  },

  async "time remap: footage shows and sounds the moment its keyframes say, in the preview and the export"({
    context,
  }) {
    const FPS = 30;
    const FRAME = SECOND / FPS;
    const lab = await openLab(context);
    const folder = await lab.evaluate(async (fps) => {
      await mediaLab.makeLongGop("numbers.mp4", {
        seconds: 8,
        width: 1280,
        height: 720,
        fps,
        gop: 1,
        sweep: true,
      });
      const folder = await mediaLab.createProject("Remap");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["numbers.mp4"]);
      await mediaLab.close();
      return folder;
    }, FPS);
    await lab.close();
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    const id = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      const clip = t.sequence.tracks[0].clips[0];
      t["options"].view.set({ selection: [clip.id], playhead: 0 });
      return clip.id;
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = async (before, what) => {
      const now = await steps();
      check(now === before + 1, `${what} made ${now - before} undo steps, not 1`);
    };
    const dispatch = (command) =>
      page.evaluate((command) => {
        const result = window.renderlyTimeline["options"].store.dispatch(command);
        if (!result.ok) throw new Error(JSON.stringify(result));
      }, command);
    const keysNow = () =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === id)
            .components.find((c) => c.type === "remap")?.keys?.time ?? null,
        id,
      );
    /** The number drawn on the preview's frame at each of `frames` (rows come bottom first). */
    const numbers = (frames) =>
      page.evaluate(
        async ({ frames, FRAME }) => {
          await window.renderlyViewer.settled();
          const out = [];
          for (const n of frames) {
            const p = await window.renderlyViewer.preview.readFrame(n * FRAME);
            const w = 1280 * Math.sqrt(p.length / 4 / (1280 * 720));
            const h = p.length / 4 / w;
            let code = 0;
            for (let bit = 0; bit < 12; bit++) {
              const x = Math.floor(((bit + 0.5) * w) / 12);
              if (p[(Math.floor((h * 7) / 8) * w + x) * 4] > 128) code |= 1 << bit;
            }
            out.push(code);
          }
          return out;
        },
        { frames, FRAME },
      );
    /** The source time and frame the keys give at each of `frames`, by core's own curves. */
    const wanted = (keys, frames) =>
      page.evaluate(
        async ({ core, keys, frames, FRAME }) => {
          const { keyedTime } = await import(core);
          return frames.map((n) =>
            Math.floor(keyedTime(keys, n * FRAME, 8 * 705_600_000 - 1) / FRAME),
          );
        },
        {
          core: CORE,
          keys,
          frames,
          FRAME,
        },
      );
    const wrong = (a, b) => a.flatMap((v, i) => (v === b[i] ? [] : [`${i}: ${v} not ${b[i]}`]));

    // On from the Speed tab: one undo step, and every frame as it was.
    const some = [0, 1, 37, 88, 150, 239];
    check((await numbers(some)).join() === some.join(), "the footage does not show its numbers");
    let before = await steps();
    await inspectorTab(page, "Speed");
    const mode = page.getByRole("group", { name: "Speed mode" });
    await mode.getByRole("button", { name: "Remap" }).click();
    await oneMore(before, "turning the remap on");
    check((await numbers(some)).join() === some.join(), "turning the remap on changed a frame");

    // A source time typed at 3 s makes a key there.
    await page.evaluate(
      (t) => window.renderlyTimeline["options"].view.set({ playhead: t }),
      3 * SECOND,
    );
    before = await steps();
    const field = page.getByRole("textbox", { name: "Source time value", exact: true });
    await field.fill("6");
    await field.press("Enter");
    await oneMore(before, "typing a source time");
    let keys = await keysNow();
    check(
      keys.length === 3 && keys[1].t === 3 * SECOND && keys[1].v === 6 * SECOND,
      `keys after typing: ${JSON.stringify(keys)}`,
    );
    check((await numbers([90]))[0] === 180, "3 s does not show 6 s of the source");
    await shots(page, page.locator("body"), "remap-speed-tab");

    // The graph editor, opened on it: a key dragged down, then Escape in a second drag.
    await page.getByRole("button", { name: "Edit in the graph" }).click();
    await page.evaluate(() => window.renderlyActions.run("graph.valueGraph"));
    await until(page, () => window.renderlyGraph?.pointAt(1) != null);
    const dragKey = async (index, dx, dy, side, end = "up") => {
      const from = await page.evaluate(
        ([i, side]) => window.renderlyGraph.pointAt(i, side),
        [index, side],
      );
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++)
        await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
      if (end === "escape") await page.keyboard.press("Escape");
      await page.mouse.up();
    };
    before = await steps();
    await dragKey(1, 30, 60);
    await oneMore(before, "dragging a key");
    const dragged = await keysNow();
    check(
      dragged[1].t > keys[1].t && dragged[1].v < keys[1].v && dragged[1].v % FRAME === 0,
      `the drag moved the key to ${JSON.stringify(dragged[1])}`,
    );
    before = await steps();
    await dragKey(1, -40, -40, undefined, "escape");
    check((await steps()) === before, "a cancelled drag made an undo step");
    check(JSON.stringify(await keysNow()) === JSON.stringify(dragged), "Escape kept a change");
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    check(
      JSON.stringify(await keysNow()) === JSON.stringify(keys),
      "undo did not restore the keys",
    );

    // A whole ride: eased forwards, held, back by a curve, a fast stretch, a slow one to the end.
    const ride = [
      [0, 1, "bezier"],
      [2, 4, "hold"],
      [2.5, 4, "bezier"],
      [4.5, 1.5, "linear"],
      [5.5, 7, "linear"],
      [8, 6, "linear"],
    ];
    for (const t of [3 * SECOND, 8 * SECOND])
      await dispatch({
        type: "keyframe.remove",
        payload: { clips: [id], component: "remap", fields: ["time"], time: t },
      });
    for (const [t, v, ease] of ride) {
      const at = { clips: [id], component: "remap", fields: ["time"], time: t * SECOND };
      if (t > 0) await dispatch({ type: "keyframe.add", payload: at });
      await dispatch({
        type: "keyframe.set",
        payload: {
          clip: id,
          component: "remap",
          field: "time",
          time: t * SECOND,
          value: v * SECOND,
          ease,
        },
      });
    }
    keys = await keysNow();
    check(keys.length === ride.length, `the ride has ${keys.length} keys`);

    // The speed graph: the out handle of the key at 2.5 s, one undo step.
    await page.evaluate(() => window.renderlyActions.run("graph.speedGraph"));
    await until(page, () => window.renderlyGraph?.pointAt(2, "out") != null);
    before = await steps();
    await dragKey(2, 20, 25, "out");
    await oneMore(before, "dragging a speed handle");
    check(JSON.stringify(await keysNow()) !== JSON.stringify(keys), "the handle did nothing");
    await shots(page, page.locator("body"), "remap-speed-graph");
    await page.evaluate(() => window.renderlyActions.run("graph.valueGraph"));
    await shots(page, page.locator("body"), "remap-value-graph");
    await page.evaluate(() => window.renderlyActions.run("graph.toggle"));
    await until(page, () => {
      const { cached, pending } = window.renderlyTimeline.thumbnailStats;
      return cached > 0 && pending === 0;
    });
    await shots(page, page.locator("body"), "remap-timeline");
    keys = await keysNow();

    // Every one of the 240 frames, at rest.
    const all = Array.from({ length: 240 }, (_, n) => n);
    const want = await wanted(keys, all);
    const shownWrong = wrong(await numbers(all), want);
    check(shownWrong.length === 0, `frames off: ${shownWrong.slice(0, 12).join("; ")}`);
    const backwards = want.filter((v, i) => i > 0 && v < want[i - 1]).length;
    const held = want.filter((v, i) => i > 0 && v === want[i - 1]).length;

    // The same frames in an exported file, and the pixels of some.
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("outside", { create: true });
      const handle = await dir.getFileHandle("remap.mp4", { create: true });
      const exports = window.renderlyExports;
      const { done } = exports.start(
        {
          kind: "video",
          preset: "hd",
          container: "mp4",
          videoCodec: "avc",
          size: 1080,
          rate: "sequence",
          quality: "high",
          videoMbps: 16,
          audioCodec: "aac",
          audioKbps: 192,
          audioFormat: "wav",
          gifWidth: 480,
          gifFps: 15,
          captions: "burn",
          sidecar: "none",
        },
        null,
        handle,
      );
      const result = await done;
      if (!result.ok) throw new Error(JSON.stringify(result));
    });
    const lab2 = await openLab(context);
    const written = await lab2.evaluate(() => mediaLab.readNumbers("remap.mp4"));
    await lab2.close();
    check(written.length === 240, `the export has ${written.length} frames`);
    const exportWrong = wrong(written, want);
    check(exportWrong.length === 0, `exported frames off: ${exportWrong.slice(0, 12).join("; ")}`);
    await page.bringToFront();
    const pixels = await page.evaluate(async (FRAME) => {
      const worst = [];
      for (const n of [10, 70, 100, 130, 150, 200]) {
        const shown = await window.renderlyViewer.preview.readFrame(n * FRAME);
        const exported = await window.renderlyExports.exportPixels(n * FRAME);
        worst.push(shown.reduce((m, v, i) => Math.max(m, Math.abs(v - exported[i])), 0));
      }
      return worst;
    }, FRAME);
    check(
      pixels.every((m) => m === 0),
      `the export differs from the preview by ${pixels}`,
    );

    // Sound: the tone is the source's at the keyed moment (pitch kept), silent while held, and
    // the preview's samples are the export's.
    const mix = await page.evaluate(() => window.renderlyViewer.compareMix(0, 7.5));
    check(
      mix.peak > 0.1 && mix.maxDifference <= 1e-6,
      `sound: peak ${mix.peak}, preview against export ${mix.maxDifference}`,
    );
    const heard = await page.evaluate(
      async ({ core, keys }) => {
        const { keyedTime } = await import(core);
        const S = 705_600_000;
        const { left, first } = await window.renderlyViewer.captureMix(0, 7.5);
        return [0.5, 1, 1.5, 2.25, 3, 3.5, 4, 5, 6, 7].map((t) => {
          // The tone over 100 ms around t, by its upward zero crossings (interpolated).
          const from = Math.round((t - 0.05) * 48_000) - first;
          const crossings = [];
          let peak = 0;
          for (let i = from; i < from + 4800; i++) {
            peak = Math.max(peak, Math.abs(left[i]));
            if (left[i] <= 0 && left[i + 1] > 0)
              crossings.push(i + left[i] / (left[i] - left[i + 1]));
          }
          const hz =
            ((crossings.length - 1) * 48_000) / (crossings[crossings.length - 1] - crossings[0]);
          return { t, peak, at: (hz - 400) / 200, want: keyedTime(keys, t * S) / S };
        });
      },
      {
        core: CORE,
        keys,
      },
    );
    log(
      `  heard: ${heard.map((h) => `${h.t}s ${h.peak < 0.01 ? "silent" : h.at.toFixed(3)}/${h.want.toFixed(3)}`).join(", ")}`,
    );
    for (const h of heard)
      if (h.t === 2.25) check(h.peak < 0.001, `held, the sound peaks at ${h.peak}`);
      else
        check(
          h.peak > 0.05 && Math.abs(h.at - h.want) < 0.06,
          `at ${h.t} s the sound is the source's at ${h.at.toFixed(3)} s, not ${h.want.toFixed(3)}`,
        );

    // Playing, what is on screen is the frame for the playhead.
    const played = await page.evaluate(
      async ({ core, keys, FRAME }) => {
        const { keyedTime } = await import(core);
        const view = window.renderlyTimeline["options"].view;
        view.set({ playhead: 0 });
        await window.renderlyViewer.settled();
        const screen = document.querySelector(".viewer__stage canvas");
        const small = new OffscreenCanvas(960, 540);
        const g = small.getContext("2d", { willReadFrequently: true });
        const seen = [];
        window.renderlyActions.run("playback.toggle");
        const S = 705_600_000;
        while (view.get().playhead < 7.5 * S) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const { playhead, playing } = view.get();
          if (!playing && playhead > 0) break;
          g.drawImage(screen, 0, 0, 960, 540);
          const row = g.getImageData(0, 67, 960, 1).data;
          let code = 0;
          for (let bit = 0; bit < 12; bit++) if (row[(bit * 80 + 40) * 4] > 128) code |= 1 << bit;
          // Right when it is the frame of the playhead or of up to 3 timeline frames beside it.
          const n = Math.floor(playhead / FRAME);
          const near = [-3, -2, -1, 0, 1, 2, 3].map((d) =>
            Math.floor(keyedTime(keys, Math.max(0, n + d) * FRAME, 8 * S - 1) / FRAME),
          );
          seen.push([n, code, code >= Math.min(...near) && code <= Math.max(...near)]);
        }
        const { dropped } = window.renderlyViewer.stats;
        window.renderlyActions.run("playback.toggle");
        return { refreshes: seen.length, off: seen.filter((s) => !s[2] && s[0] > 10), dropped };
      },
      {
        core: CORE,
        keys,
        FRAME,
      },
    );
    log(
      `  played: ${played.refreshes} refreshes, ${played.off.length} off, ${played.dropped} dropped`,
    );
    check(
      played.refreshes > 100 && played.off.length <= played.refreshes / 50,
      `playing, ${played.off.length} of ${played.refreshes} refreshes showed another frame: ${JSON.stringify(played.off.slice(0, 10))}`,
    );

    // Off again: one undo step, and undoing everything restores what was there.
    await inspectorTab(page, "Speed");
    before = await steps();
    await mode.getByRole("button", { name: "Constant" }).click();
    await oneMore(before, "removing the remap");
    check((await keysNow()) === null, "the remap is still there");
    const ends = await numbers([0, 239]);
    check(
      Math.abs(ends[0] - 30) <= 1 && Math.abs(ends[1] - 180) <= 1,
      `after removing it the ends show ${ends}`,
    );
    await page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      while (store.undoLabels.length > 1) store.undo();
    });
    check((await numbers(some)).join() === some.join(), "undo did not restore the footage");
    return `240 of 240 frames right at rest and in the exported file (${held} held, ${backwards} backwards), pixels equal (max 0); sound within ${Math.max(...heard.filter((h) => h.peak > 0.01).map((h) => Math.abs(h.at - h.want) * 1000)).toFixed(0)} ms of the source's moment, silent held, preview equals export (${mix.maxDifference}); played ${played.refreshes} refreshes, ${played.off.length} off; each edit one undo step`;
  },

  async "time remap: a compound shows its frames at the mapped times, forwards, held, backwards and nested"({
    context,
  }) {
    const FRAME = SECOND / 30;
    const lab = await openLab(context);
    const folder = await lab.evaluate(async () => {
      await mediaLab.makeLongGop("numbers.mp4", {
        seconds: 8,
        width: 1280,
        height: 720,
        fps: 30,
        gop: 1,
        sweep: true,
      });
      const folder = await mediaLab.createProject("Remapped compound");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["numbers.mp4"]);
      await mediaLab.close();
      return folder;
    });
    await lab.close();
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    // Inside: numbered footage, turning by keys under an effect that moves with time, cut to the
    // same footage backwards; above it a text fading in, and footage moving across in a compound of
    // its own, which is remapped too.
    const clip = await page.evaluate(
      async ({ core, S }) => {
        const { createId } = await import(core);
        const { store, view } = window.renderlyTimeline["options"];
        const run = (type, payload) => {
          const result = store.dispatch({ type, payload });
          if (!result.ok) throw new Error(`${type}: ${JSON.stringify(result.error)}`);
        };
        const sequence = store.project.sequences[0].id;
        const media = store.project.media[0].id;
        const id = () => createId();
        const [v1, v2, words, a, b, small, text] = Array.from({ length: 7 }, id);
        run("track.add", { sequence, kind: "video", id: v1 });
        run("track.add", { sequence, kind: "video", id: v2 });
        run("track.add", { sequence, kind: "text", id: words });
        const made = (id, start, duration, from) => ({
          id,
          media,
          start: start * S,
          duration: duration * S,
          in: from * S,
        });
        run("clip.add", { track: v1, clips: [made(a, 0, 3, 1), made(b, 3, 3, 2)] });
        run("clip.reverse", { clips: [b], reversed: true });
        run("clip.add", { track: v2, clips: [made(small, 1, 4, 4)] });
        const key = (clip, field, value, time) =>
          run("component.setMany", {
            clips: [clip],
            component: "transform",
            field,
            value,
            time: time * S,
            record: true,
          });
        key(a, "rotation", 0, 0);
        key(a, "rotation", 30, 3);
        key(small, "scale", [0.3, 0.3], 1);
        key(small, "position", [-0.3, 0.3], 1);
        key(small, "position", [0.3, 0.3], 5);
        run("effect.add", {
          clips: [a],
          id: id(),
          pack: "builtin.effects",
          item: "vhs-tape",
          version: "1.0.0",
        });
        run("text.add", {
          track: words,
          id: text,
          start: 0,
          duration: 6 * S,
          content: "Remap",
          position: [0, -0.2],
        });
        key(text, "opacity", 0, 0);
        key(text, "opacity", 1, 6);
        const inner = id();
        run("compound.make", { clips: [small], sequence: id(), clip: inner });
        const ride = (clip, start, keys) => {
          run("clip.remap", { clips: [clip], on: true });
          const at = { component: "remap", field: "time" };
          for (const [t, value, ease] of keys) {
            const time = (start + t) * S;
            run("keyframe.add", { clips: [clip], component: "remap", fields: ["time"], time });
            run("keyframe.set", { clip, ...at, time, value: value * S, ease });
          }
        };
        ride(inner, 1, [
          [0, 0.5, "bezier"],
          [2, 3.5, "linear"],
          [4, 0.5, "linear"],
        ]);
        const clips = store.project.sequences
          .find((s) => s.id === sequence)
          .tracks.flatMap((track) => track.clips.map((c) => c.id));
        const outer = id();
        run("compound.make", { clips, sequence: id(), clip: outer });
        window.remapCompound = () =>
          ride(outer, 0, [
            [0, 0.2, "bezier"],
            [1.5, 4.2, "hold"],
            [2, 4.2, "bezier"],
            [4, 0.5, "linear"],
            [5, 5.5, "linear"],
            [6, 3, "linear"],
          ]);
        view.set({ selection: [outer], playhead: 0 });
        return outer;
      },
      { core: CORE, S: SECOND },
    );
    await until(page, () =>
      window.renderlyEffects.runnable().has("builtin.effects/vhs-tape@1.0.0"),
    );
    await page.evaluate(() => window.renderlyViewer.settled());

    const frames = Array.from({ length: 60 }, (_, i) => i * 3);
    const result = await page.evaluate(
      async ({ core, frames, FRAME, clip }) => {
        const { keyedTime } = await import(core);
        const { store } = window.renderlyTimeline["options"];
        const read = async (t) => {
          await window.renderlyViewer.settled();
          return window.renderlyViewer.preview.readFrame(t);
        };
        const steps = store.undoLabels.length;
        window.remapCompound();
        const made = store.undoLabels.length - steps;
        const keys = store.project.sequences
          .flatMap((s) => s.tracks.flatMap((t) => t.clips))
          .find((c) => c.id === clip)
          .components.find((c) => c.type === "remap").keys.time;
        const times = frames.map((n) => keyedTime(keys, n * FRAME));
        const worst = (a, b) => {
          let max = 0;
          let off = 0;
          let one = 0;
          for (let i = 0; i < a.length; i++) {
            const d = Math.abs(a[i] - b[i]);
            if (d > 1) off++;
            else if (d === 1) one++;
            max = Math.max(max, d);
          }
          return { max, off: off / a.length, one, length: a.length };
        };
        const exported = [];
        // Played once first: the first play can drop out for a moment where the sound runs fast and
        // turns round before its file has been read (seen in a 32-bit browser, 2026-12-13).
        await window.renderlyViewer.compareMix(0, 5.5);
        const mix = await window.renderlyViewer.compareMix(0, 5.5);
        const off = [];
        let changes = 0;
        let last = null;
        // Ten frames at a time: all of them at once are 500 MB, past a 32-bit browser's page.
        for (let from = 0; from < frames.length; from += 10) {
          const kept = [];
          for (const n of frames.slice(from, from + 10)) {
            const shown = await read(n * FRAME);
            if (kept.push(shown) === 5)
              exported.push(worst(shown, await window.renderlyExports.exportPixels(n * FRAME)));
            if (last && worst(shown, last).max > 20) changes++;
            last = shown;
          }
          // Without the remap, the compound's own frames at those times.
          for (let i = 0; i < made; i++) store.undo();
          for (const [k, shown] of kept.entries()) {
            const t = times[from + k];
            const d = worst(shown, await read(t));
            // Golden frames' tolerance: within a step on all but 0.01% of pixels.
            if (d.off > 0.0001) off.push({ frame: frames[from + k], at: t / 705_600_000, ...d });
          }
          for (let i = 0; i < made; i++) store.redo();
        }
        return { off, exported, mix, changes, times: times.map((t) => t / 705_600_000) };
      },
      { core: CORE, frames, FRAME, clip },
    );
    check(
      result.off.length === 0,
      `frames differ from the compound's at the mapped time: ${JSON.stringify(result.off.slice(0, 6))} of ${result.off.length}`,
    );
    check(result.changes > 30, `only ${result.changes} of the frames changed: nothing to compare`);
    check(
      // Golden frames' tolerance, as on Direct3D 11 a few values can be a step off (decision 0028).
      result.exported.every((d) => d.max <= 1 && d.one <= d.length * 0.0001),
      `the export differs from the preview: ${JSON.stringify(result.exported)}`,
    );
    check(
      result.mix.peak > 0.05 && result.mix.maxDifference <= 1e-6,
      `sound: peak ${result.mix.peak}, preview against export ${result.mix.maxDifference}`,
    );
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ playhead: 705_600_000 }),
    );
    await page.evaluate(() => window.renderlyViewer.settled());
    await inspectorTab(page, "Speed");
    await until(page, () => {
      const { cached, pending } = window.renderlyTimeline.thumbnailStats;
      return cached > 0 && pending === 0;
    });
    await shots(page, page.locator("body"), "remap-compound");
    return `${frames.length} frames equal the compound's at the mapped times (footage, backwards footage, an effect, a text, a remapped compound inside), ${result.changes} of them new pictures; export equals preview (at most ${Math.max(...result.exported.map((d) => d.one))} values a step off), sound equal (${result.mix.maxDifference}, ${result.mix.lanes} lanes)`;
  },

  async "reverse copies: 4K footage played backwards is copied in the background, played from the copy, and exported from the original"({
    context,
  }) {
    const FPS = 60;
    const lab = await openLab(context);
    const folder = await lab.evaluate(async () => {
      await mediaLab.makeLongGop("back4k.mp4", {
        seconds: 12,
        width: 3840,
        height: 2160,
        fps: 60,
        gop: 2,
      });
      const folder = await mediaLab.createProject("Backwards");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["back4k.mp4"]);
      await mediaLab.close();
      return folder;
    });
    let page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    // Source 6 to 11 s, played backwards.
    const id = await page.evaluate((fps) => {
      const t = window.renderlyTimeline;
      const store = t["options"].store;
      const S = 705_600_000;
      const run = (type, payload) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) throw new Error(result.error.message);
      };
      run("sequence.set", { sequence: t.sequence.id, fps: [fps, 1] });
      t.addMedia(t["project"].media[0], 0, null);
      const clip = t.sequence.tracks[0].clips[0];
      run("clip.trim", { clips: [clip.id], edge: "end", delta: -S });
      run("clip.trim", { clips: [clip.id], edge: "start", delta: 6 * S });
      t["options"].view.set({ selection: [clip.id], playhead: 0 });
      return clip.id;
    }, FPS);
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyActions.run("clip.reverse"));
    const frames = [0, 100, 299];
    const atRest = () =>
      page.evaluate(
        async ({ frames, fps }) => {
          await window.renderlyViewer.settled();
          const F = 705_600_000 / fps;
          const hashes = [];
          for (const k of frames) {
            const bytes = await window.renderlyViewer.preview.readFrame(Math.round(k * F));
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            hashes.push([...digest].map((b) => b.toString(16)).join(""));
          }
          return hashes;
        },
        { frames, fps: FPS },
      );
    const jobs = () =>
      page.evaluate(() =>
        JSON.parse(
          JSON.stringify(
            window.renderlyExports.jobs.list().filter((job) => job.kind === "reverse"),
          ),
        ),
      );
    await until(
      page,
      () =>
        window.renderlyExports.jobs
          .list()
          .some((j) => j.kind === "reverse" && ["done", "failed"].includes(j.state)),
      null,
      { timeout: 120_000 },
    );
    const [job, ...others] = await jobs();
    check(job.state === "done", `the copy ended ${job.state}: ${JSON.stringify(job.result)}`);
    check(others.length === 0, "more than one copy was made");
    // Source 5 to 12 s: the clip's 6 to 11 with half a second more, on the 5 s grid.
    check(job.progress.total === 420, `the copy has ${JSON.stringify(job)} frames, not 420`);

    // The copy's frames are the source's, at the source's times.
    const lab2 = await openLab(context);
    const compared = await lab2.evaluate(async (folder) => {
      const walk = async (dir, path) => {
        for await (const entry of dir.values()) {
          if (entry.kind === "directory") {
            const found = await walk(entry, `${path}/${entry.name}`);
            if (found) return found;
          } else if (entry.name.endsWith(".entry")) return `${path}/${entry.name}`;
        }
        return null;
      };
      let dir = await navigator.storage.getDirectory();
      const base = `projects/${folder}/cache/analysis/reverse`;
      for (const part of base.split("/")) dir = await dir.getDirectoryHandle(part);
      return mediaLab.compareProxy("back4k.mp4", await walk(dir, base), 5);
    }, folder);
    await lab2.close();
    log(`  copy: ${JSON.stringify(compared)} in ${job.ms} ms`);
    check(compared.proxyFrames === 420 && compared.decoded === 420, "the copy lacks frames");
    check(compared.proxyKeys === 420, "the copy is not all key frames");
    check(compared.maxTimeDiff < 1e-9, `the copy's frame times are off by ${compared.maxTimeDiff}`);
    check(compared.codesWrong === 0, `${compared.codesWrong} frames of the copy are another frame`);
    check(compared.width === 1920 && compared.height === 1080, "the copy is not 1920×1080");

    // Plays 4 s and reads the frame number off the screen at every refresh.
    await page.bringToFront();
    const play = () =>
      page.evaluate(async (fps) => {
        const view = window.renderlyTimeline["options"].view;
        view.set({ playhead: 0 });
        await window.renderlyViewer.settled();
        const screen = document.querySelector(".viewer__stage canvas");
        const small = new OffscreenCanvas(960, 540);
        const g = small.getContext("2d", { willReadFrequently: true });
        // The frame number `makeLongGop` draws: twelve bars across the top quarter.
        const code = () => {
          const row = g.getImageData(0, 67, 960, 1).data;
          let n = 0;
          for (let bit = 0; bit < 12; bit++) if (row[(bit * 80 + 40) * 4] > 128) n |= 1 << bit;
          return n;
        };
        const seen = [];
        window.renderlyActions.run("playback.toggle");
        const S = 705_600_000;
        while (view.get().playhead < 4 * S) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const { playhead, playing } = view.get();
          if (!playing && playhead > 0) break;
          g.drawImage(screen, 0, 0, 960, 540);
          seen.push([playhead, code()]);
        }
        const { dropped, late } = window.renderlyViewer.stats;
        window.renderlyActions.run("playback.toggle");
        // Playing backwards, the picture is the source's at the media's end less the clip's time.
        const t0 = window.renderlyTimeline;
        const clip = t0.sequence.tracks[0].clips[0];
        const last = t0["project"].media[0].duration - clip.in;
        const want = (t) => Math.ceil(((last - t) / S) * fps - 0.01) - 1;
        const off = seen.filter(([t]) => t > S / 2).map(([t, code]) => Math.abs(want(t) - code));
        return { refreshes: seen.length, worst: Math.max(...off), dropped, late };
      }, FPS);
    const copied = await play();
    log(`  played from the copy: ${JSON.stringify(copied)}`);
    check(copied.worst <= 3, `the picture was ${copied.worst} frames away from the playhead`);

    // At rest and in an export the picture is the original's, copy or no copy.
    const withCopy = await atRest();
    const matches = await page.evaluate(
      async ({ frames, fps }) => {
        const worst = [];
        for (const k of frames) {
          const t = Math.round((k * 705_600_000) / fps);
          const shown = await window.renderlyViewer.preview.readFrame(t);
          const exported = await window.renderlyExports.exportPixels(t);
          worst.push(shown.reduce((m, v, i) => Math.max(m, Math.abs(v - exported[i])), 0));
        }
        return worst;
      },
      { frames, fps: FPS },
    );
    check(
      matches.every((m) => m === 0),
      `the export differs from the preview by ${matches}`,
    );

    // Opened again: the copy is found, and no job runs.
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ playhead: 0 }));
    await page.goto("about:blank");
    page = await openEditor(context, folder, page);
    const reopened = Date.now();
    await until(page, () => window.renderlyReverse?.list().some((c) => c.file !== null), null, {
      timeout: 20_000,
    });
    const found = Date.now() - reopened;
    check((await jobs()).length === 0, "the copy was made again");

    // Without the copy: the same pictures at rest, so nothing at rest came from it.
    await page.evaluate(() => window.renderlyReverse.dispose());
    const without = await page.evaluate(async () => {
      const copies = window.renderlyReverse;
      copies.covering = () => null;
      await window.renderlyViewer.settled();
      await window.renderlyViewer.sync();
      return true;
    });
    check(without, "the copies were not switched off");
    const alone = await atRest();
    check(
      alone.every((h, i) => h === withCopy[i]),
      "a picture at rest depends on the copy",
    );
    await page.bringToFront();
    const live = await play();
    log(`  played from the original: ${JSON.stringify(live)}`);
    return `a 7 s 4K60 copy in ${(job.ms / 1000).toFixed(1)} s (${(compared.bytes / 1e6).toFixed(1)} MB), 420 of 420 frames right; played within ${copied.worst} frames of the playhead, ${copied.dropped} dropped (from the original: ${live.worst}, ${live.dropped}); preview at rest equals export (max 0) and does not read the copy; found again ${found} ms after opening; clip ${id}`;
  },

  async "scopes: four scopes and the magnifier"({ context }) {
    const folder = await projectWith(context, "Scopes", [["a.webm", 8, "a", true]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ selection: [], playhead: 705_600_000 });
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyActions.run("layout.colour"));
    for (const kind of ["histogram", "parade"])
      await page.evaluate((id) => window.renderlyActions.run(id), `scopes.${kind}`);
    await until(page, () => (window.renderlyScopes?.received ?? 0) > 0, null, { timeout: 10_000 });
    await page.evaluate(() => window.renderlyActions.run("viewer.magnifier"));
    const stage = await page.locator(".viewer__stage").boundingBox();
    await page.mouse.move(stage.x + stage.width * 0.4, stage.y + stage.height * 0.45);
    await until(page, () => document.querySelector(".viewer__magnifier") !== null);
    await page.waitForTimeout(300);
    await shots(page, page.locator("body"), "scopes");
    const reading = await page.locator(".viewer__magnifier").textContent();
    check(/R \d+ G \d+ B \d+/.test(reading ?? ""), `magnifier reads "${reading}"`);
    await page.evaluate(() => window.renderlyActions.run("viewer.magnifier"));

    // Playing: every presented frame gets its scopes, each costing under 1 ms (GPU timer queries
    // where the browser has them, else the worker's CPU time).
    const play = async () => {
      await page.evaluate(() => {
        window.renderlyTimeline["options"].view.set({ playhead: 0 });
        window.scopeReports = [];
        window.scopeTimer = setInterval(() => {
          const stats = window.renderlyViewer.stats;
          if (stats && stats !== window.scopeReports.at(-1)?.stats)
            window.scopeReports.push({ stats, received: window.renderlyScopes?.received ?? 0 });
        }, 50);
      });
      await page.getByRole("button", { name: "Play", exact: true }).click();
      await until(page, () => window.renderlyTimeline["options"].view.get().playhead > 0);
      await until(page, () => !window.renderlyTimeline["options"].view.get().playing, null, {
        timeout: 20_000,
      });
      return page.evaluate(() => {
        clearInterval(window.scopeTimer);
        return window.scopeReports;
      });
    };
    await play(); // warm-up: decoders and shaders start
    const reports = await play();
    // Reports a whole second inside playback: the first and last cover its start and end.
    const inner = reports.slice(2, -1);
    check(inner.length >= 3, `only ${inner.length} reports while playing`);
    const rates = inner.map((r) => ({ fps: r.stats.fps, scopes: r.stats.scopes.frames }));
    const s = inner.map((r) => r.stats.scopes);
    const mean = (k) => s.reduce((a, x) => a + (x[k] ?? 0), 0) / s.length;
    const max = (k) => Math.max(...s.map((x) => x[k] ?? 0));
    const gpu = s.every((x) => x.gpuMeanMs !== null);
    for (const r of rates)
      check(
        r.scopes >= Math.floor(r.fps * 0.9),
        `scopes ran ${r.scopes} times in a second showing ${r.fps} fps`,
      );
    const cost = gpu ? mean("gpuMeanMs") : mean("cpuMeanMs");
    check(cost < 1, `scopes cost ${cost.toFixed(3)} ms a frame`);
    const received = inner.at(-1).received - inner[0].received;

    // Hidden: no scope work at all.
    await page.evaluate(() => window.renderlyActions.run("layout.scopes"));
    await until(page, () => window.renderlyScopes === undefined);
    const hidden = (await play()).slice(1);
    check(
      hidden.every((r) => r.stats.scopes.frames === 0),
      `hidden scopes still ran: ${hidden.map((r) => r.stats.scopes.frames)}`,
    );
    const memory = hidden.at(-1).stats.memory.usedMB;
    return (
      `${rates.map((r) => `${r.scopes}/${r.fps}`).join(" ")} scopes/fps a second, ` +
      `${received} frames received; GPU ${
        gpu
          ? `${mean("gpuMeanMs").toFixed(3)} ms mean, ` + `${max("gpuMaxMs").toFixed(3)} max`
          : "timer queries unavailable"
      }; CPU ` +
      `${mean("cpuMeanMs").toFixed(3)} ms mean, ${max("cpuMaxMs").toFixed(3)} max; ` +
      `${s.reduce((a, x) => a + x.skipped, 0)} skipped, exact ${s[0].exact}; ` +
      `hidden: 0 scope frames, GPU memory ${memory} MB`
    );
  },

  async "HUD while playing; preview quality 1/2 and 1/4, export still full size"({ context }) {
    const folder = await projectWith(context, "Hud", [["a.webm", 4, "a", true]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ selection: [] });
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    // A title over the clip (S4.3): the HUD counts its layer, glyphs and time.
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    await page.getByRole("button", { name: "Performance overlay" }).click();
    const hud = page.getByRole("group", { name: "Performance" });
    await hud.waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await until(
      page,
      () => {
        const fps = parseFloat(document.querySelector('[data-hud="fps"]')?.textContent ?? "0");
        const decode = document.querySelector('[data-hud="decode"]')?.textContent ?? "";
        const text = document.querySelector('[data-hud="text"]')?.textContent ?? "";
        return fps > 25 && !decode.endsWith(" 0 a second") && /^1 layer, [1-9]/.test(text);
      },
      null,
      { timeout: 10_000 },
    );
    const textStats = await page.evaluate(() => window.renderlyViewer.stats?.text);
    check(
      textStats.layers > 0 && textStats.glyphs > 0 && textStats.frameMs > 0,
      `text stats ${JSON.stringify(textStats)}`,
    );
    const values = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll("[data-hud]")].map((el) => [el.dataset.hud, el.textContent]),
      ),
    );
    await shots(page, page.locator(".viewer__stage"), "hud");
    await page.getByRole("button", { name: "Pause", exact: true }).click();

    const seq = await page.evaluate(() => ({
      width: window.renderlyTimeline.sequence.width,
      height: window.renderlyTimeline.sequence.height,
    }));
    const choose = async (label) => {
      await page.getByRole("button", { name: /^Quality: / }).click();
      await page.getByRole("menuitem", { name: label }).click();
    };
    const working = (w) =>
      until(page, (w) => window.renderlyViewer.stats?.working.width === w, w, { timeout: 5000 });
    await choose("Preview quality: 1/2");
    await working(seq.width / 2);
    await choose("Preview quality: 1/4");
    await working(seq.width / 4);
    await until(page, () =>
      document.querySelector('[data-hud="size"]')?.textContent?.includes("1/4"),
    );
    // The frame at the playhead exported as a PNG renders at the sequence size anyway.
    await page.evaluate(() => (window.saveAs = "frame.png"));
    const before = await page.evaluate(() => window.renderlyExports.jobs.list().length);
    await page.keyboard.press("Control+Shift+E");
    await until(page, (n) => window.renderlyExports.jobs.list().length > n, before);
    await until(page, () => window.renderlyExports.jobs.list()[0].state === "done", null, {
      timeout: 30_000,
    });
    const size = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (
        await (await root.getDirectoryHandle("outside")).getFileHandle("frame.png")
      ).getFile();
      const bitmap = await createImageBitmap(file);
      return [bitmap.width, bitmap.height];
    });
    check(size[0] === seq.width && size[1] === seq.height, `the PNG is ${size}, not full size`);
    // The export opened the Jobs list, which may lie over the viewer's buttons since the toolbar
    // gained Report a problem (R.6). Closed directly: Escape is the editor's, and the Jobs button
    // reopens a list that light dismiss has just closed on pointerdown.
    await page.evaluate(() =>
      document.querySelector('.r-popover[aria-label="Jobs"]:popover-open')?.hidePopover(),
    );
    await page.getByRole("dialog", { name: "Jobs" }).waitFor({ state: "hidden", timeout: 5000 });
    await choose("Preview quality: Full");
    await working(seq.width);
    check(
      (await page.evaluate(() => localStorage.getItem("renderly:preview-quality:v1"))) === "1",
      "the quality choice was not kept",
    );
    return `HUD ${JSON.stringify(values)}; 1/2 and 1/4 rendered at ${seq.width / 2} and ${seq.width / 4} wide; PNG at 1/4 preview: ${size.join("×")}`;
  },

  async "diagnostics: nothing is sent until turned on, then scrubbed reports"({ context }) {
    // A diagnostics address of the test's own, caught here (docs/decisions/0024-diagnostics.md).
    const sent = [];
    await context.route("**/__diagnostics-test", async (route) => {
      sent.push(JSON.parse(route.request().postData() ?? "null"));
      await route.fulfill({ status: 204 });
    });
    const query = "?diagnostics=/__diagnostics-test&diagnostics-ask";
    // Not watched: this page throws on purpose, and those errors are what is checked.
    const page = await context.newPage();
    await page.goto(`${BASE}/${query}`);
    const banner = page.getByRole("region", { name: "Diagnostics" });
    await banner.waitFor({ timeout: 10_000 });
    // Not chosen yet: recorded in the tab, never sent.
    await page.evaluate(() =>
      setTimeout(() => {
        throw new Error("Cannot read C:\\Users\\Pat\\beach.mp4");
      }),
    );
    await until(page, () => window.renderlyDiagnostics.preview().events.length === 1);
    check(!(await page.evaluate(() => window.renderlyDiagnostics.send())), "sent before asked");
    // "No thanks" is kept: no banner after a reload, still nothing sent.
    await banner.getByRole("button", { name: "No thanks" }).click();
    await page.reload();
    await until(page, () => window.appReadyAt !== undefined);
    check((await banner.count()) === 0, "the banner came back after No thanks");
    check(!(await page.evaluate(() => window.renderlyDiagnostics.send())), "sent after No thanks");
    check(sent.length === 0, `${sent.length} reports reached the address while off`);

    // Turned on from the editor's dialog, in a project.
    const folder = await projectWith(context, "Pat holiday", [["a.webm", 1, "a", false]]);
    await page.goto(`${BASE}/${query}#/project/browser/${folder}`);
    await until(page, () => window.renderlyActions !== undefined && window.renderlyViewer, null, {
      timeout: 20_000,
    });
    await page.evaluate(() => window.renderlyActions.run("help.diagnostics"));
    const dialog = page.getByRole("dialog", { name: "Diagnostics" });
    await dialog.getByRole("switch").check();
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => {
      const a = window.renderlyActions;
      a.run("timeline.zoomIn");
      a.run("timeline.zoomIn");
      setTimeout(() => {
        throw new Error('No font named "Pat Handwriting" in /home/pat/fonts/pat.ttf');
      });
    });
    await until(page, () => window.renderlyDiagnostics.preview().events.length > 0);
    const shown = await page.evaluate(() => JSON.stringify(window.renderlyDiagnostics.preview()));
    check(await page.evaluate(() => window.renderlyDiagnostics.send()), "nothing was sent when on");
    const deadline = Date.now() + 5000;
    while (sent.length < 1 && Date.now() < deadline) await page.waitForTimeout(50);
    check(sent.length === 1, `${sent.length} reports after the first send`);
    const [first] = sent;
    check(JSON.stringify(first) === shown, "the report sent differs from the one shown");
    check(first.seq === 1 && first.env?.browser, `first report: ${JSON.stringify(first)}`);
    check(first.actions["timeline.zoomIn"] === 2, `actions: ${JSON.stringify(first.actions)}`);
    const text = JSON.stringify(first);
    check(!/\bpat\b|holiday|beach|Users|\.mp4|\.ttf/i.test(text), `not scrubbed: ${text}`);
    check(
      first.events.some((e) => e.message === "Error: No font named <text> in <path>"),
      `events: ${JSON.stringify(first.events)}`,
    );
    // What is new goes out when the tab is hidden, without the machine again. (A beacon sent while
    // the page closes never reaches Playwright's interception, so hiding stands in for closing:
    // both call the same send.)
    await page.evaluate(() => {
      window.renderlyActions.run("timeline.zoomOut");
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hidden = Date.now() + 5000;
    while (sent.length < 2 && Date.now() < hidden) await page.waitForTimeout(50);
    check(sent.length === 2, `${sent.length} reports after the tab was hidden`);
    check(
      sent[1].seq === 2 && !sent[1].env && sent[1].actions["timeline.zoomOut"] === 1,
      `second report: ${JSON.stringify(sent[1])}`,
    );
    return `nothing sent while unasked or off; on: report 1 (${first.events.length} events, ${Object.keys(first.actions).length} actions) equals the one shown, scrubbed; report 2 when hidden`;
  },

  async "error screen: save a copy and reload"({ context }) {
    const folder = await projectWith(context, "Crashy", [["a.webm", 1, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
    });
    await page.evaluate(() => window.renderlyCrash());
    const heading = page.getByRole("heading", { name: "Something went wrong" });
    await heading.waitFor({ timeout: 5000 });
    await shots(page, page.locator("main.recovery"), "error-screen");
    const reloaded = page.waitForEvent("load", { timeout: 15_000 });
    await page.getByRole("button", { name: "Save a copy and reload" }).click();
    await reloaded;
    await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
      timeout: 20_000,
    });
    const copy = await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
      for await (const [name, handle] of root.entries()) {
        if (handle.kind !== "directory" || !name.startsWith("crashy-recovered")) continue;
        const file = await (await handle.getFileHandle("project.json")).getFile();
        const project = JSON.parse(await file.text());
        return {
          name: project.name,
          clips: project.sequences[0].tracks.flatMap((t) => t.clips).length,
          media: project.media.length,
        };
      }
      return null;
    });
    check(copy !== null, "no recovered copy in browser storage");
    check(copy.name === "Crashy (recovered)", `the copy is named ${copy.name}`);
    check(copy.clips === 1 && copy.media === 1, `the copy has ${JSON.stringify(copy)}`);
    return `copy "${copy.name}" with ${copy.clips} clip and ${copy.media} media item; the page reloaded into the editor`;
  },

  async "unsupported browser: the start page names what is missing and why"({ context }) {
    // First as this browser is: what it lacks of the hard requirements (none in Chrome, Edge
    // and Firefox; Playwright's WebKit on Windows lacks WebCodecs, worklets, OffscreenCanvas).
    const plain = watch(await context.newPage());
    await plain.goto(`${BASE}/`);
    // Rendered: the home screen, or the page saying what is missing.
    await until(plain, () => document.querySelector(".r-app, .unsupported") !== null, null, {
      timeout: 20_000,
    });
    const own = await plain.evaluate(() =>
      [...document.querySelectorAll("[data-missing-feature]")].map(
        (li) => li.dataset.missingFeature,
      ),
    );
    if (own.length > 0) await shots(plain, plain, "unsupported-own");
    await plain.close();
    // Then without WebCodecs decoding and audio worklets, in any browser.
    await context.addInitScript(() => {
      delete window.VideoDecoder;
      delete window.AudioWorkletNode;
    });
    const page = watch(await context.newPage());
    await page.goto(`${BASE}/`);
    await page
      .getByRole("heading", { name: "Renderly cannot run in this browser" })
      .waitFor({ timeout: 20_000 });
    const listed = await page.evaluate(() =>
      [...document.querySelectorAll("[data-missing-feature]")].map((li) => ({
        id: li.dataset.missingFeature,
        text: li.textContent,
      })),
    );
    const ids = listed.map((m) => m.id);
    check(
      ids.includes("webcodecs") && ids.includes("audioWorklet"),
      `the page lists ${JSON.stringify(ids)}`,
    );
    check(
      listed.every((m) => /, (to|so) /.test(m.text)),
      `a missing feature without its reason: ${JSON.stringify(listed)}`,
    );
    check(
      (await page.textContent("body")).includes("Open Renderly in a current version"),
      "the page gives no advice",
    );
    await shots(page, page, "unsupported");
    return `this browser lacks ${own.length > 0 ? own.join(", ") : "nothing required"}; with decoding and worklets removed the page lists ${ids.join(", ")}`;
  },

  async "degraded browser: no file pickers or observer; messages, copied imports, focus checks, an export downloaded and decoded"({
    context,
  }) {
    // A browser as Firefox and Safari are described (the matrix could not measure them here):
    // no save, open or folder pickers, no handles from drops, no FileSystemObserver. Removed
    // before the app's own code runs, so its probes see a browser without them.
    await context.addInitScript(degrade, { encoders: false });
    const home = watch(await context.newPage());
    await home.goto(`${BASE}/`);
    const banner = home.locator("[data-browser-features]");
    await banner.waitFor({ timeout: 20_000 });
    await home.getByRole("button", { name: "What is missing" }).click();
    const features = home.getByRole("dialog", { name: "Browser features" });
    await features.waitFor({ timeout: 5000 });
    // The codecs, measured by asking the browser; the list is complete once they are in.
    await features.locator("table").waitFor({ timeout: 15_000 });
    const missing = await home.evaluate(() =>
      [...document.querySelectorAll("dialog[open] [data-feature]")]
        .filter((row) => row.querySelector("[data-missing]"))
        .map((row) => row.dataset.feature),
    );
    for (const id of ["diskFolders", "linkFiles", "chooseSaveLocation", "liveChanges"])
      check(missing.includes(id), `the features list does not mark ${id} missing: ${missing}`);
    check(
      !missing.includes("videoExport"),
      `video export is marked missing with an encoder: ${missing}`,
    );
    for (const words of [
      "projects are kept in browser storage",
      "imported files are copied into the project",
      "exported files go to your downloads folder",
      "noticed when you come back to the tab",
    ])
      check(
        (await features.textContent()).includes(words),
        `the features list does not say “${words}”`,
      );
    await shots(home, features, "degraded-features");
    await features.getByRole("button", { name: "Close" }).click();
    await home.getByRole("button", { name: "Disk folder" }).click();
    await until(home, () =>
      document.body.textContent.includes("This browser cannot open folders on disk"),
    );
    check(
      (await home.getByRole("button", { name: /Choose folder/ }).count()) === 0,
      "a folder can be chosen without a folder picker",
    );
    await shots(home, home, "degraded-home");
    await home.close();

    const folder = await projectWith(context, "Degraded", [
      ["speech.webm", 3, "speech", true],
      ["broll.webm", 2, "broll", false],
    ]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
    // The bin: every import is copied, and it says so.
    await page.locator("[data-copy-only]").waitFor({ timeout: 5000 });
    const copy = page.getByRole("checkbox", { name: "Copy into project" });
    check((await copy.isChecked()) && (await copy.isDisabled()), "copying can be turned off");
    check(
      (await page.getByRole("button", { name: "Import a folder" }).count()) === 0,
      "a folder can be imported without a folder picker",
    );
    // Outside changes are checked when the person comes back to the tab.
    await until(page, () => window.renderlyChangeDetection?.() === "on-return");

    const broll = await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      const byName = (n) => t["project"].media.find((m) => m.name.startsWith(n));
      t.addMedia(byName("speech"), 0, null);
      const main = t.sequence.tracks[0].id;
      t.addMedia(byName("broll"), 3 * S, main);
      return t.sequence.tracks.find((x) => x.id === main).clips[1].id;
    }, SECOND);
    // An edit through the inspector, as in the M2 exit: the b-roll in black and white.
    await page.evaluate(
      (id) => window.renderlyTimeline["options"].view.set({ selection: [id] }),
      broll,
    );
    await inspectorTab(page, "Colour");
    const saturation = page.locator(
      'section[aria-label="Adjust"] input[aria-label="Saturation value"]',
    );
    await saturation.scrollIntoViewIfNeeded();
    await saturation.fill("-100");
    await saturation.press("Enter");
    await until(
      page,
      (id) =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id)
          ?.components.find((c) => c.type === "adjust")?.saturation === -1,
      broll,
    );
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ selection: [] }));
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyViewer.settled());
    await shots(page, page.locator(".r-bin"), "degraded-bin");

    // Export: the dialog says the file will be downloaded, and it is.
    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    await choose(page, dialog.getByLabel("Preset", { exact: true }), "Full HD 1080p (H.264)");
    await choose(page, dialog.getByLabel("Resolution", { exact: true }), "640 × 360");
    await dialog.locator("[data-download-note]").waitFor({ timeout: 5000 });
    await until(page, () => {
      const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
        x.textContent?.includes("Export…"),
      );
      return b && !b.disabled;
    });
    await shots(page, dialog, "degraded-export-dialog");
    const downloading = page.waitForEvent("download", { timeout: 90_000 });
    await dialog.getByRole("button", { name: "Export…" }).click();
    const download = await downloading;
    const name = download.suggestedFilename();
    const path = out(`degraded-${name}`);
    await download.saveAs(path);
    const job = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
    );
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    await page.getByText(`Downloading ${name}.`).first().waitFor({ timeout: 5000 });
    const bytes = readFileSync(path);
    const lab = await openLab(context);
    await lab.evaluate(
      (b64) => mediaLab.writeBase64("degraded.mp4", b64),
      bytes.toString("base64"),
    );
    await lab.close();
    const r = await inspect(context, "degraded.mp4");
    // Speech 3 s + b-roll 2 s, at 30 fps.
    check(r.video && r.audio, "the downloaded MP4 has video and sound");
    check(r.video.frames === 150, `${r.video.frames} frames decoded, want 150`);
    check(
      r.video.width === 640 && r.video.height === 360,
      `size ${r.video.width}×${r.video.height}`,
    );
    check(Math.abs(r.audio.duration - 5) < 0.05, `audio ${r.audio.duration} s`);

    // Changed outside: noticed when the tab gets the focus back.
    const other = await openLab(context);
    await other.evaluate(async (folder) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle("projects")).getDirectoryHandle(folder);
      const file = await dir.getFileHandle("project.json");
      const project = JSON.parse(await (await file.getFile()).text());
      project.name = "Changed by another program";
      const writable = await file.createWritable();
      await writable.write(JSON.stringify(project, null, 2));
      await writable.close();
    }, folder);
    await other.close();
    const changed = page.getByText("Another program changed this project's file.");
    check((await changed.count()) === 0, "the outside change was noticed before the focus");
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await changed.waitFor({ timeout: 10_000 });
    await shots(
      page,
      page.locator(".r-banner").filter({ hasText: "Changed outside" }),
      "degraded-changed-outside",
    );
    await page.getByRole("button", { name: "Keep mine" }).click();
    return `missing: ${missing.join(", ")}; ${name} downloaded (${bytes.length} bytes, ${r.video.frames} frames, audio ${r.audio.duration.toFixed(3)} s); the outside change noticed on focus`;
  },

  async "degraded browser: no video encoder; the export dialog says so and a WAV still downloads"({
    context,
  }) {
    await context.addInitScript(degrade, { encoders: true });
    const folder = await projectWith(context, "No encoder", [["speech.webm", 2, "speech", true]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
    });
    await page.evaluate(() => window.renderlyActions.run("help.browserFeatures"));
    const features = page.getByRole("dialog", { name: "Browser features" });
    await features.waitFor({ timeout: 5000 });
    await features.locator('[data-feature="videoExport"] [data-missing]').waitFor();
    check(
      (await features.textContent()).includes("cannot encode video"),
      "the features list does not say video cannot be encoded",
    );
    await features.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    const problem = dialog.getByRole("alert");
    await problem.waitFor({ timeout: 15_000 });
    const said = await problem.textContent();
    check(said.includes("cannot encode video with sound"), `the dialog says: ${said}`);
    check(
      await dialog.getByRole("button", { name: "Export…" }).isDisabled(),
      "a video export can be started without an encoder",
    );
    await shots(page, dialog, "degraded-no-encoder");
    // Sound only, as WAV: no encoder needed, downloaded.
    await dialog.getByRole("tab", { name: "Audio" }).click();
    await until(page, () => {
      const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
        x.textContent?.includes("Export…"),
      );
      return b && !b.disabled;
    });
    const downloading = page.waitForEvent("download", { timeout: 60_000 });
    await dialog.getByRole("button", { name: "Export…" }).click();
    const download = await downloading;
    const path = out(`degraded-${download.suggestedFilename()}`);
    await download.saveAs(path);
    const bytes = readFileSync(path);
    check(bytes.subarray(0, 4).toString() === "RIFF", "the download is not a WAV file");
    // 2 s of 48 kHz stereo 16-bit PCM is 384,000 bytes of samples.
    check(bytes.length > 380_000, `the WAV is ${bytes.length} bytes`);
    return `“${said.trim()}”; ${download.suggestedFilename()} downloaded (${bytes.length} bytes)`;
  },

  async "loudness: a clip and the mix normalised to -14 LUFS land within 0.1 LU in WAV exports; one undo step each; the live readout agrees"({
    context,
  }) {
    const { measureLoudness } = await import("../packages/audio/src/loudness.ts");
    const folder = await projectWith(context, "Loudness", [
      ["tone.webm", 6, "tone", false],
      ["beeps.webm", 6, "beeps", true],
    ]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
    const tone = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(
        t["project"].media.find((m) => m.name.startsWith("tone")),
        0,
        null,
      );
      const clip = t.sequence.tracks[0].clips[0];
      t["options"].view.set({ selection: [clip.id] });
      return clip.id;
    });
    const undoSteps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const exportWav = async (name) => {
      await page.evaluate((name) => (window.saveAs = name), name);
      const before = await page.evaluate(() => window.renderlyExports.jobs.list().length);
      await page.keyboard.press("Control+E");
      const dialog = page.getByRole("dialog", { name: "Export" });
      await dialog.waitFor({ timeout: 5000 });
      await dialog.getByRole("tab", { name: "Audio" }).click();
      await choose(page, dialog.getByLabel("Format", { exact: true }), "WAV (uncompressed)");
      await until(page, () => {
        const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
          x.textContent?.includes("Export…"),
        );
        return b && !b.disabled;
      });
      await dialog.getByRole("button", { name: "Export…" }).click();
      await until(page, (n) => window.renderlyExports.jobs.list().length > n, before);
      await until(
        page,
        () => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.list()[0].state),
        null,
        { timeout: 60_000 },
      );
      const job = await page.evaluate(() =>
        JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
      );
      check(job.state === "done", `the WAV export ended ${job.state}: ${JSON.stringify(job)}`);
      const base64 = await page.evaluate(async (name) => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("outside");
        const bytes = new Uint8Array(
          await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer(),
        );
        let text = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(text);
      }, name);
      const bytes = Buffer.from(base64, "base64");
      writeFileSync(out(name), bytes);
      const wav = readWav(bytes);
      check(wav.rate === 48_000, `the WAV is at ${wav.rate} Hz`);
      return measureLoudness(wav.planes, wav.rate);
    };

    // --- The dialog, the Streaming preset, the clip normalised: one undo step. ---
    await page.getByRole("button", { name: "Loudness", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Loudness" });
    await dialog.waitFor({ timeout: 5000 });
    await choose(page, dialog.getByLabel("Target", { exact: true }), "Streaming, -14 LUFS");
    check(
      (await page.evaluate(() => window.renderlyLoudness.choice.target)) === -14,
      "the Streaming preset did not set -14 LUFS",
    );
    const steps0 = await undoSteps();
    await dialog.getByRole("button", { name: "Normalise the selected clips" }).click();
    await until(
      page,
      (id) =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id)
          ?.components.some((c) => c.type === "loudness"),
      tone,
      { timeout: 30_000 },
    );
    check((await undoSteps()) === steps0 + 1, "normalising the clip is not one undo step");
    const clipGain = await page.evaluate(
      (id) =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id)
          .components.find((c) => c.type === "loudness"),
      tone,
    );
    await dialog.locator('[data-loudness="clips"], .loudness__clips').first().waitFor();
    await shots(page, dialog, "loudness-dialog-clip");
    await dialog.getByRole("button", { name: "Close" }).click();

    // --- The clip alone, exported: within 0.1 LU of the target. ---
    const clipExport = await exportWav("loudness-clip.wav");
    check(
      Math.abs(clipExport.integrated - -14) <= 0.1,
      `the normalised clip exports at ${clipExport.integrated.toFixed(2)} LUFS`,
    );

    // --- Preview: the worklet's live readout while it plays measures the same mix. ---
    await page.evaluate(() => window.renderlyViewer.settled());
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await until(
      page,
      () => Number(document.querySelector('[data-loudness="live"]')?.dataset.integrated) > -70,
      null,
      { timeout: 15_000 },
    );
    // A few seconds in, so the gated reading covers most of the tone.
    await until(
      page,
      () => window.renderlyTimeline["options"].view.get().playhead > 4 * 705_600_000,
      null,
      { timeout: 15_000 },
    );
    const live = await page.evaluate(() =>
      Number(document.querySelector('[data-loudness="live"]').dataset.integrated),
    );
    await page.locator(".viewer__transport").screenshot({ path: out("loudness-readout-dark.png") });
    await setTheme(page, "light");
    await page
      .locator(".viewer__transport")
      .screenshot({ path: out("loudness-readout-light.png") });
    await setTheme(page, "dark");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    check(
      Math.abs(live - clipExport.integrated) <= 0.1,
      `the live readout says ${live.toFixed(2)} LUFS while the export measures ${clipExport.integrated.toFixed(2)}`,
    );

    // --- A second, quieter clip; the mix normalised: one undo step; the export on target. ---
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(
        t["project"].media.find((m) => m.name.startsWith("beeps")),
        6 * 705_600_000,
        t.sequence.tracks[0].id,
      );
      t["options"].view.set({ selection: [] });
    });
    await until(page, () => window.renderlyTimeline.sequence.tracks[0].clips.length === 2);
    await page.getByRole("button", { name: "Loudness", exact: true }).click();
    await dialog.waitFor({ timeout: 5000 });
    const steps1 = await undoSteps();
    await dialog.getByRole("button", { name: "Normalise the mix" }).click();
    await until(page, () => window.renderlyTimeline.sequence.loudness !== undefined, null, {
      timeout: 30_000,
    });
    check((await undoSteps()) === steps1 + 1, "normalising the mix is not one undo step");
    const master = await page.evaluate(() => window.renderlyTimeline.sequence.loudness);
    await dialog.locator('[data-value="integrated"]').waitFor();
    await shots(page, dialog, "loudness-dialog-mix");
    await dialog.getByRole("button", { name: "Close" }).click();
    const mixExport = await exportWav("loudness-mix.wav");
    check(
      Math.abs(mixExport.integrated - -14) <= 0.1,
      `the normalised mix exports at ${mixExport.integrated.toFixed(2)} LUFS`,
    );
    check(
      mixExport.truePeak <= -1 + 0.2,
      `the mix's true peak is ${mixExport.truePeak.toFixed(2)} dBTP`,
    );

    // --- Undo takes both back: the export is the unnormalised mix again. ---
    await page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      store.undo();
    });
    check(
      (await page.evaluate(() => window.renderlyTimeline.sequence.loudness)) === undefined,
      "undo left the mix normalised",
    );
    const undone = await exportWav("loudness-undone.wav");
    check(
      Math.abs(undone.integrated - master.measured) <= 0.1,
      `after undo the mix exports at ${undone.integrated.toFixed(2)} LUFS, measured before as ${master.measured.toFixed(2)}`,
    );
    return (
      `clip ${clipGain.measured.toFixed(2)} LUFS + ${clipGain.gain.toFixed(2)} dB → export ${clipExport.integrated.toFixed(2)} LUFS ` +
      `(TP ${clipExport.truePeak.toFixed(2)}), live readout ${live.toFixed(2)}; ` +
      `mix ${master.measured.toFixed(2)} LUFS + ${master.gain.toFixed(2)} dB → export ${mixExport.integrated.toFixed(2)} LUFS ` +
      `(TP ${mixExport.truePeak.toFixed(2)}, LRA ${mixExport.range.toFixed(2)}); undone ${undone.integrated.toFixed(2)}`
    );
  },

  async "automation: an external script edits the project through the folder; stale writes are refused"({
    context,
  }) {
    const folder = await projectWith(context, "Automation", [["shot.webm", 3, "shot", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
    });
    const state = () =>
      page.evaluate(() => {
        const store = window.renderlyTimeline["options"].store;
        return {
          revision: store.revision,
          undo: store.undoLabels,
          content: JSON.stringify({ ...store.project, revision: 0 }),
        };
      });
    const before = await state();

    // Off by default: nothing on screen, no folder.
    check((await page.locator("[data-automation]").count()) === 0, "automation is on by itself");

    // Turned on from the palette's action; the window explains it and asks for the folder.
    const disk = await automationFolder(page);
    try {
      await page.evaluate(() => window.renderlyActions.run("automation.open"));
      const dialog = page.getByRole("dialog", { name: "Let a script work on this project" });
      await dialog.waitFor();
      await shots(page, dialog, "automation-dialog");
      // Suggestions are the default; editing has to be chosen.
      await dialog.getByRole("combobox", { name: "It may" }).click();
      await page.getByRole("option", { name: "Look at and edit the project" }).click();
      await dialog.getByRole("button", { name: "Choose a folder…" }).click();
      await page.locator('[data-automation="on"]').waitFor();
      await shots(page, page, "automation-on");

      // The published example, in a process of its own, knowing only the folder.
      const ran = await disk.run("docs/automation/example.mjs", "From a script");
      const output = JSON.parse(ran);
      const after = await state();
      check(after.undo.length === before.undo.length + 1, `the edit made ${after.undo} undo steps`);
      check(after.undo[0] === "Add a title", `the undo step is called ${after.undo[0]}`);
      check(after.content.includes("From a script"), "the title is not in the project");
      check(
        existsSync(join(disk.path, "renderly-automation", output.frame.file)),
        "no picture of the frame was written",
      );
      check(output.frame.width === 640 && output.frame.height === 360, JSON.stringify(output));

      // A write against the revision before that edit.
      const { connect } = await import("../docs/automation/client.mjs");
      const renderly = await connect(disk.path);
      const stale = await renderly.call("write", {
        expectedRevision: before.revision,
        commands: [{ type: "project.rename", payload: { name: "Stale" } }],
      });
      check(!stale.ok && stale.error.code === "conflict", JSON.stringify(stale));
      check((await state()).content === after.content, "the stale write changed the project");
      const strip = await renderly.call("strip", { count: 4, width: 160 });
      check(strip.ok && strip.result.columns === 2 && strip.result.rows === 2, "no strip");
      writeFileSync(
        out("automation-strip.jpg"),
        readFileSync(join(renderly.folder, strip.result.file)),
      );
      const words = await renderly.call("transcript");
      check(words.result.texts[0]?.text === "From a script", JSON.stringify(words));
      writeFileSync(join(renderly.folder, "requests", "broken.json"), "{ not json");
      await disk.until(() => existsSync(join(renderly.folder, "replies", "broken.json")));

      // One undo takes the script's edit back, byte for byte.
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
      check((await state()).content === before.content, "undo did not restore the project");

      // Stop: the banner goes, the folder says so, a request is not answered.
      await page.getByRole("button", { name: "Stop automation" }).click();
      await page.locator("[data-automation]").waitFor({ state: "detached" });
      await disk.until(() => !existsSync(join(renderly.folder, "session.json")));
      writeFileSync(
        join(renderly.folder, "requests", "late.json"),
        JSON.stringify({
          session: renderly.session.session,
          method: "write",
          params: {
            expectedRevision: (await state()).revision,
            commands: [{ type: "project.rename", payload: { name: "Late" } }],
          },
        }),
      );
      await page.waitForTimeout(1500);
      check((await state()).content === before.content, "a request was taken after the stop");
      return `one undo step, undone byte for byte; stale write: ${stale.error.message}`;
    } finally {
      disk.close();
    }
  },

  async "project file: a project saved as one file opens in a fresh profile with its media, fonts and packs, the same frame"({
    context,
  }) {
    const T = 0.5 * SECOND;
    const NAME = "Trip to the coast";
    // --- 1. Linked media (one file then lost), a pack no app file has, a LUT and a local font. ---
    const lab = await openLab(context);
    const folder = await lab.evaluate(async (name) => {
      await mediaLab.makeClip("shot.webm", 3, "shot");
      await mediaLab.makeClip("lost.webm", 1, "lost");
      const folder = await mediaLab.createProject(name);
      await mediaLab.open(folder);
      await mediaLab.importOutside(["shot.webm", "lost.webm"], false);
      await mediaLab.close();
      const opfs = await navigator.storage.getDirectory();
      await (await opfs.getDirectoryHandle("outside")).removeEntry("lost.webm");
      return folder;
    }, NAME);
    await lab.close();
    let page = await openWithFonts(context, folder, "mirror");
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(
        t["project"].media.find((m) => m.name === "shot.webm"),
        0,
        null,
      );
    });
    const problems = await page.evaluate((files) => window.renderlyEffects.add(files), {
      "pack.json": JSON.stringify({
        format: "renderly-pack",
        formatVersion: 1,
        id: "test.carried",
        version: "1.0.0",
        name: "Carried",
        author: { name: "Tests" },
        license: "MIT",
        items: [{ type: "effect", path: "fx/effect.json" }],
      }),
      "fx/effect.json": JSON.stringify({
        id: "swap",
        name: "Carried swap",
        shader: "glsl300es",
        params: [],
        passes: [{ frag: "swap.frag", inputs: ["source"], target: "out" }],
      }),
      "fx/swap.frag": "void main() {\n  o_color = texture(u_source, v_uv).brga;\n}\n",
    });
    check(problems.length === 0, `the test pack is valid: ${problems}`);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t["options"].view.set({ selection: [t.sequence.tracks[0].clips[0].id], playhead: 0 });
    });
    await inspectorTab(page, "Effects");
    await choose(page, page.locator("#inspector-effect-add"), "Carried swap");
    await until(page, () => window.renderlyFonts["store"].project.packs.length === 1);
    await inspectorTab(page, "Colour");
    const cube = ['TITLE "Dim red"', "LUT_3D_SIZE 2"];
    for (const b of [0, 1])
      for (const g of [0, 1]) for (const r of [0, 1]) cube.push(`${r * 0.4} ${g} ${b}`);
    await page.setInputFiles('input[aria-label="Import a .cube LUT"]', {
      name: "dim.cube",
      mimeType: "text/plain",
      buffer: Buffer.from(cube.join("\n")),
    });
    await until(page, () => window.renderlyFonts["store"].project.luts.length === 1);
    const chooser = page.waitForEvent("filechooser");
    await page.evaluate(() => window.renderlyActions.run("fonts.addLocal"));
    await (await chooser).setFiles(fileURLToPath(GEIST_MONO_FILE));
    await until(page, () => window.renderlyFonts["store"].project.fonts.length === 1);
    await page.evaluate((SECOND) => {
      const store = window.renderlyFonts["store"];
      const sequence = window.renderlyTimeline.sequence.id;
      const family = store.project.fonts[0].family;
      for (const command of [
        { type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } },
        {
          type: "text.add",
          payload: {
            track: "t100000000000000",
            id: "t200000000000000",
            start: 0,
            duration: 2 * SECOND,
            content: "Carried along",
            style: { size: 160, font: { family } },
          },
        },
      ]) {
        const result = store.dispatch(command);
        if (!result.ok) throw new Error(result.error.message);
      }
    }, SECOND);
    const settled = async (page) => {
      await page.evaluate(() => window.renderlyProjectPacks.settled());
      return settledTextFrame(page, T);
    };
    const original = await settled(page);
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved");
    // The pack is copied into the project's folder a moment after it is first used.
    const inFolder = async () =>
      page.evaluate(async (folder) => {
        const opfs = await navigator.storage.getDirectory();
        try {
          const dir = await (await opfs.getDirectoryHandle("projects")).getDirectoryHandle(folder);
          const pack = await (
            await dir.getDirectoryHandle("packs")
          ).getDirectoryHandle("test.carried@1.0.0");
          await (await pack.getDirectoryHandle("fx")).getFileHandle("swap.frag");
          return true;
        } catch {
          return false;
        }
      }, folder);
    const deadline = Date.now() + 15_000;
    while (!(await inFolder())) {
      check(Date.now() < deadline, "the pack never reached the project's folder");
      await page.waitForTimeout(100);
    }
    await page.close();

    // --- 2. Home: save it as one file. Without a save picker the browser downloads it. ---
    const shots = async (page, name) => {
      for (const theme of ["dark", "light"]) {
        await page.evaluate((v) => document.documentElement.setAttribute("data-theme", v), theme);
        await page.waitForTimeout(300); // the theme's colour transitions, for the picture only
        await page.screenshot({ path: fileURLToPath(new URL(`${name}-${theme}.png`, OUT)) });
      }
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    };
    page = watch(await context.newPage());
    await page.addInitScript(() => delete window.showSaveFilePicker);
    await page.goto(`${BASE}/#/`);
    await page.getByRole("button", { name: `More actions for ${NAME}` }).click();
    await page.getByRole("menuitem", { name: "Save as one file…" }).click();
    const saving = page.getByRole("dialog", { name: `Save ${NAME} as one file` });
    await saving.getByText("lost.webm").waitFor();
    await shots(page, "archive-save");
    const downloading = page.waitForEvent("download", { timeout: 60_000 });
    await saving.getByRole("button", { name: "Save…" }).click();
    const download = await downloading;
    check(
      download.suggestedFilename() === `${NAME}.renderly.zip`,
      `the file is called ${download.suggestedFilename()}`,
    );
    const path = fileURLToPath(new URL("moved.renderly.zip", OUT));
    await download.saveAs(path);
    await page.getByText(`Saved ${NAME}.renderly.zip`).waitFor();
    await page.close();
    const bytes = readFileSync(path);

    // --- 3. A fresh profile with no network: damaged files refused, a cancel, then the file. ---
    const blocked = [];
    const fresh = await cleanProfile(context, blocked);
    try {
      page = watch(await fresh.newPage());
      await page.addInitScript(() => {
        // Lets the check hold the import between two writes.
        const write = FileSystemWritableFileStream.prototype.write;
        FileSystemWritableFileStream.prototype.write = async function (...args) {
          await window.holdWrites;
          return write.apply(this, args);
        };
      });
      await page.goto(`${BASE}/#/`);
      const choose = async (name, buffer) =>
        page.setInputFiles('input[type="file"][accept=".zip"]', {
          name,
          mimeType: "application/zip",
          buffer,
        });
      const folders = () =>
        page.evaluate(async () => {
          const opfs = await navigator.storage.getDirectory();
          const names = [];
          for await (const name of (await opfs.getDirectoryHandle("projects")).keys())
            if (!name.startsWith(".")) names.push(name);
          return names;
        });
      const changed = Buffer.from(bytes);
      changed[Math.floor(bytes.length / 3)] ^= 1;
      const refused = [];
      for (const [name, buffer, why] of [
        ["cut.renderly.zip", bytes.subarray(0, bytes.length >> 1), "cut short"],
        ["changed.renderly.zip", changed, "does not match its checksum"],
        ["notes.zip", Buffer.from("just some words"), "not a project file"],
      ]) {
        await choose(name, buffer);
        const alert = page.getByRole("dialog").getByRole("alert");
        await alert.waitFor();
        const said = await alert.textContent();
        check(said.includes(why), `${name}: ${said}`);
        refused.push(said);
        if (name.startsWith("changed")) await shots(page, "archive-refused");
        await page.getByRole("button", { name: "Close", exact: true }).click();
        check((await folders()).length === 0, `${name} left something behind`);
      }
      await page.evaluate(() => {
        window.holdWrites = new Promise((resolve) => (window.letGo = resolve));
      });
      await choose("moved.renderly.zip", bytes);
      await page.getByRole("dialog").getByRole("progressbar").waitFor();
      await shots(page, "archive-progress");
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
      await page.evaluate(() => {
        window.holdWrites = undefined;
        window.letGo();
      });
      await until(page, () => document.querySelector("dialog[open]") === null);
      check((await folders()).length === 0, "the cancelled import left something behind");

      await choose("moved.renderly.zip", bytes);
      const opened = page.getByRole("dialog", { name: `${NAME} is here` });
      await opened.waitFor({ timeout: 30_000 });
      await opened.getByText("lost.webm").waitFor();
      await shots(page, "archive-opened");
      await opened.getByRole("button", { name: "Open the project" }).click();
      await until(page, () => window.renderlyViewer !== undefined, null, { timeout: 30_000 });
      await until(page, () => window.renderlyProjectPacks !== undefined);
      const here = await settled(page);
      check(here.lit === original.lit && here.hash === original.hash, "another frame than before");
      const state = await page.evaluate(() => ({
        pack: window.renderlyProjectPacks.stateOf("test.carried", "1.0.0"),
        media: window.renderlyFonts["store"].project.media.map((m) => [m.name, m.link, m.path]),
        offline: document.querySelectorAll(".r-bin__item").length,
      }));
      check(
        state.pack?.state === "ok" && state.pack.from === "project",
        `the pack: ${JSON.stringify(state.pack)}`,
      );
      check(
        JSON.stringify(state.media[0]) === '["shot.webm","copy","media/shot.webm"]',
        `the media: ${JSON.stringify(state.media)}`,
      );
      const same = await page.evaluate(async (T) => {
        const exported = await window.renderlyExports.exportPixels(T);
        let max = 0;
        for (let i = 0; i < exported.length; i++)
          max = Math.max(max, Math.abs(window.textFrame[i] - exported[i]));
        return max;
      }, T);
      check(same === 0, `export differs from the preview by up to ${same} steps`);
      check(blocked.length === 0, `requests outside the app: ${blocked.join(", ")}`);
      return `${NAME} (a linked clip with a pack's effect and a LUT, a text in a local font) saved as one file of ${bytes.length} bytes; in a fresh profile with the network blocked a cut, a changed and a foreign file were refused and a cancel left nothing; the file opened and drew the same frame (SHA-256 ${here.hash.slice(0, 12)}…, ${here.lit} lit pixels), export equal (max 0), the lost file named on both sides`;
    } finally {
      await fresh.close();
    }
  },

  async "suggestion: a script's change is previewed, discarded, used or inserted; no trace until then"({
    context,
  }) {
    const folder = await projectWith(context, "Suggestion", [["shot.webm", 3, "shot", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ playhead: 0 });
    });
    const state = () =>
      page.evaluate(() => {
        const store = window.renderlyTimeline["options"].store;
        return {
          undo: store.undoLabels.length,
          content: JSON.stringify({ ...store.project, revision: 0 }),
          sequences: store.project.sequences.length,
          clips: store.project.sequences[0].tracks.map((t) => t.clips.length),
        };
      });
    const hash = (kind) =>
      page.evaluate(async (kind) => {
        await window.renderlyViewer.settled();
        const bytes =
          kind === "preview"
            ? await window.renderlyViewer.preview.readFrame(0)
            : await window.renderlyExports.exportPixels(0);
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      }, kind);
    const before = await state();
    const original = await hash("preview");
    const exported = await hash("export");
    const banner = page.locator("[data-suggestion]");
    const press = (name) => page.getByRole("button", { name }).click();

    const disk = await automationFolder(page);
    try {
      await page.evaluate(() => window.renderlyActions.run("automation.open"));
      const dialog = page.getByRole("dialog", { name: "Let a script work on this project" });
      // The default: a script may suggest, not edit.
      await dialog.getByRole("button", { name: "Choose a folder…" }).click();
      await page.locator('[data-automation="on"]').waitFor();
      const { connect } = await import("../docs/automation/client.mjs");
      const renderly = await connect(disk.path);
      const direct = await renderly.call("write", {
        expectedRevision: (await renderly.call("summary")).revision,
        commands: [{ type: "project.rename", payload: { name: "Taken over" } }],
      });
      check(!direct.ok && direct.error.code === "not-allowed", JSON.stringify(direct));

      const suggest = async () => {
        const made = JSON.parse(await disk.run("docs/automation/suggest.mjs", "Suggested"));
        await page.locator('[data-suggestion="proposed"]').waitFor();
        return made;
      };
      // Proposed, shown, and discarded: nothing of it was ever in the project.
      const made = await suggest();
      check(made.changes.changed === 1 && made.changes.added === 1, JSON.stringify(made.changes));
      const same = async (when) => {
        const now = await state();
        check(now.content === before.content, `${when}: the project changed`);
        check(now.undo === before.undo, `${when}: the undo history changed`);
      };
      await same("a suggestion waiting");
      check((await hash("preview")) === original, "the viewer shows the suggestion unasked");
      await press("Show the suggestion");
      const suggested = await hash("preview");
      check(suggested !== original, "the viewer does not show the suggestion");
      check((await hash("export")) === exported, "an export has the suggestion in it");
      await same("a suggestion shown");
      await shots(page, page, "suggestion-shown");
      await press("Show the suggestion");
      check((await hash("preview")) === original, "the viewer did not go back to the project");
      await press("Discard the suggestion");
      await banner.waitFor({ state: "detached" });
      await same("a suggestion discarded");
      const told = await renderly.call("summary");
      check(told.result.lastSuggestion === "discarded", JSON.stringify(told.result));

      // Used in place of the sequence: one undo step, the picture that was shown, undone to bytes.
      await suggest();
      await press("Show the suggestion");
      await press("Use the suggestion");
      await banner.waitFor({ state: "detached" });
      const used = await state();
      check(used.undo === before.undo + 1, `using it made ${used.undo - before.undo} undo steps`);
      check(used.sequences === before.sequences, "using it left a sequence behind");
      check((await hash("preview")) === suggested, "what was used is not what was shown");
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
      await same("using it undone");

      // The sequence edited meanwhile: it cannot take its place, but it can be inserted.
      await suggest();
      await page.evaluate(() => {
        const { store } = window.renderlyTimeline["options"];
        const sequence = store.project.sequences[0];
        store.dispatch({
          type: "marker.add",
          payload: { sequence: sequence.id, id: "k000000000000000", t: 0 },
        });
      });
      const use = page.getByRole("button", { name: "Use the suggestion" });
      await until(page, () =>
        [...document.querySelectorAll("[data-suggestion] button")].some(
          (b) => b.textContent.includes("Use the suggestion") && b.disabled,
        ),
      );
      check(await use.isDisabled(), "an outdated suggestion can still replace the sequence");
      const edited = await state();
      await press("Insert the suggestion at the playhead");
      await banner.waitFor({ state: "detached" });
      const inserted = await state();
      check(inserted.undo === edited.undo + 1, "inserting it is not one undo step");
      check(inserted.sequences === edited.sequences + 1, "no compound was made");
      check((await hash("preview")) === suggested, "the inserted suggestion looks different");
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
      check((await state()).content === edited.content, "undoing the insert left something");
      return `shown, discarded, used and inserted; preview ${original.slice(0, 8)} → ${suggested.slice(0, 8)}`;
    } finally {
      disk.close();
    }
  },

  async "M2 exit: clips, picture in picture, colour, music under speech, speed, exported and decoded"({
    context,
  }) {
    const folder = await projectWith(context, "M2 exit", [
      ["speech.webm", 4, "speech", true],
      ["broll.webm", 3, "broll", false],
      ["pip.webm", 3, "pip", false],
      ["music.webm", 6, "music", false],
    ]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 4);
    const dispatch = (command) =>
      page.evaluate((c) => {
        const result = window.renderlyTimeline["options"].store.dispatch(c);
        if (!result.ok) throw new Error(JSON.stringify(result.error));
      }, command);
    // Several clips on V1 (the magnetic main track): speech, then b-roll.
    const ids = await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      const byName = (n) => t["project"].media.find((m) => m.name.startsWith(n));
      t.addMedia(byName("speech"), 0, null);
      const main = t.sequence.tracks[0].id;
      t.addMedia(byName("broll"), 4 * S, main);
      // Picture in picture: a second video track over them.
      t.addMedia(byName("pip"), 1 * S, null);
      // The project is immutable: read the tracks again after the edits.
      const v1 = t.sequence.tracks.find((x) => x.id === main);
      const v2 = t.sequence.tracks.find((x) => x.kind === "video" && x.id !== main);
      return {
        sequence: t.sequence.id,
        v1: v1.id,
        speech: v1.clips[0].id,
        broll: v1.clips[1].id,
        pip: v2.clips[0].id,
        music: byName("music").id,
      };
    }, SECOND);
    // Music on an audio track under the speech.
    await dispatch({
      type: "track.add",
      payload: { sequence: ids.sequence, id: "a100000000000000", kind: "audio" },
    });
    await dispatch({
      type: "clip.add",
      payload: {
        track: "a100000000000000",
        clips: [{ id: "a200000000000000", media: ids.music, start: 0, duration: 5 * SECOND }],
      },
    });
    // The music's own picture is not used (an audio track), so every edit below is in the UI.
    const select = (id) =>
      page.evaluate((id) => window.renderlyTimeline["options"].view.set({ selection: [id] }), id);
    // The inspector's tab that holds each section.
    const tabOf = { Transform: "Video", Adjust: "Colour", Speed: "Speed", Audio: "Audio" };
    const field = async (section, label, value) => {
      await inspectorTab(page, tabOf[section]);
      const input = page.locator(
        `section[aria-label="${section}"] input[aria-label="${label} value"]`,
      );
      await input.scrollIntoViewIfNeeded();
      await input.fill(String(value));
      await input.press("Enter");
    };
    const component = (clip, type) =>
      page.evaluate(
        ({ clip, type }) =>
          window.renderlyTimeline.sequence.tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === clip)
            ?.components.find((c) => c.type === type) ?? null,
        { clip, type },
      );
    // Picture in picture: scale the upper clip down and move it to a corner.
    await select(ids.pip);
    await field("Transform", "Scale", 35);
    await until(
      page,
      (id) =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id)
          ?.components.find((c) => c.type === "transform")?.scale?.[0] < 0.5,
      ids.pip,
    );
    await field("Transform", "Position X", 600);
    await field("Transform", "Position Y", -300);
    // The inset's own sound down to silence (-60 dB), so it does not cover the speech.
    await field("Audio", "Volume", -60);
    const pip = await component(ids.pip, "transform");
    // A colour adjustment: the b-roll in black and white.
    await select(ids.broll);
    await field("Adjust", "Saturation", -100);
    await until(
      page,
      (id) =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === id)
          ?.components.find((c) => c.type === "adjust")?.saturation === -1,
      ids.broll,
    );
    // A speed change: the b-roll at 2×; V1 closes up behind it.
    await field("Speed", "Speed", 2);
    await until(
      page,
      (id) =>
        window.renderlyTimeline.sequence.tracks[0].clips.find((c) => c.id === id)?.speed === 2,
      ids.broll,
    );
    // Music under speech: 12 dB down.
    await select("a200000000000000");
    await field("Audio", "Volume", -12);
    await until(
      page,
      () =>
        window.renderlyTimeline.sequence.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === "a200000000000000")
          ?.components.find((c) => c.type === "audio")?.gain === -12,
    );
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ selection: [] }));
    await page.screenshot({ path: out("m2-exit-editor.png") });
    const seconds = await page.evaluate((S) => {
      const s = window.renderlyTimeline.sequence;
      return Math.max(...s.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration))) / S;
    }, SECOND);
    // Speech 4 s + b-roll 3 s at 2× = 5.5 s of pictures; the music runs to 5 s under them.
    check(Math.abs(seconds - 5.5) < 1e-6, `the sequence is ${seconds} s, not 5.5`);
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyViewer.settled());

    // Export from the dialog.
    await page.evaluate(() => (window.saveAs = "m2-exit.mp4"));
    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    await choose(page, dialog.getByLabel("Preset", { exact: true }), "Full HD 1080p (H.264)");
    await choose(page, dialog.getByLabel("Resolution", { exact: true }), "640 × 360");
    const button = dialog.getByRole("button", { name: "Export…" });
    await until(page, () => {
      const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
        x.textContent?.includes("Export…"),
      );
      return b && !b.disabled;
    });
    await dialog.screenshot({ path: out("m2-exit-dialog.png") });
    await button.click();
    await until(page, () => window.renderlyExports.jobs.list().length > 0);
    await until(
      page,
      () => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.list()[0].state),
      null,
      { timeout: 90_000 },
    );
    const job = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
    );
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);

    const r = await inspect(context, "m2-exit.mp4");
    check(r.video && r.audio, "the MP4 has video and sound");
    const frames = Math.round(seconds * 30);
    check(r.video.frames === frames, `${r.video.frames} frames decoded, want ${frames}`);
    check(Math.abs(r.video.duration - seconds) < 0.001, `video ${r.video.duration} s`);
    check(Math.abs(r.audio.duration - seconds) < 0.05, `audio ${r.audio.duration} s`);
    check(
      r.video.width === 640 && r.video.height === 360,
      `size ${r.video.width}×${r.video.height}`,
    );
    // The b-roll (after 4 s) is grey; the speech before it is in colour.
    const spread = (thumb) => {
      let worst = 0;
      for (let i = 0; i < thumb.length; i += 3)
        worst = Math.max(
          worst,
          Math.max(thumb[i], thumb[i + 1], thumb[i + 2]) -
            Math.min(thumb[i], thumb[i + 1], thumb[i + 2]),
        );
      return worst;
    };
    const grey = spread(r.video.thumbs[Math.round(5 * 30)]);
    const colour = spread(r.video.thumbs[Math.round(0.5 * 30)]);
    check(grey <= 12 && colour > 40, `colour spread: b-roll ${grey}, speech ${colour}`);
    // Picture in picture at 2 s: the speech shows its frame 60 (hue 60°, yellow) and the inset its
    // frame 30 (hue 210°, blue), small and off to the right.
    const at2 = r.video.thumbs[60];
    const rgb = (x, y) => at2.slice((y * 16 + x) * 3, (y * 16 + x) * 3 + 3);
    const [sr, , sb] = rgb(2, 7);
    const inset = [];
    for (let y = 0; y < 9; y++)
      for (let x = 0; x < 16; x++) {
        const [r0, , b0] = rgb(x, y);
        if (b0 > r0 + 40) inset.push([x, y]);
      }
    // Music under speech: the music (a 0.2 tone, 12 dB down: 0.05) stays under the beep finder's
    // 0.1, so the speech's beeps on the whole seconds 0-3 stand out; at full level it would not.
    const beeps = r.audio.beeps.map((b) => Math.round(b * 100) / 100);
    check(
      [0, 1, 2, 3].every((s) => r.audio.beeps.some((b) => Math.abs(b - s) < 0.03)),
      `the speech's beeps under the music: ${JSON.stringify(beeps)}`,
    );
    check(sr > sb + 40, `the speech at 2 s is not yellow: ${rgb(2, 7)}`);
    check(
      inset.length > 0 && inset.length < 30 && inset.every(([x]) => x >= 9),
      `the inset is not a small picture on the right: ${JSON.stringify(inset)}`,
    );
    return `${r.video.frames} frames, video ${r.video.duration.toFixed(3)} s, audio ${r.audio.duration.toFixed(3)} s (${r.audio.codec}); inset at scale ${pip.scale.map((v) => v.toFixed(2))} covers ${inset.length} of 144 thumbnail pixels at 2 s; b-roll colour spread ${grey} vs speech ${colour}; beeps at ${beeps.join(", ")} s under the music; export ${(job.ms / 1000).toFixed(1)} s`;
  },

  async "pack studio: hot reload, readable errors, the last good version, checks and frame time"({
    context,
  }) {
    const folder = await projectWith(context, "Studio", [["a.webm", 3, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 1);
    const clipId = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      const id = t.sequence.tracks[0].clips[0].id;
      t["options"].view.set({ selection: [] });
      return id;
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    const revision = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.project.revision);
    const before = await revision();

    // The test packs go into browser storage, as a folder the person would pick on disk.
    const packFiles = (dir) => {
      const out = {};
      const walk = (sub) => {
        for (const name of readdirSync(join(dir, sub))) {
          const path = sub ? `${sub}/${name}` : name;
          if (statSync(join(dir, path)).isDirectory()) walk(path);
          else out[path] = readFileSync(join(dir, path), "utf8");
        }
      };
      walk("");
      return out;
    };
    const examples = fileURLToPath(new URL("../docs/packs/examples/", import.meta.url));
    const leaky = {
      "pack.json": JSON.stringify({
        format: "renderly-pack",
        formatVersion: 1,
        id: "test.leaky",
        version: "1.0.0",
        name: "Leaky",
        description: "Leaves half the picture unwritten after its first frame.",
        author: { name: "Renderly contributors" },
        license: "MIT",
        requires: { renderly: ">=1.0", inputs: [] },
        items: [{ type: "effect", path: "effects/leaky/effect.json" }],
      }),
      "effects/leaky/effect.json": JSON.stringify({
        id: "leaky",
        name: "Leaky",
        description: "Writes nothing on the left half after frame 0.",
        category: "retro",
        tags: [],
        slot: "stylize",
        shader: "glsl300es",
        params: [{ key: "intensity", type: "range", min: 0, max: 1, default: 0.5 }],
        passes: [{ frag: "leak.frag", inputs: ["source"], target: "out" }],
      }),
      // A real mistake: a fragment discarded keeps whatever the working picture held before, so
      // what shows depends on the frames drawn earlier.
      "effects/leaky/leak.frag": `void main() {
  if (u_frame > 0 && v_uv.x < 0.5) discard;
  vec4 c = texture(u_source, v_uv);
  o_color = vec4(c.rgb * (1.0 - p_intensity), c.a);
}
`,
    };
    await page.evaluate(
      async (packs) => {
        const root = await navigator.storage.getDirectory();
        const base = await root.getDirectoryHandle("studio-test", { create: true });
        for (const [name, files] of Object.entries(packs)) {
          await base.removeEntry(name, { recursive: true }).catch(() => undefined);
          const pack = await base.getDirectoryHandle(name, { create: true });
          for (const [path, text] of Object.entries(files)) {
            const parts = path.split("/");
            let dir = pack;
            for (const part of parts.slice(0, -1))
              dir = await dir.getDirectoryHandle(part, { create: true });
            const file = await dir.getFileHandle(parts.at(-1), { create: true });
            const writable = await file.createWritable();
            await writable.write(text);
            await writable.close();
          }
        }
      },
      {
        "retro-vhs": packFiles(join(examples, "retro-vhs")),
        "soft-wipe": packFiles(join(examples, "soft-wipe")),
        leaky,
      },
    );
    const openPack = (name) =>
      page.evaluate(async (name) => {
        const root = await navigator.storage.getDirectory();
        const base = await root.getDirectoryHandle("studio-test");
        await window.renderlyStudio.open(await base.getDirectoryHandle(name));
      }, name);
    const write = (pack, path, text) =>
      page.evaluate(
        async ({ pack, path, text }) => {
          const root = await navigator.storage.getDirectory();
          let dir = await (await root.getDirectoryHandle("studio-test")).getDirectoryHandle(pack);
          const parts = path.split("/");
          for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
          const writable = await (await dir.getFileHandle(parts.at(-1))).createWritable();
          await writable.write(text);
          await writable.close();
        },
        { pack, path, text },
      );
    /** Frame 12 of the item shown on the sample: a hash and the mean colour. */
    const frame = () =>
      page.evaluate(async () => {
        const pixels = await window.renderlyStudio.read(12);
        if (!pixels) return null;
        let hash = 0x811c9dc5;
        const sum = [0, 0, 0];
        for (let i = 0; i < pixels.length; i++) {
          hash = Math.imul(hash ^ pixels[i], 0x01000193) >>> 0;
          if (i % 4 < 3) sum[i % 4] += pixels[i];
        }
        const n = pixels.length / 4;
        return { hash, mean: sum.map((v) => Math.round(v / n)) };
      });
    const panel = page.getByRole("region", { name: "Pack Studio" });
    const status = (name) =>
      page.evaluate(
        (name) => document.querySelector(`[data-studio="${name}"]`)?.textContent ?? "",
        name,
      );

    // Open Studio from the toolbar, then the folder; time until the effect is on the sample.
    await page.getByRole("button", { name: "Pack Studio", exact: true }).click();
    await panel.waitFor({ timeout: 5000 });
    const opened = Date.now();
    await openPack("retro-vhs");
    await until(page, () => window.renderlyStudio.current.shown !== null, null, {
      timeout: 20_000,
    });
    const onScreenMs = Date.now() - opened;
    const studioMs = await page.evaluate(
      () => window.renderlyStudio.current.firstShownAt - window.renderlyStudio.current.openedAt,
    );
    const shownKey = await page.evaluate(() => window.renderlyStudio.current.selected);
    check(
      shownKey === "example.retro-vhs/retro-vhs@1.0.0+studio",
      `the item in development has the key ${shownKey}`,
    );
    const first = await frame();
    check(first !== null, "the sample shows nothing");

    // The parameter panel is the inspector's: intensity typed in its field changes the picture.
    const field = panel.locator('input[aria-label="Intensity value"]');
    await field.fill("1");
    await field.press("Enter");
    await until(page, () => window.renderlyStudio.current.params.intensity === 1, null, {
      timeout: 5000,
    });
    const stronger = await frame();
    check(stronger.hash !== first.hash, "intensity 1 left the picture as it was");

    // The determinism check passes on the example; its frame time shows.
    await until(
      page,
      () => window.renderlyStudio.current.checks?.key.startsWith("example.retro-vhs/"),
      null,
      { timeout: 20_000 },
    );
    const determinism = await status("determinism");
    check(determinism.startsWith("Passes"), `determinism on Retro VHS: ${determinism}`);
    await until(
      page,
      () => document.querySelector('[data-studio="time"]')?.textContent.includes("ms per frame"),
      null,
      { timeout: 10_000 },
    );
    const time = await status("time");
    await shots(page, panel, "studio-effect");
    // The panel passes the same accessibility check as the rest of the editor.
    const a11y = await accessibility(page);
    check(a11y.problems.length === 0, `Pack Studio:\n  ${a11y.problems.join("\n  ")}`);

    // Saved on disk: the picture changes without a reload of the page.
    const shader = packFiles(join(examples, "retro-vhs"))["effects/retro-vhs/vhs.frag"];
    const magenta = shader.replace(
      "o_color = rl_premultiply(vec4(clamp(rgb, 0.0, 1.0), sharp.a));",
      "o_color = vec4(1.0, 0.0, 1.0, 1.0);",
    );
    check(magenta !== shader, "the test could not edit the shader");
    const reloads = await page.evaluate(() => window.renderlyStudio.current.reloads);
    const saved = Date.now();
    await write("retro-vhs", "effects/retro-vhs/vhs.frag", magenta);
    await until(
      page,
      async () => {
        const pixels = await window.renderlyStudio.read(12);
        return pixels !== null && pixels[0] === 255 && pixels[1] === 0 && pixels[2] === 255;
      },
      null,
      { timeout: 10_000 },
    );
    const hotMs = Date.now() - saved;
    const edited = await frame();
    const watching = await page.evaluate(() => window.renderlyStudio.current.watching);
    check(
      (await page.evaluate(() => window.renderlyStudio.current.reloads)) > reloads,
      "the folder was not read again",
    );

    // A shader that does not compile: its file, line and message; the last good one still draws.
    await write(
      "retro-vhs",
      "effects/retro-vhs/vhs.frag",
      magenta.replace("o_color = vec4(1.0, 0.0, 1.0, 1.0);", "o_color = vec4(notDeclared, 1.0);"),
    );
    await until(page, () => window.renderlyStudio.current.compile !== null, null, {
      timeout: 10_000,
    });
    const problems = await status("problems");
    check(
      /Does not compile.*effects\/retro-vhs\/vhs\.frag line \d+:.*notDeclared/.test(problems),
      `the compile error does not name the file and line: ${problems}`,
    );
    check(
      problems.includes("Showing the last version that worked."),
      `no word about the last good version: ${problems}`,
    );
    const stillGood = await frame();
    check(stillGood.hash === edited.hash, "the last good version stopped drawing");
    await shots(page, panel, "studio-compile-error");
    // A manifest that does not validate: the validator's file and path; still the last good one.
    const manifest = packFiles(join(examples, "retro-vhs"))["effects/retro-vhs/effect.json"];
    await write(
      "retro-vhs",
      "effects/retro-vhs/effect.json",
      manifest.replace('"default": 0.6', '"default": 7'),
    );
    await until(
      page,
      () => window.renderlyStudio.current.issues.some((i) => i.severity === "error"),
      null,
      { timeout: 10_000 },
    );
    const invalid = await status("problems");
    check(
      /Error.*effects\/retro-vhs\/effect\.json \$\.params\[0\]\.default/.test(invalid),
      `the validation error does not name the file and path: ${invalid}`,
    );
    check((await frame()).hash === edited.hash, "an invalid manifest replaced the picture");
    // Put right again: the problems go and it draws as saved.
    await write("retro-vhs", "effects/retro-vhs/effect.json", manifest);
    await write("retro-vhs", "effects/retro-vhs/vhs.frag", shader);
    await until(
      page,
      () =>
        window.renderlyStudio.current.issues.length === 0 &&
        window.renderlyStudio.current.compile === null &&
        document.querySelector('[data-studio="problems"]') === null,
      null,
      { timeout: 10_000 },
    );
    await until(
      page,
      async () => {
        const pixels = await window.renderlyStudio.read(12);
        return pixels !== null && !(pixels[0] === 255 && pixels[1] === 0 && pixels[2] === 255);
      },
      null,
      { timeout: 10_000 },
    );

    // On the selected clip: the viewer shows it through the override channel; no revision.
    await page.evaluate(
      (id) => window.renderlyTimeline["options"].view.set({ selection: [id] }),
      clipId,
    );
    await page.getByRole("button", { name: "Show on the selected clip" }).click();
    await until(page, () => window.renderlyViewer.previewing?.key?.endsWith("+studio"), null, {
      timeout: 5000,
    });
    await page.getByRole("button", { name: "Show on the sample picture" }).click();
    await until(page, () => window.renderlyViewer.previewing === null, null, { timeout: 5000 });

    // A pack that keeps something from frame to frame fails the determinism check.
    await openPack("leaky");
    await until(
      page,
      () => window.renderlyStudio.current.checks?.key.startsWith("test.leaky/"),
      null,
      { timeout: 20_000 },
    );
    const leak = await status("determinism");
    check(leak.startsWith("Fails"), `determinism on the leaky pack: ${leak}`);
    await shots(page, panel, "studio-determinism-fails");

    // A transition: both sample pictures, and its ends are the two pictures.
    await openPack("soft-wipe");
    await until(
      page,
      () => window.renderlyStudio.current.checks?.key.startsWith("example.soft-wipe/"),
      null,
      { timeout: 20_000 },
    );
    const ends = await status("endpoints");
    const wipeDeterminism = await status("determinism");
    check(ends.startsWith("Passes"), `transition ends: ${ends}`);
    check(wipeDeterminism.startsWith("Passes"), `determinism on Soft Wipe: ${wipeDeterminism}`);
    await shots(page, panel, "studio-transition");

    // A browser without FileSystemObserver: the folder is polled, and a save still shows.
    await page.evaluate(() => (window.FileSystemObserver = undefined));
    await openPack("retro-vhs");
    await until(page, () => window.renderlyStudio.current.watching === "polling", null, {
      timeout: 5000,
    });
    await until(page, () => window.renderlyStudio.current.shown !== null, null, {
      timeout: 20_000,
    });
    const polled = Date.now();
    await write("retro-vhs", "effects/retro-vhs/vhs.frag", magenta);
    await until(
      page,
      async () => {
        const pixels = await window.renderlyStudio.read(12);
        return pixels !== null && pixels[0] === 255 && pixels[1] === 0 && pixels[2] === 255;
      },
      null,
      { timeout: 10_000 },
    );
    const pollMs = Date.now() - polled;

    // After a reload the folder comes back by itself (browser storage needs no permission; a
    // disk folder asks for one click, "Reconnect the pack folder").
    await page.reload();
    await until(page, () => window.renderlyTimeline?.sequence !== undefined, null, {
      timeout: 20_000,
    });
    await page.getByRole("button", { name: "Pack Studio", exact: true }).click();
    await until(
      page,
      () =>
        window.renderlyStudio.current.folder === "retro-vhs" &&
        window.renderlyStudio.current.shown !== null,
      null,
      { timeout: 20_000 },
    );

    const after = await revision();
    check(after === before, `Studio changed the project: revision ${before} → ${after}`);
    const cached = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const names = [];
      try {
        const cache = await root.getDirectoryHandle("pack-cache");
        for await (const name of cache.keys()) names.push(name);
      } catch {
        // no cache yet
      }
      return names.filter((n) => n.startsWith("example.") || n.startsWith("test."));
    });
    check(cached.length === 0, `Studio kept packs in the cache: ${cached.join(", ")}`);
    const pixels = /: (\d+) pixels, by up to (\d+) steps/.exec(leak);
    const ms = /([\d.]+) ms per frame/.exec(time)?.[1];
    return `open → effect on the sample ${onScreenMs} ms (Studio's own clock ${Math.round(studioMs)} ms); a saved shader on screen ${hotMs} ms after the write (${watching}), ${pollMs} ms when polling; the folder back after a page reload; compile and validation errors named with file and line while the last good version drew; Retro VHS and Soft Wipe pass determinism, the leaky pack fails it (${pixels?.[1]} pixels, up to ${pixels?.[2]} steps); Soft Wipe ends pass; frame time ${ms} ms on the sample; ${a11y.controls} controls with Studio open, no accessibility problem; revision unchanged; nothing cached`;
  },
  async "fonts: a project's fonts load from its folder offline, byte for byte; a missing one is stood in for"({
    context,
  }) {
    const mirror = await startMirror(buildMirror());
    try {
      const lab = await openLab(context);
      const folder = await lab.evaluate(() => mediaLab.createProject("Fonts offline"));
      await lab.close();
      const page = await openWithFonts(context, folder, "mirror");
      // The picker: search, choose Geist (from the mirror), add it.
      await page.getByRole("button", { name: "Fonts", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Fonts" });
      await dialog.getByRole("searchbox", { name: "Search fonts" }).fill("geist");
      await dialog.locator('[data-family="Geist"] .r-font-picker__choose').click();
      await dialog.getByRole("button", { name: "Add to the project" }).click();
      await until(page, () => window.renderlyFonts["store"].project.fonts.length === 1, null, {
        timeout: 20_000,
      });
      // Another script of the same face (font.addFiles), and a local file (WOFF2 → sfnt).
      const more = await page.evaluate(() =>
        window.renderlyFonts.addCatalogueFace(
          "Geist",
          { weight: 400, italic: false },
          { subsets: ["cyrillic"] },
        ),
      );
      check(more.ok, `adding Cyrillic failed: ${more.reason}`);
      const chooser = page.waitForEvent("filechooser");
      await dialog.getByRole("button", { name: "Add a font file" }).click();
      await (await chooser).setFiles(fileURLToPath(GEIST_MONO_FILE));
      await until(page, () => window.renderlyFonts["store"].project.fonts.length === 2, null, {
        timeout: 10_000,
      });
      await until(page, () => document.querySelectorAll('[data-font-state="ok"]').length === 2);
      await shots(page, dialog, "fonts-dialog");
      const a11y = await accessibility(page);
      check(a11y.problems.length === 0, `accessibility: ${a11y.problems.join("; ")}`);
      await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
        timeout: 10_000,
      });
      const online = await fontSnapshot(page);
      check(
        online.files.every((f) => f.from === "project" && f.hash === f.recorded),
        `online, fonts did not load from the project: ${JSON.stringify(online.files)}`,
      );
      const files = await readFolder(page, folder);
      const fontFiles = Object.keys(files).filter((p) => p.startsWith("fonts/"));
      check(fontFiles.length === 3, `the folder has ${fontFiles.join(", ")}`);
      const mirrorRequests = mirror.requests.length;

      // A fresh profile with no network but the app's own server: everything from the folder.
      const blocked = [];
      const fresh = await cleanProfile(context, blocked);
      try {
        const writer = await openLab(fresh);
        await writeFolder(writer, folder, files);
        await writer.close();
        const away = await openWithFonts(fresh, folder, "mirror");
        const offline = await fontSnapshot(away);
        compareSnapshots(online, offline);
        check(
          !blocked.some((url) => url.startsWith(MIRROR)),
          `the offline project asked the font source: ${blocked.filter((u) => u.startsWith(MIRROR)).join(", ")}`,
        );
      } finally {
        await fresh.close();
      }

      // Without Geist's Cyrillic file: Geist is missing, said once, and stood in for by the
      // project's other face (the source cannot be reached).
      const missingFile = fontFiles.find((p) => p.includes(".cyrillic."));
      const withoutOne = Object.fromEntries(
        Object.entries(files).filter(([path]) => path !== missingFile),
      );
      const fresh2 = await cleanProfile(context, []);
      try {
        const writer = await openLab(fresh2);
        await writeFolder(writer, folder, withoutOne);
        await writer.close();
        const away = await openWithFonts(fresh2, folder, "mirror");
        await until(
          away,
          () => document.body.textContent.includes("Geist is missing from this project"),
          null,
          { timeout: 10_000 },
        );
        const notice = await away.evaluate(
          () =>
            [...document.querySelectorAll(".r-toast")]
              .map((t) => t.textContent)
              .find((t) => t.includes("missing")) ?? "",
        );
        check(/shown in Geist Mono/.test(notice), `the notice says: ${notice}`);
        const resolution = await away.evaluate(() =>
          window.renderlyFonts.library.resolve({ family: "Geist", weight: 700, italic: false }),
        );
        check(
          resolution.status === "substituted" && resolution.key.family === "Geist Mono",
          `Geist resolves to ${JSON.stringify(resolution)}`,
        );
        await away.getByRole("button", { name: "Fonts", exact: true }).click();
        const missing = away.getByRole("dialog", { name: "Fonts" });
        await until(away, () => document.querySelector('[data-font-state="missing"]') !== null);
        const badge = await missing.locator('[data-font-state="missing"]').textContent();
        check(/Missing: shown in Geist Mono/.test(badge), `the dialog says: ${badge}`);
        await shots(away, missing, "fonts-missing");
      } finally {
        await fresh2.close();
      }
      return `Geist (variable; Latin from the picker, Cyrillic added) from the local mirror (${mirrorRequests} requests) and Geist Mono from a WOFF2 file: ${online.files.length} files, ${online.files.reduce((n, f) => n + f.size, 0)} bytes; in a fresh profile with the network blocked every file loaded from the project folder with the same SHA-256 and the canvas render was identical (${online.canvas.slice(0, 12)}…, each row differs from the fallback font); without one file, "Geist is missing" with Geist Mono shown in its place`;
    } finally {
      await mirror.close();
    }
  },

  async "text editor: add, words, font, size, fill, strokes, shadow, box, keys, preset, animation; one undo step each"({
    context,
  }) {
    const mirror = await startMirror(buildMirror());
    try {
      const lab = await openLab(context);
      const folder = await lab.evaluate(() => mediaLab.createProject("Text editor"));
      await lab.close();
      const page = await openWithFonts(context, folder, "mirror");
      const S = SECOND;
      /** The project (bytes without the revision, which is outside undo) and the selected text. */
      const state = () =>
        page.evaluate(() => {
          const store = window.renderlyFonts["store"];
          const project = store.project;
          const tracks = project.sequences[0].tracks;
          const selected = window.renderlyTimeline["options"].view.get().selection;
          const clip = tracks.flatMap((t) => t.clips).find((c) => c.id === selected[0]);
          return {
            undo: store.undoLabels.length,
            labels: store.undoLabels,
            bytes: JSON.stringify({ ...project, revision: 0 }),
            fonts: project.fonts,
            textTracks: tracks.filter((t) => t.kind === "text").length,
            selected,
            clip,
            text: clip?.components.find((c) => c.type === "text"),
            animation: clip?.components.find((c) => c.type === "textAnimation"),
          };
        });
      const waitFor = async (what, test, timeout = 10_000) => {
        const deadline = Date.now() + timeout;
        for (;;) {
          const now = await state();
          if (test(now)) return now;
          if (Date.now() > deadline)
            throw new Failure(`${what}: not reached; text ${JSON.stringify(now.text)}`);
          await page.waitForTimeout(100);
        }
      };
      // Every edit: one undo step, and the bytes before it kept for the undo check at the end.
      const before = [];
      const steps = [];
      const step = async (name, run, test, timeout) => {
        const was = await state();
        await run();
        const now = await waitFor(name, test, timeout);
        check(
          now.undo === was.undo + 1,
          `${name}: ${now.undo - was.undo} undo steps (${now.labels.slice(was.undo).join(", ")})`,
        );
        before.push(was.bytes);
        steps.push(name);
        return now;
      };
      const field = (label) => page.locator(`.inspector input[aria-label="${label} value"]`);
      const type = async (label, value) => {
        await field(label).fill(String(value));
        await field(label).press("Enter");
      };
      const setPlayhead = (t) =>
        page.evaluate((t) => window.renderlyTimeline["options"].view.set({ playhead: t }), t);

      // Add by key (T), then by the toolbar button at the same time (a second text track).
      await page.evaluate(() => document.activeElement?.blur());
      await step(
        "add by key",
        () => page.keyboard.press("t"),
        (s) => s.text?.content === "Your text" && s.textTracks === 1,
      );
      await step(
        "add by button",
        () => page.getByRole("button", { name: "Add text at the playhead" }).click(),
        (s) => s.text !== undefined && s.textTracks === 2,
      );
      await inspectorTab(page, "Text");
      check(
        (await inspectorTabs(page)).join(",") === "Text,Video,Animation,Effects",
        `a text clip's tabs: ${(await inspectorTabs(page)).join(", ")}`,
      );
      const words = page.locator(".inspector textarea");
      await step(
        "words",
        async () => {
          await words.fill("Hello\nworld");
          await words.press("Tab");
        },
        (s) => s.text?.content === "Hello\nworld",
      );

      // The font: from the picker (the local mirror), saved into the project with the text.
      await step(
        "font",
        async () => {
          await page.locator("#inspector-text-font").click();
          const dialog = page.getByRole("dialog", { name: "Choose a font" });
          await dialog.getByRole("searchbox", { name: "Search fonts" }).fill("geist");
          await dialog.locator('[data-family="Geist"] .r-font-picker__choose').click();
          const weight = dialog.locator('input[aria-label="Weight value"]');
          await weight.fill("700");
          await weight.press("Enter");
          await dialog.getByRole("button", { name: "Use this font" }).click();
        },
        (s) => s.fonts.length === 1 && s.text?.style.font.weight === 700,
        20_000,
      );
      check(
        !(await page.evaluate(() => !!document.querySelector("dialog[open]"))),
        "the font dialog stayed open",
      );
      const saved = await state();
      check(saved.fonts[0].family === "Geist", `the project font is ${saved.fonts[0].family}`);
      const files = await readFolder(page, folder);
      check(
        saved.fonts[0].files.every((f) => files[f.file] !== undefined),
        `font files not in the folder: ${saved.fonts[0].files.map((f) => f.file).join(", ")}`,
      );
      check(
        mirror.requests.some((r) => r.startsWith("geist/")),
        "nothing was asked of the local mirror",
      );

      await step(
        "size",
        () => type("Size", 120),
        (s) => s.text?.style.size === 120,
      );
      await step(
        "gradient fill",
        () =>
          page
            .getByRole("group", { name: "Fill kind" })
            .getByRole("button", { name: "Linear" })
            .click(),
        (s) => s.text?.style.fill.kind === "linear" && s.text.style.fill.stops.length === 2,
      );
      for (const n of [1, 2])
        await step(
          `stroke ${n}`,
          () => page.getByRole("button", { name: "Add a stroke", exact: true }).click(),
          (s) => s.text?.style.strokes.length === n,
        );
      await step(
        "stroke 2 width",
        async () => {
          const width = page
            .getByRole("group", { name: "Stroke 2" })
            .locator('input[aria-label="Width value"]');
          await width.fill("14");
          await width.press("Enter");
        },
        (s) => s.text?.style.strokes[1]?.width === 14,
      );
      await step(
        "shadow",
        () =>
          page
            .locator('section[aria-label="Shadow"]')
            .getByRole("group", { name: "Shadow" })
            .getByRole("button", { name: "On" })
            .click(),
        (s) => s.text?.style.shadow.enabled === true,
      );
      await step(
        "box",
        () =>
          page
            .locator('section[aria-label="Background box"]')
            .getByRole("group", { name: "Box" })
            .getByRole("button", { name: "On" })
            .click(),
        (s) => s.text?.style.box.enabled === true,
      );
      await step(
        "box padding",
        () => type("Padding X", 40),
        (s) => s.text?.style.box.padding[0] === 40,
      );
      // The Text tab in parts: the inspector panel scrolled to its top, middle and end.
      const panel = page.locator('section[aria-label="Inspector"]');
      for (const [part, at] of [
        ["top", 0],
        ["middle", 0.5],
        ["end", 1],
      ]) {
        await panel.locator(".r-panel__body").evaluate((body, at) => {
          body.scrollTop = (body.scrollHeight - body.clientHeight) * at;
        }, at);
        await shots(page, panel, `text-inspector-${part}`);
      }
      const a11y = await accessibility(page);
      check(a11y.problems.length === 0, `accessibility: ${a11y.problems.join("; ")}`);

      // Range styling (S4.4 with the inspector): "Hello" selected in the viewer's text editor,
      // its size set from the Size row; the edit ends as one undo step with a run for the range.
      await step(
        "size of a selected range",
        async () => {
          await page.evaluate(() => document.activeElement?.blur?.());
          await until(page, () => window.renderlyActions.isEnabled("text.edit"));
          await page.keyboard.press("Enter");
          await until(page, () => window.renderlyTextEdit?.debug().caret != null);
          await page.keyboard.press("Control+Home");
          for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
          await until(page, () => {
            const range = window.renderlyActions.ctx.textEditing?.selection();
            return range?.start === 0 && range.end === 5;
          });
          await page.locator("[data-text-range]").waitFor();
          await type("Size", 60);
          await until(page, () => window.renderlyTextEdit.debug().content !== undefined);
          await page.evaluate(() => window.renderlyActions.run("text.commitEdit"));
        },
        (s) =>
          (s.text?.runs ?? []).some((r) => r.start === 0 && r.end === 5 && r.style.size === 60) &&
          s.text.style.size === 120,
      );
      // The size keyed at 0.5 s (the row's diamond) and 3 s (typed there: a second key).
      await setPlayhead(S / 2);
      await step(
        "size key at 0.5 s",
        () => page.getByRole("button", { name: "Add a Size keyframe" }).click(),
        (s) => s.text?.keys?.["style.size"]?.length === 1,
      );
      await setPlayhead(3 * S);
      await step(
        "size key at 3 s",
        () => type("Size", 200),
        (s) => s.text?.keys?.["style.size"]?.length === 2,
      );
      const keyed = await state();
      const keys = keyed.text.keys["style.size"];
      check(
        keys[0].t === S / 2 && keys[0].v === 120 && keys[1].t === 3 * S && keys[1].v === 200,
        `size keys ${JSON.stringify(keys)}`,
      );
      // The row shows the keys: the playhead is on one; the previous one is a step back.
      await until(page, () =>
        [...document.querySelectorAll(".inspector button[aria-label]")].some(
          (b) =>
            b.getAttribute("aria-label") === "Remove the Size keyframe (right-click for easing)",
        ),
      );
      check(
        await page.getByRole("button", { name: "Previous Size keyframe" }).isEnabled(),
        "no previous size key to go to",
      );
      check(
        await field("Size")
          .inputValue()
          .then((v) => Number(v) === 200),
        "size not 200 at 3 s",
      );

      await step(
        "preset",
        () =>
          page
            .locator('section[aria-label="Style presets"]')
            .getByRole("button", { name: "Outline", exact: true })
            .click(),
        (s) => s.text?.style.strokes.length === 1 && s.text.style.strokes[0].width === 8,
      );

      // Text clips on the timeline: their words as the name, the text icon, the text fill.
      await shots(page, page.locator("section.timeline"), "text-timeline");
      // An in animation from the slot, then its duration.
      await inspectorTab(page, "Animation");
      await step(
        "in animation",
        () => choose(page, page.locator("#inspector-text-anim-in"), "Rise by word"),
        (s) => s.animation?.in?.animators?.[0]?.unit === "word",
      );
      await step(
        "in duration",
        () => type("In duration", 1.2),
        (s) => s.animation?.in?.duration === Math.round(1.2 * S),
      );
      await shots(page, page.locator('section[aria-label="Inspector"]'), "text-animation");
      const a11yAnim = await accessibility(page);
      check(a11yAnim.problems.length === 0, `accessibility: ${a11yAnim.problems.join("; ")}`);

      // Undo, one step at a time, gives back the bytes before each edit.
      for (let i = before.length - 1; i >= 0; i--) {
        await page.evaluate(() => window.renderlyFonts["store"].undo());
        const now = await state();
        check(now.bytes === before[i], `undoing "${steps[i]}" did not restore the project`);
      }
      return `${steps.length} edits (${steps.join(", ")}), each one undo step; undo restored the bytes before each; Geist 700 from the local mirror saved in the project folder (${saved.fonts[0].files.length} files) with the text taking it in the same step; size keys at 0.5 s (120) and 3 s (200); no accessibility problem with the Text and Animation tabs`;
    } finally {
      await mirror.close();
    }
  },

  async "fonts: ten families from Google load offline from the project folder (network)"({
    context,
  }) {
    if (!NETWORK) return "skipped: needs the network (run with --network)";
    const lab = await openLab(context);
    const folder = await lab.evaluate(() => mediaLab.createProject("Ten families"));
    await lab.close();
    const page = await openWithFonts(context, folder, "google");
    const added = [];
    for (const [family, style, subsets] of TEN_FAMILIES) {
      const result = await page.evaluate(
        ([family, style, subsets]) =>
          window.renderlyFonts.addCatalogueFace(family, style, subsets ? { subsets } : {}),
        [family, style, subsets],
      );
      check(result.ok, `${family}: ${result.reason}`);
      added.push(family);
    }
    const chooser = page.waitForEvent("filechooser");
    await page.evaluate(() => window.renderlyActions.run("fonts.addLocal"));
    await (await chooser).setFiles(fileURLToPath(GEIST_MONO_FILE));
    await until(page, () => window.renderlyFonts["store"].project.fonts.length === 10, null, {
      timeout: 10_000,
    });
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
      timeout: 10_000,
    });
    const online = await fontSnapshot(page);
    const families = new Set(online.files.map((f) => f.face));
    check(families.size === 10, `${families.size} families loaded`);
    const files = await readFolder(page, folder);
    const blocked = [];
    const fresh = await cleanProfile(context, blocked);
    try {
      const writer = await openLab(fresh);
      await writeFolder(writer, folder, files);
      await writer.close();
      const away = await openWithFonts(fresh, folder, "google");
      const offline = await fontSnapshot(away);
      compareSnapshots(online, offline);
      const fontRequests = blocked.filter((u) => /fonts\.(googleapis|gstatic)\.com/.test(u));
      check(fontRequests.length === 0, `asked Google offline: ${fontRequests.join(", ")}`);
    } finally {
      await fresh.close();
    }
    const scripts = [
      ...new Set(online.files.map((f) => f.subset.replace(/-\d+$/, " (slices)"))),
    ].join(", ");
    const variable = online.faces.filter((f) => f.variable).map((f) => f.family);
    return `${families.size} families (${online.files.length} files, ${online.files.reduce((n, f) => n + f.size, 0)} bytes; scripts ${scripts}; variable: ${variable.join(", ")}; one local file) saved from Google; a fresh profile with the network blocked loaded every file from the project folder with the same SHA-256 and drew the same canvas (${online.canvas.slice(0, 12)}…)`;
  },

  async "text: a new text in Geist draws with the app's own font, none added to the project"({
    context,
  }) {
    // A profile with no network but the app's own server: Geist can only come from the app.
    const blocked = [];
    const offline = await cleanProfile(context, blocked);
    try {
      const lab = await openLab(offline);
      const folder = await lab.evaluate(() => mediaLab.createProject("Geist text"));
      await lab.close();
      const page = await openWithFonts(offline, folder, "mirror");
      await page.evaluate((SECOND) => {
        const store = window.renderlyFonts["store"];
        const sequence = window.renderlyTimeline.sequence.id;
        for (const command of [
          { type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } },
          {
            type: "text.add",
            payload: {
              track: "t100000000000000",
              id: "t200000000000000",
              start: 0,
              duration: 2 * SECOND,
              content: "Default Geist",
            },
          },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        }
      }, SECOND);
      const frame = await settledTextFrame(page, 0.5 * SECOND);
      const fonts = await page.evaluate(() => window.renderlyFonts["store"].project.fonts.length);
      check(fonts === 0, `the project gained ${fonts} fonts`);
      check(blocked.length === 0, `requests outside the app: ${blocked.join(", ")}`);
      return `"Default Geist" in the default style drew ${frame.lit} lit pixels from the app's Geist with no project font`;
    } finally {
      await offline.close();
    }
  },

  async "captions: the Captions tab moves and restyles captions; one undo step each; preview equals export"({
    context,
  }) {
    const lab = await openLab(context);
    const folder = await lab.evaluate(() => mediaLab.createProject("Caption look"));
    await lab.close();
    const page = await openWithFonts(context, folder, "mirror");
    const T = Math.round(1.2 * SECOND);
    await page.evaluate(
      ({ SECOND, T }) => {
        const store = window.renderlyFonts["store"];
        const t = window.renderlyTimeline;
        const words = "Captions you can style yourself".split(" ");
        for (const command of [
          {
            type: "captions.addTrack",
            payload: { sequence: t.sequence.id, id: "c100000000000000" },
          },
          {
            type: "captions.add",
            payload: {
              track: "c100000000000000",
              id: "c200000000000000",
              start: 0,
              duration: 4 * SECOND,
              words: words.map((w, i) => ({
                start: (i * SECOND) / 2,
                end: ((i + 1) * SECOND) / 2,
                text: w,
              })),
              paginate: true,
            },
          },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        }
        t["options"].view.set({ selection: ["c200000000000000"], playhead: T });
      },
      { SECOND, T },
    );
    await inspectorTab(page, "Captions");
    // The frame at T, and the middle row of its lit pixels as a share of the height from the top.
    const frame = async () => {
      const f = await settledTextFrame(page, T);
      const row = await page.evaluate(() => {
        const bytes = window.textFrame;
        const { width, height } = window.renderlyTimeline.sequence;
        const w = Math.round(Math.sqrt(((bytes.length / 4) * width) / height));
        const h = bytes.length / 4 / w;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < bytes.length; i += 4)
          if (bytes[i] > 128) {
            sum += Math.floor(i / 4 / w);
            n++;
          }
        // GPU read-back rows run from the bottom of the picture.
        return 1 - sum / n / h;
      });
      return { ...f, row };
    };
    const steps = () => page.evaluate(() => window.renderlyFonts["store"].undoLabels.length);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyFonts["store"].undoLabels.length === n + 1, n);
    const plain = await frame();
    check(plain.row > 0.75, `the default caption sits at ${plain.row.toFixed(2)} of the height`);

    // Top, by the Placement section's button: one undo step, the caption drawn near the top.
    let before = await steps();
    await page
      .getByRole("group", { name: "Position" })
      .getByRole("button", { name: "Top" })
      .click();
    await oneMore(before);
    const top = await frame();
    check(top.row < 0.25, `the caption at the top sits at ${top.row.toFixed(2)} of the height`);

    // A bigger size, typed in its property row: more lit pixels, one undo step.
    before = await steps();
    const size = page.getByRole("textbox", { name: "Size value" });
    await size.fill("120");
    await size.press("Enter");
    await oneMore(before);
    const big = await frame();
    check(big.lit > top.lit * 2, `size 120 lit ${big.lit} pixels against ${top.lit}`);
    const label = await page.evaluate(() => window.renderlyFonts["store"].undoLabels[0]);
    check(label === "Style captions", `the undo step is "${label}"`);

    // Preview equals export.
    const versus = await page.evaluate(async (T) => {
      const exported = await window.renderlyExports.exportPixels(T);
      const shown = window.textFrame;
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);

    // Undo goes back to the top caption byte for byte; reset to the style, to the plain one.
    await page.evaluate(() => window.renderlyFonts["store"].undo());
    check((await frame()).hash === top.hash, "undoing the size did not restore the frame");
    await page.getByRole("button", { name: "Reset to the style" }).click();
    await until(page, () =>
      window.renderlyFonts["store"].project.sequences[0].tracks
        .flatMap((t) => t.clips)
        .every((c) => !c.components.some((k) => k.type === "captionLook")),
    );
    check((await frame()).hash === plain.hash, "reset to the style did not restore the frame");

    // No viewer handles on a caption: a selected text draws them, a selected caption draws none.
    const inked = () => {
      const canvas = document.querySelector(".viewer__overlay");
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
      return n;
    };
    await page.evaluate((SECOND) => {
      const store = window.renderlyFonts["store"];
      const sequence = window.renderlyTimeline.sequence.id;
      for (const command of [
        { type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } },
        {
          type: "text.add",
          payload: {
            track: "t100000000000000",
            id: "t200000000000000",
            start: 0,
            duration: 2 * SECOND,
            content: "Handles",
          },
        },
      ]) {
        const result = store.dispatch(command);
        if (!result.ok) throw new Error(result.error.message);
      }
      window.renderlyTimeline["options"].view.set({ selection: ["t200000000000000"] });
    }, SECOND);
    await until(page, `(${inked})() > 0`);
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ selection: ["c200000000000000"] }),
    );
    await until(page, `(${inked})() === 0`);
    return `the Captions tab moved the caption from ${plain.row.toFixed(2)} to ${top.row.toFixed(2)} of the height and size 120 lit ${big.lit} pixels against ${top.lit}, one undo step each; preview equals export (max 0); undo and reset restore the frames byte for byte; a selected caption draws no viewer handles (a selected text does)`;
  },

  async "captions: an export can leave them out of the picture, writing the subtitle file instead; the choice is remembered"({
    context,
  }) {
    const lab = await openLab(context);
    const folder = await lab.evaluate(() => mediaLab.createProject("Captions out"));
    await lab.close();
    const page = await openWithFonts(context, folder, "mirror");
    // The save picker writes into browser storage under the suggested names: "Captions out.mp4",
    // then "Captions out.srt" next to it.
    await page.evaluate(`(${stubSavePicker})()`);
    const T = Math.round(1.2 * SECOND);
    await page.evaluate(
      ({ SECOND, T }) => {
        const store = window.renderlyFonts["store"];
        const t = window.renderlyTimeline;
        const words = "Words that stay out of the picture".split(" ");
        for (const command of [
          {
            type: "captions.addTrack",
            payload: { sequence: t.sequence.id, id: "c100000000000000" },
          },
          {
            type: "captions.add",
            payload: {
              track: "c100000000000000",
              id: "c200000000000000",
              start: 0,
              duration: 3 * SECOND,
              words: words.map((w, i) => ({
                start: (i * SECOND) / 3,
                end: ((i + 1) * SECOND) / 3,
                text: w,
              })),
              paginate: true,
            },
          },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        }
        t["options"].view.set({ selection: [], playhead: T });
      },
      { SECOND, T },
    );
    const shown = await settledTextFrame(page, T);
    const revision = await page.evaluate(() => window.renderlyFonts["store"].project.revision);

    // The export path: burned in, it equals the preview; left out, the frame has no caption
    // pixels, and the project and the preview are unchanged.
    const versus = await page.evaluate(async (T) => {
      const lit = (bytes) => {
        let n = 0;
        for (let i = 0; i < bytes.length; i += 4) if (bytes[i] > 128) n++;
        return n;
      };
      const burned = await window.renderlyExports.exportPixels(T);
      const off = await window.renderlyExports.exportPixels(T, { captions: false });
      const preview = window.textFrame;
      let max = 0;
      for (let i = 0; i < preview.length; i++)
        max = Math.max(max, Math.abs(preview[i] - burned[i]));
      return { max, burnedLit: lit(burned), offLit: lit(off), sizes: [burned.length, off.length] };
    }, T);
    check(versus.max === 0, `burned in, the export differs from the preview by ${versus.max}`);
    check(versus.burnedLit > 500, `burned in lit ${versus.burnedLit} pixels`);
    check(versus.offLit === 0, `left out, ${versus.offLit} caption pixels remain`);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(
      (await page.evaluate(() => window.renderlyFonts["store"].project.revision)) === revision,
      "leaving captions out changed the project",
    );
    check(
      (await settledTextFrame(page, T)).hash === shown.hash,
      "leaving captions out of an export changed the preview",
    );

    // The dialog: "Not in the picture" turns the SRT file on and says where the words go.
    const exportOnce = async (captions) => {
      await page.keyboard.press("Control+E");
      const dialog = page.getByRole("dialog", { name: "Export" });
      await dialog.waitFor({ timeout: 5000 });
      await choose(page, dialog.getByLabel("Resolution", { exact: true }), "640 × 360");
      if (captions) await choose(page, dialog.getByLabel("Captions", { exact: true }), captions);
      const jobs = await page.evaluate(() => window.renderlyExports.jobs.list().length);
      await until(page, () => {
        const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
          x.textContent?.includes("Export…"),
        );
        return b && !b.disabled;
      });
      return { dialog, jobs };
    };
    let { dialog, jobs } = await exportOnce("Not in the picture");
    check(
      (await dialog.getByLabel("Subtitle file", { exact: true }).textContent())?.includes(
        "SRT next to the video",
      ),
      "leaving captions out did not turn the SRT file on",
    );
    check(
      await dialog.getByText("The picture has no captions.", { exact: false }).isVisible(),
      "the dialog does not say the words go into the subtitle file",
    );
    await dialog.getByRole("button", { name: "Export…" }).click();
    const finished = (n) =>
      until(
        page,
        (n) =>
          window.renderlyExports.jobs.list().length > n &&
          ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.list()[0].state),
        n,
        { timeout: 90_000 },
      );
    await finished(jobs);
    const out1 = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
    );
    check(out1.state === "done", `export ended ${out1.state}: ${JSON.stringify(out1.result)}`);
    // The exported file's frame at T, decoded at its 640 × 360 and counted: pixels lit like text.
    const litInFile = async () => {
      const lab = await openLab(context);
      try {
        return await lab.evaluate(async (at) => {
          const bytes = atob(await mediaLab.frameAt("Captions out.mp4", at, 640, 360));
          let n = 0;
          for (let i = 0; i < bytes.length; i += 4) if (bytes.charCodeAt(i) > 128) n++;
          return n;
        }, T / SECOND);
      } finally {
        await lab.close();
      }
    };
    const outFile = await inspect(context, "Captions out.mp4");
    const litOut = await litInFile();
    // The subtitle file was asked for next to the video and holds the words (written a moment
    // after the export starts: polled here, as an async check in waitForFunction passes at once).
    let srt = "";
    for (let i = 0; i < 100 && !srt.includes("picture"); i++) {
      srt = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("outside");
        const file = await dir.getFileHandle("Captions out.srt").catch(() => null);
        return file ? (await file.getFile()).text() : "";
      });
      if (!srt.includes("picture")) await page.waitForTimeout(100);
    }
    check(srt.includes("picture"), `the subtitle file holds ${JSON.stringify(srt.slice(0, 80))}`);

    // Burned in for comparison: the same export with captions in the picture.
    ({ dialog, jobs } = await exportOnce(null));
    // Remembered: the dialog opens on "Not in the picture" with the SRT file.
    check(
      (await dialog.getByLabel("Captions", { exact: true }).textContent())?.includes(
        "Not in the picture",
      ),
      "the dialog did not remember captions left out",
    );
    await choose(page, dialog.getByLabel("Captions", { exact: true }), "Drawn into the picture");
    await choose(page, dialog.getByLabel("Subtitle file", { exact: true }), "None");
    await dialog.getByRole("button", { name: "Export…" }).click();
    await finished(jobs);
    const out2 = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
    );
    check(out2.state === "done", `export ended ${out2.state}: ${JSON.stringify(out2.result)}`);
    const inFile = await inspect(context, "Captions out.mp4");
    const litIn = await litInFile();
    check(
      outFile.video.frames === inFile.video.frames && outFile.video.frames === 90,
      `frames: ${outFile.video.frames} without captions, ${inFile.video.frames} with them (want 90)`,
    );
    check(
      litOut === 0 && litIn > 200,
      `lit pixels in the exported frame at 1.2 s: ${litOut} without captions, ${litIn} with them`,
    );
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("renderly:export:v1")),
    );
    check(
      stored.choice.captions === "burn" && stored.choice.sidecar === "none",
      `remembered ${JSON.stringify(stored.choice)}`,
    );
    return `left out: 0 caption pixels on the export path (burned in: ${versus.burnedLit}, equal to the preview), project and preview unchanged; the dialog turned the SRT file on (${srt.split("\n").length} lines) and remembered the choice; exported files ${outFile.video.frames} frames each, the frame at 1.2 s lit on ${litOut} pixels without captions and ${litIn} with them`;
  },

  async "text: an export started while a text's fonts load waits for them"({ context }) {
    // A text changed to a font that has not loaded, and exported in the same moment: the export
    // takes the project as it was then and waits for that font, so the frame it writes has the
    // words in the new font (equal to the preview's once it has drawn), never without them.
    const blocked = [];
    const offline = await cleanProfile(context, blocked);
    try {
      const lab = await openLab(offline);
      const folder = await lab.evaluate(() => mediaLab.createProject("Fonts loading"));
      await lab.close();
      const page = await openWithFonts(offline, folder, "mirror");
      const T = 0.5 * SECOND;
      await page.evaluate((SECOND) => {
        const store = window.renderlyFonts["store"];
        const sequence = window.renderlyTimeline.sequence.id;
        for (const command of [
          { type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } },
          {
            type: "text.add",
            payload: {
              track: "t100000000000000",
              id: "t200000000000000",
              start: 0,
              duration: 2 * SECOND,
              content: "Fonts loading",
            },
          },
        ]) {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        }
      }, SECOND);
      const geist = await settledTextFrame(page, T);
      const raced = await page.evaluate(async (T) => {
        const store = window.renderlyFonts["store"];
        const result = store.dispatch({
          type: "text.setStyle",
          payload: {
            clips: ["t200000000000000"],
            style: { font: { family: "Geist Mono", weight: 700 } },
          },
        });
        if (!result.ok) throw new Error(result.error.message);
        // The feed has not resolved the new font yet: the export is asked for at once.
        const loaded = window.renderlyTextFonts
          .current()
          .some((f) => f.key.family === "Geist Mono");
        window.exportedWhileLoading = await window.renderlyExports.exportPixels(T);
        return { loaded };
      }, T);
      check(!raced.loaded, "the font had loaded before the export started: nothing was raced");
      const mono = await settledTextFrame(page, T);
      check(mono.hash !== geist.hash, "the preview did not change to the new font");
      const versus = await page.evaluate(() => {
        const shown = window.textFrame;
        const exported = window.exportedWhileLoading;
        let max = 0;
        let lit = 0;
        for (let i = 0; i < shown.length; i++)
          max = Math.max(max, Math.abs(shown[i] - exported[i]));
        for (let i = 0; i < exported.length; i += 4) if (exported[i] > 128) lit++;
        return { max, lit, sizes: [shown.length, exported.length] };
      });
      check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
      check(versus.lit > 500, `the exported frame has ${versus.lit} lit pixels: no words`);
      check(versus.max === 0, `the export differs from the preview by up to ${versus.max} steps`);
      check(blocked.length === 0, `requests outside the app: ${blocked.join(", ")}`);
      return `exported as Geist Mono 700 was asked for, before the feed had it: the frame waited for the font and equals the preview's (max 0, ${versus.lit} lit pixels)`;
    } finally {
      await offline.close();
    }
  },

  async "text: ten font families render the same frames offline; preview equals export"({
    context,
  }) {
    // Ten families from local files (the Noto fonts in .cache/fonts and the app's own Geist and
    // Geist Mono), so no font source is reached even online.
    const cache = new URL("../.cache/fonts/", import.meta.url);
    const noto = [
      "NotoSans.ttf",
      "NotoSansArabic.ttf",
      "NotoSansHebrew.ttf",
      "NotoSansDevanagari.ttf",
      "NotoSansTamil.ttf",
      "NotoSansThai.ttf",
      "NotoSansJP.ttf",
      "NotoColorEmoji.ttf",
    ].map((f) => new URL(f, cache));
    if (!existsSync(noto[0])) return "skipped: no fonts in .cache/fonts (pnpm fetch-fonts)";
    const files = [
      ...noto,
      new URL("geist/files/geist-latin-wght-normal.woff2", FONTSOURCE),
      GEIST_MONO_FILE,
    ];
    const lab = await openLab(context);
    const folder = await lab.evaluate(() => mediaLab.createProject("Ten text families"));
    await lab.close();
    const page = await openWithFonts(context, folder, "mirror");
    for (const [i, file] of files.entries()) {
      const chooser = page.waitForEvent("filechooser");
      await page.evaluate(() => window.renderlyActions.run("fonts.addLocal"));
      await (await chooser).setFiles(fileURLToPath(file));
      await until(page, (n) => window.renderlyFonts["store"].project.fonts.length === n, i + 1, {
        timeout: 20_000,
      });
    }
    const families = await page.evaluate(() =>
      window.renderlyFonts["store"].project.fonts.map((f) => f.family),
    );
    check(new Set(families).size === 10, `families: ${families.join(", ")}`);
    // One text with a run in each family (in the order added), an outline, a shadow and an in
    // animation, on a text track.
    const pieces = [
      "Hamburg ",
      "مرحبا ",
      "שלום ",
      "नमस्ते ",
      "வணக்கம் ",
      "สวัสดี ",
      "こんにちは ",
      "😀 ",
      "Geist ",
      "Mono",
    ];
    const T = 0.5 * SECOND;
    await page.evaluate(
      ({ pieces, families, SECOND }) => {
        const store = window.renderlyFonts["store"];
        const sequence = window.renderlyTimeline.sequence.id;
        const run = (command) => {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        };
        run({ type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } });
        let at = 0;
        const runs = pieces.map((piece, i) => {
          const r = { start: at, end: at + piece.length, style: { font: { family: families[i] } } };
          at += piece.length;
          return r;
        });
        run({
          type: "text.add",
          payload: {
            track: "t100000000000000",
            id: "t200000000000000",
            start: 0,
            duration: 3 * SECOND,
            content: pieces.join(""),
            style: {
              size: 64,
              strokes: [{ color: "#202020", width: 6, position: "outside" }],
              shadow: { enabled: true },
            },
            runs,
            boxMode: "fixed",
            width: 1600,
          },
        });
        run({
          type: "text.setAnimation",
          payload: {
            clips: ["t200000000000000"],
            slot: "in",
            animation: {
              duration: SECOND,
              animators: [
                {
                  unit: "character",
                  spread: 0.5,
                  properties: {
                    position: [
                      { t: 0, v: [0, 1] },
                      { t: 1, v: [0, 0] },
                    ],
                    opacity: [
                      { t: 0, v: 0 },
                      { t: 1, v: 1 },
                    ],
                  },
                },
              ],
            },
          },
        });
      },
      { pieces, families, SECOND },
    );
    const settledFrame = (page) => settledTextFrame(page, T);
    const online = await settledFrame(page);
    // Every character had a font (a missing one is said in a toast, once).
    const missing = await page.evaluate(() =>
      [...document.querySelectorAll(".r-toast")]
        .map((t) => t.textContent)
        .filter((t) => /in no font|No font can draw/.test(t)),
    );
    check(missing.length === 0, `missing characters: ${missing.join("; ")}`);
    const versus = await page.evaluate(async (T) => {
      const exported = await window.renderlyExports.exportPixels(T);
      const shown = window.textFrame;
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
      timeout: 10_000,
    });
    const saved = await readFolder(page, folder);
    const fontFiles = Object.keys(saved).filter((p) => p.startsWith("fonts/"));
    check(fontFiles.length === 10, `the folder has ${fontFiles.length} font files`);
    const blocked = [];
    const fresh = await cleanProfile(context, blocked);
    let offline;
    try {
      const writer = await openLab(fresh);
      await writeFolder(writer, folder, saved);
      await writer.close();
      const away = await openWithFonts(fresh, folder, "mirror");
      offline = await settledFrame(away);
    } finally {
      await fresh.close();
    }
    check(offline.hash === online.hash, "the frame drawn offline differs from the online one");
    check(blocked.length === 0, `requests outside the app offline: ${blocked.join(", ")}`);
    return `ten families (${families.join(", ")}) in one text with an outline, a shadow and an in animation: at 0.5 s preview equals export (max 0, ${online.lit} lit pixels); in a fresh profile with the network blocked the project folder's ${fontFiles.length} font files drew the same frame (SHA-256 ${online.hash.slice(0, 12)}…); no request left the app`;
  },

  async "text animations: builtin.text by the inspector after a hover that changes nothing; right to left; emoji in colour; preview equals export; a pinned pack offline"({
    context,
  }) {
    const cache = new URL("../.cache/fonts/", import.meta.url);
    const fontFiles = ["NotoSansArabic.ttf", "NotoColorEmoji.ttf"].map((f) => new URL(f, cache));
    if (!existsSync(fontFiles[0])) return "skipped: no fonts in .cache/fonts (pnpm fetch-fonts)";
    const lab = await openLab(context);
    const folder = await lab.evaluate(() => mediaLab.createProject("Text animations"));
    await lab.close();
    const page = await openWithFonts(context, folder, "mirror");
    for (const [i, file] of fontFiles.entries()) {
      const chooser = page.waitForEvent("filechooser");
      await page.evaluate(() => window.renderlyActions.run("fonts.addLocal"));
      await (await chooser).setFiles(fileURLToPath(file));
      await until(page, (n) => window.renderlyFonts["store"].project.fonts.length === n, i + 1, {
        timeout: 20_000,
      });
    }
    const families = await page.evaluate(() =>
      window.renderlyFonts["store"].project.fonts.map((f) => f.family),
    );
    const arabic = families.find((f) => /arabic/i.test(f));
    const emoji = families.find((f) => /emoji/i.test(f));
    check(arabic && emoji, `families: ${families.join(", ")}`);
    // Two lines of Arabic (read right to left, top line first) with an emoji in its own run.
    const line0 = "مرحبا بالعالم ";
    const smile = "😀";
    const content = `${line0}${smile}\nسلام عليكم`;
    const CLIP = "t200000000000000";
    await page.evaluate(
      ({ content, arabic, emoji, from, CLIP, SECOND }) => {
        const store = window.renderlyFonts["store"];
        const sequence = window.renderlyTimeline.sequence.id;
        const run = (command) => {
          const result = store.dispatch(command);
          if (!result.ok) throw new Error(result.error.message);
        };
        run({ type: "track.add", payload: { sequence, id: "t100000000000000", kind: "text" } });
        run({
          type: "text.add",
          payload: {
            track: "t100000000000000",
            id: CLIP,
            start: 0,
            duration: 3 * SECOND,
            content,
            style: { size: 120, font: { family: arabic } },
            runs: [{ start: from, end: from + 2, style: { font: { family: emoji } } }],
          },
        });
        window.renderlyTimeline["options"].view.set({ selection: [CLIP], playhead: SECOND / 2 });
      },
      { content, arabic, emoji, from: line0.length, CLIP, SECOND },
    );
    const T = 0.5 * SECOND;
    /** The preview at `t` once settled: hash, lit pixels, their mean x, and coloured pixels. */
    const frameAt = (t) =>
      page.evaluate(async (t) => {
        await window.renderlyViewer.settled();
        const bytes = await window.renderlyViewer.preview.readFrame(t);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        const width = window.renderlyTimeline.sequence.width;
        let lit = 0;
        let sumX = 0;
        let coloured = 0;
        for (let i = 0; i < bytes.length; i += 4) {
          const [r, g, b] = [bytes[i], bytes[i + 1], bytes[i + 2]];
          if (Math.max(r, g, b) > 128) {
            lit++;
            sumX += (i / 4) % width;
          }
          if (Math.max(r, g, b) - Math.min(r, g, b) > 80) coloured++;
        }
        return {
          hash: [...digest].map((x) => x.toString(16).padStart(2, "0")).join(""),
          lit,
          x: lit ? sumX / lit / width : 0,
          coloured,
        };
      }, t);
    /** Polls the preview at `t` until `test` holds (fonts, packs and hovers arrive later). */
    const frameWhen = async (t, test, what, timeout = 20_000) => {
      const deadline = Date.now() + timeout;
      for (;;) {
        const frame = await frameAt(t);
        if (test(frame)) return frame;
        if (Date.now() > deadline)
          throw new Failure(`${what}: not reached (last ${JSON.stringify(frame)})`);
        await page.waitForTimeout(100);
      }
    };
    const project = () =>
      page.evaluate(() => {
        const store = window.renderlyFonts["store"];
        return {
          revision: store.project.revision,
          undo: store.undoLabels.length,
          bytes: JSON.stringify({ ...store.project, revision: 0 }),
          packs: store.project.packs,
          animation: store.project.sequences[0].tracks
            .flatMap((t) => t.clips)
            .find((c) => c.id === "t200000000000000")
            ?.components.find((c) => c.type === "textAnimation"),
        };
      });
    /** The preview at `t` against the export path's frame there: the largest difference. */
    const versusExport = async (t) => {
      await settledTextFrame(page, t);
      return page.evaluate(async (t) => {
        const exported = await window.renderlyExports.exportPixels(t);
        const shown = window.textFrame;
        let max = shown.length === exported.length ? 0 : 255;
        for (let i = 0; i < shown.length; i++)
          max = Math.max(max, Math.abs(shown[i] - exported[i]));
        return max;
      }, t);
    };

    // --- 1. The text as it is, then a hover over builtin.text items: no command, no revision. ---
    log("  text animations: step 1");
    const plain = await frameWhen(T, (f) => f.lit > 2000 && f.coloured > 200, "the plain text");
    await settledTextFrame(page, T);
    const before = await project();
    await inspectorTab(page, "Animation");
    const field = page.locator("#inspector-text-anim-in");
    await field.click();
    const list = page.locator(`[id="${await field.getAttribute("aria-controls")}"]`);
    const typewriter = list.locator('[data-value="pack:builtin.text/typewriter-in@1.0.0"]');
    const slide = list.locator('[data-value="pack:builtin.text/slide-in@1.0.0"]');
    await typewriter.waitFor({ timeout: 20_000 });
    const options = await list.locator('[data-value^="pack:builtin.text/"]').count();
    await typewriter.hover();
    const hoverTypewriter = await frameWhen(
      T,
      (f) => f.hash !== plain.hash && f.lit < plain.lit,
      "the typewriter hover on the picture",
    );
    const preview = await typewriter.locator("video").getAttribute("src");
    check(/typewriter-in/.test(preview ?? ""), `the highlighted option plays ${preview}`);
    await slide.hover();
    const hoverSlide = await frameWhen(
      T,
      (f) => f.hash !== plain.hash && f.hash !== hoverTypewriter.hash,
      "the slide hover on the picture",
    );
    // The open picker with its stills and the highlighted preview, for the eye (both themes).
    await shots(page, page, "text-animation-picker");
    await page.keyboard.press("Escape");
    const afterHover = await frameWhen(T, (f) => f.hash === plain.hash, "the picture back");
    const hovered = await project();
    check(hovered.revision === before.revision, `hovering changed the revision`);
    check(hovered.undo === before.undo, `hovering added ${hovered.undo - before.undo} undo steps`);
    check(hovered.bytes === before.bytes, "hovering changed the project");
    check(afterHover.lit === plain.lit, "the picture after the hover differs");

    // --- 2. Typewriter in from the inspector: one undo step, builtin.text not pinned. ---
    log("  text animations: step 2");
    // Two options are called Typewriter (the app's inline one and builtin.text's): by its value.
    await field.click();
    await typewriter.click();
    const applied = await (async () => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const now = await project();
        if (now.animation?.in?.pack === "builtin.text") return now;
        if (Date.now() > deadline) throw new Failure("typewriter in was not applied");
        await page.waitForTimeout(100);
      }
    })();
    check(applied.undo === before.undo + 1, `applying took ${applied.undo - before.undo} steps`);
    check(applied.animation.in.item === "typewriter-in", `in: ${applied.animation.in.item}`);
    check(
      !applied.packs.some((p) => p.id === "builtin.text"),
      "builtin.text was pinned in the project",
    );
    // It animates: the text grows from the right of the top line (Arabic reads right to left).
    const early = await frameWhen(0.1 * SECOND, (f) => f.lit > 0, "typewriter at 0.1 s");
    const middle = await frameWhen(T, (f) => f.lit > early.lit, "typewriter at 0.5 s");
    const done = await frameWhen(2 * SECOND, (f) => f.lit > middle.lit, "typewriter done");
    check(early.x > plain.x + 0.05, `typewriter starts at the right: ${early.x} vs ${plain.x}`);
    const typewriterExport = await versusExport(0.3 * SECOND);
    check(typewriterExport === 0, `typewriter: export differs by ${typewriterExport}`);

    // --- 3. Slide in and the wave loop on the same two lines: preview equals export. ---
    log("  text animations: step 3");
    const setAnimation = (slot, item, seconds) =>
      page.evaluate(
        ({ slot, item, seconds, SECOND }) => {
          const result = window.renderlyFonts["store"].dispatch({
            type: "text.setAnimation",
            payload: {
              clips: ["t200000000000000"],
              slot,
              animation: item
                ? {
                    duration: Math.round(seconds * SECOND),
                    pack: "builtin.text",
                    item,
                    version: "1.0.0",
                  }
                : null,
            },
          });
          if (!result.ok) throw new Error(result.error.message);
        },
        { slot, item, seconds, SECOND },
      );
    await setAnimation("in", "slide-in", 0.7);
    const slid = await frameWhen(0.3 * SECOND, (f) => f.hash !== plain.hash, "slide in moves");
    const slideExport = await versusExport(0.3 * SECOND);
    check(slideExport === 0, `slide: export differs by ${slideExport}`);
    await setAnimation("in", null);
    await setAnimation("loop", "wave-loop", 1);
    const waved = await frameWhen(1.15 * SECOND, (f) => f.hash !== plain.hash, "the wave moves");
    const waveExport = await versusExport(1.15 * SECOND);
    check(waveExport === 0, `wave: export differs by ${waveExport}`);
    await setAnimation("loop", null);

    // --- 4. Emoji in colour, preview equals export. ---
    log("  text animations: step 4");
    const coloured = await frameWhen(2 * SECOND, (f) => f.hash === plain.hash, "the plain text");
    const emojiExport = await versusExport(2 * SECOND);
    check(emojiExport === 0, `emoji: export differs by ${emojiExport}`);

    // --- 5. A pack only this check has, pinned, animates after a reload offline. ---
    log("  text animations: step 5");
    const PACK = {
      "pack.json": JSON.stringify({
        format: "renderly-pack",
        formatVersion: 1,
        id: "test.textdrop",
        version: "1.0.0",
        name: "Text drop",
        author: { name: "Tests" },
        license: "MIT",
        items: [{ type: "textAnimation", path: "text-animations/drop-in.json" }],
      }),
      "text-animations/drop-in.json": JSON.stringify({
        id: "drop-in",
        name: "Test drop",
        kind: "in",
        duration: 1,
        animators: [
          {
            unit: "word",
            spread: 0.5,
            properties: {
              position: [
                { t: 0, v: [0, -1.5], ease: "easeOut" },
                { t: 1, v: [0, 0] },
              ],
              opacity: [
                { t: 0, v: 0 },
                { t: 1, v: 1 },
              ],
            },
          },
        ],
      }),
    };
    const problems = await page.evaluate((files) => window.renderlyEffects.add(files), PACK);
    check(problems.length === 0, `the test pack is valid: ${problems}`);
    await choose(page, field, "Test drop");
    const pinned = await (async () => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const now = await project();
        if (now.animation?.in?.pack === "test.textdrop") return now;
        if (Date.now() > deadline) throw new Failure("the test pack's animation was not applied");
        await page.waitForTimeout(100);
      }
    })();
    const pin = pinned.packs.find((p) => p.id === "test.textdrop");
    check(pin?.hash?.startsWith("sha256-"), `the pack is pinned: ${JSON.stringify(pinned.packs)}`);
    const D = 0.7 * SECOND;
    const dropped = await frameWhen(D, (f) => f.hash !== plain.hash, "the test drop animates");
    const online = await settledTextFrame(page, D);
    check(online.hash === dropped.hash, "the test drop frame is not stable");
    // Copied into the project folder when first used, and saved.
    let saved;
    const deadline = Date.now() + 15_000;
    for (;;) {
      saved = await readFolder(page, folder).catch(() => ({}));
      const json = saved["project.json"] ? atob(saved["project.json"]) : "";
      if (
        saved["packs/test.textdrop@1.0.0/text-animations/drop-in.json"] !== undefined &&
        json.includes("test.textdrop") &&
        (await page.evaluate(() => document.querySelector(".r-status")?.textContent)) === "Saved"
      )
        break;
      if (Date.now() > deadline) throw new Failure("the pack was not copied into the folder");
      await page.waitForTimeout(200);
    }
    saved = await readFolder(page, folder);
    log("  text animations: offline");
    const blocked = [];
    const fresh = await cleanProfile(context, blocked);
    let offline;
    try {
      const writer = await openLab(fresh);
      await writeFolder(writer, folder, saved);
      await writer.close();
      const away = await openWithFonts(fresh, folder, "mirror");
      await away.evaluate(() => window.renderlyProjectPacks?.settled());
      await until(
        away,
        () => window.renderlyItems?.textAnimation("test.textdrop/drop-in@1.0.0") !== undefined,
        null,
        { timeout: 20_000 },
      );
      await away.evaluate(
        (playhead) => window.renderlyTimeline["options"].view.set({ playhead }),
        D,
      );
      offline = await settledTextFrame(away, D);
    } finally {
      await fresh.close();
    }
    check(offline.hash === online.hash, "the test drop drawn offline differs from the online one");
    check(blocked.length === 0, `requests outside the app offline: ${blocked.join(", ")}`);
    return [
      `${options} builtin.text in-animations listed; hovering typewriter then slide changed the picture (${plain.lit} → ${hoverTypewriter.lit} and ${hoverSlide.lit} lit pixels) with 0 revisions, 0 undo steps and the project unchanged, and Escape put it back byte for byte`,
      `typewriter in applied in 1 undo step (builtin.text not pinned): ${early.lit} → ${middle.lit} → ${done.lit} lit pixels at 0.1, 0.5 and 2 s, starting at the right (mean x ${early.x.toFixed(2)} against ${plain.x.toFixed(2)})`,
      `two Arabic lines, export equals preview: typewriter max ${typewriterExport}, slide max ${slideExport} (${slid.lit} lit), wave max ${waveExport} (${waved.lit} lit)`,
      `emoji in colour: ${coloured.coloured} coloured pixels, export max ${emojiExport}`,
      `test.textdrop@1.0.0 pinned (${pin.hash.slice(0, 19)}…), copied into packs/, drew the same frame in a fresh profile offline (SHA-256 ${online.hash.slice(0, 12)}…); no request left the app`,
    ].join("; ");
  },

  async "fonts: the picker scrolls the whole catalogue without jank"({ context }) {
    const mirror = await startMirror(buildMirror());
    try {
      const lab = await openLab(context);
      const folder = await lab.evaluate(() => mediaLab.createProject("Font scroll"));
      await lab.close();
      const page = await openWithFonts(context, folder, NETWORK ? "google" : "mirror");
      await page.getByRole("button", { name: "Fonts", exact: true }).click();
      await until(page, () => document.querySelector("[data-font-list] li") !== null, null, {
        timeout: 20_000,
      });
      // The editor has only just opened: its own start (the effects library's thumbnails, for
      // one) still renders now and then. Measure the picker once the page has been quiet for half
      // a second (no frame over 20 ms), up to ten seconds.
      const settled = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const start = performance.now();
            let quietSince = start;
            let last = start;
            const step = (now) => {
              if (now - last > 20) quietSince = now;
              last = now;
              if (now - quietSince > 500) return resolve(Math.round(now - start));
              if (now - start > 10_000) return resolve(null);
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
            // Animation frames stop altogether in a page that is not shown.
            setTimeout(
              () => resolve(`no quiet half second; visibility ${document.visibilityState}`),
              12_000,
            );
          }),
      );
      check(typeof settled === "number", `the page never went quiet: ${settled}`);
      const result = await page.evaluate(async () => {
        const list = document.querySelector("[data-font-list]");
        const total = Number(
          document.querySelector("[data-font-list] li").getAttribute("aria-setsize"),
        );
        const longTasks = [];
        const observer = new PerformanceObserver((entries) => {
          for (const entry of entries.getEntries()) longTasks.push(entry.duration);
        });
        observer.observe({ type: "longtask", buffered: false });
        const frames = [];
        let rendered = 0;
        // Never wait for ever: a scroll that stops short of the end is reported, not hung on.
        const stuck = await new Promise((resolve) => {
          const begun = performance.now();
          let last = begun;
          const step = (now) => {
            frames.push(now - last);
            last = now;
            // The rows on screen must be the ones for this scroll position.
            const top = Math.floor(list.scrollTop / 44);
            if (list.querySelector(`li[data-index="${top}"]`)) rendered++;
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) return resolve(null);
            if (now - begun > 20_000)
              return resolve(
                `scrollTop ${list.scrollTop}, clientHeight ${list.clientHeight}, scrollHeight ${list.scrollHeight}, ${frames.length} frames, visibility ${document.visibilityState}`,
              );
            list.scrollTop += 260;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
          setTimeout(
            () =>
              resolve(
                `no animation frames: ${frames.length} frames, scrollTop ${list.scrollTop}, visibility ${document.visibilityState}`,
              ),
            25_000,
          );
        });
        if (stuck) return { stuck };
        observer.disconnect();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const lastRow = list.querySelector(`li[data-index="${total - 1}"]`);
        const worstAt = frames.indexOf(Math.max(...frames.slice(1)));
        const sorted = frames.slice(1).sort((a, b) => a - b);
        const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
        return {
          total,
          frames: sorted.length,
          median: at(0.5),
          p95: at(0.95),
          worst: sorted.at(-1),
          worstAt,
          longTasks,
          rendered,
          lastRow: lastRow?.getAttribute("data-family") ?? null,
          rows: list.querySelectorAll("li").length,
        };
      });
      check(!result.stuck, `the scroll never reached the end: ${result.stuck}`);
      check(result.total > 1700, `the list has ${result.total} families`);
      check(result.lastRow !== null, "the last family was not rendered at the bottom");
      check(result.rows < 40, `${result.rows} rows rendered at once (not virtualised)`);
      check(result.p95 < 25, `p95 frame ${result.p95.toFixed(1)} ms`);
      check(
        result.worst < 60,
        `worst frame ${result.worst.toFixed(1)} ms (frame ${result.worstAt})`,
      );
      // Previews load for the rows on screen once scrolling rests.
      await page.evaluate(() => {
        const list = document.querySelector("[data-font-list]");
        list.scrollTop = 0;
      });
      await page.getByRole("dialog", { name: "Fonts" }).getByRole("searchbox").fill("geist");
      await until(
        page,
        () => document.querySelector('[data-family="Geist"] [data-preview="ready"]') !== null,
        null,
        { timeout: 10_000 },
      );
      return `after the page was quiet (${settled} ms), ${result.total} families top to bottom in ${result.frames} frames, 260 px a frame: median ${result.median.toFixed(1)} ms, p95 ${result.p95.toFixed(1)} ms, worst ${result.worst.toFixed(1)} ms (frame ${result.worstAt}); ${result.longTasks.length} long tasks${result.longTasks.length ? ` (up to ${Math.max(...result.longTasks).toFixed(0)} ms)` : ""}; at most ${result.rows} rows in the page; previews from ${NETWORK ? "Google" : "the local mirror"}, Geist's drawn in itself after the search`;
    } finally {
      await mirror.close();
    }
  },

  // Interface scale (decision 0025): root `zoom`. At 90 % and 150 % a clip is hit where it is
  // drawn, a drag moves it by the pointer's distance in the timeline's own pixels, a viewer handle
  // lands under the pointer, canvases keep one backing pixel per device pixel, the setting
  // survives a reload, and the accessibility check passes at 150 %.
  async "interface scale: pointers and canvases at 90% and 150%"({ context }) {
    const folder = await projectWith(context, "Scaled", [
      ["a.webm", 2, "a", false],
      ["b.webm", 2, "b", false],
    ]);
    let page = await openEditor(context, folder);
    await until(page, () => document.querySelectorAll(".r-bin__item").length === 2);
    // Two clips on a free track (the main track is magnetic), snapping off: a drag moves a clip
    // by the pointer alone.
    const ids = await page.evaluate((SECOND) => {
      const t = window.renderlyTimeline;
      const [a, b] = t["project"].media;
      t.addMedia(a, 0, null);
      const track = t.sequence.tracks[0].id;
      t["options"].store.dispatch({
        type: "track.set",
        payload: { tracks: [track], magnetic: false },
      });
      t.addMedia(b, 4 * SECOND, track);
      t.setSnapping(false);
      return t.sequence.tracks[0].clips.map((c) => c.id);
    }, SECOND);
    check(ids.length === 2, `two clips on V1: ${ids.length}`);

    const setScale = async (percent) => {
      await page.evaluate((p) => window.renderlyActions.run(`interface.scale${p}`), percent);
      await until(
        page,
        (z) => Math.abs(document.documentElement.currentCSSZoom - z) < 1e-6,
        percent / 100,
      );
      // The canvases resize on the next display frame.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
    };
    const results = [];
    for (const percent of [90, 150]) {
      await setScale(percent);
      const zoom = percent / 100;
      const state = () =>
        page.evaluate(() => {
          const t = window.renderlyTimeline;
          return {
            clips: t.sequence.tracks[0].clips.map((c) => ({ id: c.id, start: c.start })),
            selection: t["options"].view.get().selection,
            flicksPerPixel: t["options"].view.get().zoom,
            frame: (705_600_000 * t.sequence.fps[1]) / t.sequence.fps[0],
          };
        });

      // Backing stores: the timeline, the overlay and a meter hold CSS size × dpr × scale.
      const stores = await page.evaluate(() => {
        const one = (canvas) => {
          if (!canvas) return null;
          const expected = Math.round(
            canvas.clientWidth * devicePixelRatio * canvas.currentCSSZoom,
          );
          return { backing: canvas.width, expected, zoom: canvas.currentCSSZoom };
        };
        return {
          timeline: one(window.renderlyTimeline["canvas"]),
          overlay: one(window.renderlyOverlay["canvas"]),
          meter: one(document.querySelector("canvas.viewer__meter")),
        };
      });
      for (const [name, s] of Object.entries(stores)) {
        check(s, `the ${name} canvas is on screen at ${percent}%`);
        check(
          Math.abs(s.zoom - zoom) < 1e-6 && Math.abs(s.backing - s.expected) <= 1,
          `${name} at ${percent}%: backing ${s.backing} px, CSS size × dpr × scale ${s.expected}`,
        );
      }

      // Each clip is drawn where clipBox says, independently of the zoom code: the backing store
      // pixel under the box's centre (window position mapped through the canvas's own rectangle)
      // differs from the empty track between the clips.
      const boxes = await page.evaluate(
        (ids) => ids.map((id) => window.renderlyTimeline.clipBox(id)),
        ids,
      );
      const drawn = await page.evaluate(([a, b]) => {
        const canvas = window.renderlyTimeline["canvas"];
        const rect = canvas.getBoundingClientRect();
        const g = canvas.getContext("2d");
        const at = (x, y) => [
          ...g.getImageData(
            Math.round(((x - rect.left) * canvas.width) / rect.width),
            Math.round(((y - rect.top) * canvas.height) / rect.height),
            1,
            1,
          ).data,
        ];
        const mid = (box) => [box.x + box.width / 2, box.y + box.height / 2];
        const gap = [(a.x + a.width + b.x) / 2, a.y + a.height / 2];
        return { a: at(...mid(a)), b: at(...mid(b)), gap: at(...gap) };
      }, boxes);
      const differs = (p, q) => p.some((v, i) => Math.abs(v - q[i]) > 24);
      check(
        differs(drawn.a, drawn.gap) && differs(drawn.b, drawn.gap),
        `at ${percent}% the clips are drawn where their boxes are: ${JSON.stringify(drawn)}`,
      );

      // A click on the second clip at its drawn centre selects it (not the first, not nothing).
      const b = boxes[1];
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await until(
        page,
        (id) => window.renderlyTimeline["options"].view.get().selection[0] === id,
        ids[1],
      );
      check((await state()).selection.length === 1, `one clip selected at ${percent}%`);

      // A drag of 90 window pixels moves it by 90 / scale of the timeline's own pixels.
      const before = await state();
      const dx = 90;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      for (let i = 1; i <= 15; i++) {
        await page.mouse.move(b.x + b.width / 2 + (dx * i) / 15, b.y + b.height / 2);
        await page.waitForTimeout(8);
      }
      await page.mouse.up();
      const after = await state();
      const moved = after.clips[1].start - before.clips[1].start;
      const expected = (dx / zoom) * before.flicksPerPixel;
      check(
        Math.abs(moved - expected) <= before.frame,
        `at ${percent}% a ${dx} px drag moved the clip ${moved} flicks, expected ${expected} (± a frame)`,
      );
      check(after.clips[0].start === before.clips[0].start, "the other clip stayed");
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());

      // The viewer: the move handle dragged by (60, 30) window pixels ends under the pointer, and
      // the position moves by the same distance in frame pixels.
      await page.evaluate((id) => {
        const t = window.renderlyTimeline;
        t["options"].view.set({ selection: [id], playhead: 0 });
      }, ids[0]);
      await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
      const position = () =>
        page.evaluate((id) => {
          const clip = window.renderlyTimeline.sequence.tracks[0].clips.find((c) => c.id === id);
          return clip.components.find((c) => c.type === "transform")?.position ?? [0, 0];
        }, ids[0]);
      const from = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
      const p0 = await position();
      const picture = await page.evaluate(() => window.renderlyOverlay["picture"]());
      const [hx, hy] = [60, 30];
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let i = 1; i <= 15; i++) {
        await page.mouse.move(from.x + (hx * i) / 15, from.y + (hy * i) / 15);
        await page.waitForTimeout(8);
      }
      await page.mouse.up();
      const to = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
      const p1 = await position();
      // Position is a fraction of the frame; the picture is picture.width of the overlay's own
      // pixels wide, each `zoom` window pixels.
      const perWindowPx = 1 / (picture.width * zoom);
      check(
        Math.abs(to.x - (from.x + hx)) <= 1.5 && Math.abs(to.y - (from.y + hy)) <= 1.5,
        `at ${percent}% the handle landed at ${to.x.toFixed(1)},${to.y.toFixed(1)}, the pointer at ${from.x + hx},${from.y + hy}`,
      );
      check(
        Math.abs(p1[0] - p0[0] - hx * perWindowPx) <= perWindowPx * 1.5,
        `at ${percent}% the position moved ${p1[0] - p0[0]} of the frame, expected ${hx * perWindowPx}`,
      );
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
      await page.screenshot({ path: out(`interface-scale-${percent}.png`) });
      results.push(
        `${percent}%: backing ${stores.timeline.backing}/${stores.overlay.backing}/${stores.meter.backing} px, drag ${moved} flicks, handle Δ ${(to.x - from.x).toFixed(1)} px`,
      );
    }

    // The setting survives a reload (150 % chosen last).
    await page.close();
    page = await openEditor(context, folder);
    const stored = await page.evaluate(() => localStorage.getItem("renderly:ui-scale:v1"));
    const zoomNow = await page.evaluate(() => document.documentElement.currentCSSZoom);
    check(
      stored === JSON.stringify({ version: 1, scale: 1.5 }) && zoomNow === 1.5,
      `after a reload: stored ${stored}, zoom ${zoomNow}`,
    );

    // Accessibility at 150 %: names, tab order, focus rings.
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t["options"].view.set({ selection: [t.sequence.tracks[0].clips[0].id] });
    });
    await until(page, () => document.querySelector('section[aria-label="Transform"]') !== null);
    const a = await accessibility(page);
    check(a.problems.length === 0, `editor at 150%:\n  ${a.problems.join("\n  ")}`);
    await page.evaluate(() => window.renderlyActions.run("interface.scale100"));
    return `${results.join("; ")}; reload kept 150%; accessibility at 150%: ${a.controls} controls, no problems`;
  },

  async "parenting: a null from the toolbar, a parent from the inspector, the null's handle; one step each"({
    context,
  }) {
    const folder = await projectWith(context, "Parenting", [["a.webm", 3, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 1);
    const video = await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      const clip = t.sequence.tracks[0].clips[0].id;
      // A smaller clip, so its box and the null's handle are apart.
      t["options"].store.dispatch({
        type: "component.setMany",
        payload: { clips: [clip], component: "transform", field: "scale", value: [0.5, 0.5] },
      });
      t["options"].view.set({ playhead: S, selection: [] });
      return clip;
    }, SECOND);
    const undoLabels = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.slice());
    const undo = () => page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    const clipOf = (id) =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id),
        id,
      );
    const transformOf = async (id) =>
      (await clipOf(id))?.components.find((c) => c.type === "transform");
    const results = [];

    // 1. A null from the timeline's toolbar: one step, selected.
    let before = (await undoLabels()).length;
    await page.getByRole("button", { name: "Add a null: a handle other clips can follow" }).click();
    await until(
      page,
      (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
      before + 1,
    );
    check(
      (await undoLabels())[0] === "Add null",
      `add null: undo step "${(await undoLabels())[0]}"`,
    );
    const nul = await page.evaluate(
      () => window.renderlyTimeline["options"].view.get().selection[0],
    );
    await until(page, (id) => window.renderlyOverlay.nullHandlePoint(id) !== null, nul);
    results.push("null added from the toolbar, one step");

    // 2. The clip follows the null, chosen in the inspector: one step, the clip stays put.
    await page.evaluate(
      (clip) => window.renderlyTimeline["options"].view.set({ selection: [clip] }),
      video,
    );
    await inspectorTab(page, "Video");
    await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
    const placed = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
    before = (await undoLabels()).length;
    await page.getByRole("combobox", { name: "Parent" }).click();
    await page.getByRole("option", { name: /^Null at / }).click();
    await until(
      page,
      (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
      before + 1,
    );
    check(
      (await transformOf(video))?.parent === nul,
      `parent: ${JSON.stringify(await transformOf(video))}`,
    );
    const kept = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
    check(
      Math.hypot(kept.x - placed.x, kept.y - placed.y) < 0.5,
      `parenting moved the clip: ${JSON.stringify(placed)} to ${JSON.stringify(kept)}`,
    );
    results.push(`parent from the inspector ("${(await undoLabels())[0]}"), clip kept its place`);
    await shots(page, page.locator(".inspector"), "parenting-inspector");

    // 3. The null's handle drags the clip with it: one step; undo puts both back.
    const handle = await page.evaluate((id) => window.renderlyOverlay.nullHandlePoint(id), nul);
    const nullWas = (await transformOf(nul)).position;
    before = (await undoLabels()).length;
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(handle.x + i * 10, handle.y + i * 5);
    await page.mouse.up();
    await until(
      page,
      (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
      before + 1,
    );
    const nullNow = (await transformOf(nul)).position;
    check(
      nullNow[0] > nullWas[0] && nullNow[1] > nullWas[1],
      `null moved ${nullWas} to ${nullNow}`,
    );
    await page.evaluate(
      (clip) => window.renderlyTimeline["options"].view.set({ selection: [clip] }),
      video,
    );
    await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
    const followed = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
    check(
      Math.abs(followed.x - kept.x - 60) < 1.5 && Math.abs(followed.y - kept.y - 30) < 1.5,
      `the clip did not follow the null: ${JSON.stringify(kept)} to ${JSON.stringify(followed)}`,
    );
    results.push(`null dragged 60, 30 px ("${(await undoLabels())[0]}"), the clip followed`);
    await shots(page, page, "parenting-editor");
    await undo();
    await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
    const back = await page.evaluate(() => window.renderlyOverlay.handleAt("move"));
    check(
      Math.hypot(back.x - kept.x, back.y - kept.y) < 0.5,
      `undo left the clip at ${JSON.stringify(back)}`,
    );
    check((await transformOf(nul)).position.join() === nullWas.join(), "undo left the null moved");
    return results.join("; ");
  },
  async "camera: added from the toolbar, aimed by its handles, its moves on a camera and a clip; one step each; preview equals export"({
    context,
  }) {
    const folder = await projectWith(context, "Camera", [
      ["a.webm", 3, "a", false],
      ["b.webm", 3, "b", false],
    ]);
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 2);
    const T = Math.round(1.2 * SECOND);
    const b = await page.evaluate((T) => {
      const t = window.renderlyTimeline;
      const media = (n) => t["project"].media.find((m) => m.name.startsWith(n));
      t.addMedia(media("a"), 0, null);
      t.addMedia(media("b"), 0, null);
      const b = t.sequence.tracks[1].clips[0].id;
      t["options"].store.dispatch({
        type: "component.setMany",
        payload: { clips: [b], component: "transform", field: "scale", value: [0.3, 0.3] },
      });
      t["options"].view.set({ playhead: T, selection: [] });
      return b;
    }, T);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyTimeline["options"].store.undoLabels.length === n + 1, n);
    const clipOf = (id) =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id),
        id,
      );
    const component = async (id, type) =>
      (await clipOf(id)).components.find((c) => c.type === type);
    const select = (id) =>
      page.evaluate((id) => window.renderlyTimeline["options"].view.set({ selection: [id] }), id);
    const undo = () => page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    const frame = (name) =>
      page.evaluate(
        async ({ T, name }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(T);
            if (last && last.length === bytes.length && last.every((v, i) => v === bytes[i])) {
              window[name] = bytes;
              return;
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error("the preview never settled");
        },
        { T, name },
      );
    const differs = (x, y) =>
      page.evaluate(
        ({ x, y }) => window[x].reduce((max, v, i) => Math.max(max, Math.abs(v - window[y][i])), 0),
        { x, y },
      );
    // Where b's middle is on screen.
    const middle = async () => {
      await select(b);
      await until(page, () => window.renderlyOverlay.handleAt("move") !== null);
      return page.evaluate(() => window.renderlyOverlay.handleAt("move"));
    };
    const drag = async (from, dx, dy, finish = () => page.mouse.up()) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++)
        await page.mouse.move(from.x + (dx * i) / 6, from.y + (dy * i) / 6);
      await finish();
    };
    const near = (p, q, by = 1.5) => Math.hypot(p.x - q.x, p.y - q.y) < by;
    const results = [];
    await until(page, () => window.renderlyViewer.updates > 0);
    await frame("plain");
    const still = await middle();
    await page.evaluate(() => window.renderlyTimeline["options"].view.set({ selection: [] }));
    const baseline = await steps();

    // 1. From the toolbar: one step, over the whole sequence, above everything, and selected.
    await page.getByRole("button", { name: "Add a camera that films the tracks below it" }).click();
    await oneMore(baseline);
    const added = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const top = t.sequence.tracks.at(-1);
      return {
        id: t["options"].view.get().selection[0],
        kind: top.kind,
        clip: top.clips[0],
        end: Math.max(...t.sequence.tracks[0].clips.map((c) => c.start + c.duration)),
      };
    });
    const camera = added.id;
    check(
      added.kind === "effect" && added.clip.id === camera,
      `the camera is on the top track, a ${added.kind} one`,
    );
    check(
      added.clip.start === 0 && added.clip.duration === added.end,
      `camera from ${added.clip.start} for ${added.clip.duration}, the sequence ends at ${added.end}`,
    );
    const marks = await page.getByRole("img", { name: /^Seen through a camera/ }).count();
    check(marks === 2, `${marks} of 2 filmed tracks are marked`);
    await frame("rest");
    check((await differs("plain", "rest")) === 0, "a camera at rest changed the picture");
    results.push(
      "added from the toolbar over the sequence, the picture unchanged, 2 tracks marked",
    );

    // 2. Its handles: the picture follows the hand; Escape puts it back.
    const handle = (name) =>
      until(page, (n) => window.renderlyOverlay.cameraHandlePoint(n) !== null, name).then(() =>
        page.evaluate((n) => window.renderlyOverlay.cameraHandlePoint(n), name),
      );
    let before = await steps();
    await drag(await handle("pan"), 60, 30);
    await oneMore(before);
    const pulled = await middle();
    check(
      near(pulled, { x: still.x + 60, y: still.y + 30 }),
      `pulled 60, 30 px, the clip went from ${JSON.stringify(still)} to ${JSON.stringify(pulled)}`,
    );
    await select(camera);
    before = await steps();
    const turnAt = await handle("turn");
    await drag(turnAt, 40, 10);
    await oneMore(before);
    const turned = (await component(camera, "camera")).rotation;
    check(turned < 0, `the picture turned clockwise, the viewfinder to ${turned} degrees`);
    before = await steps();
    const kept = JSON.stringify(await component(camera, "camera"));
    await drag(await handle("zoom"), 50, 30, async () => {
      await page.keyboard.press("Escape");
      await page.mouse.up();
    });
    check(
      (await steps()) === before && JSON.stringify(await component(camera, "camera")) === kept,
      "Escape did not put the camera back",
    );
    await drag(await handle("zoom"), 60, 34);
    await oneMore(before);
    const zoomed = (await component(camera, "camera")).scale;
    check(
      zoomed[0] < 1 && zoomed[0] === zoomed[1],
      `a corner pulled out left the viewfinder at ${zoomed}`,
    );
    results.push(
      `pan 60, 30 px moved the picture as far, turn ${turned} degrees, zoom ${(100 / zoomed[0]).toFixed(0)}%, one step each, Escape cancels`,
    );

    // 3. The inspector: Zoom is the picture's, motion blur a switch.
    await inspectorTab(page, "Video");
    before = await steps();
    const zoom = page.getByRole("textbox", { name: "Zoom value" });
    await zoom.fill("200");
    await zoom.press("Enter");
    await oneMore(before);
    const half = (await component(camera, "camera")).scale;
    check(half.join() === "0.5,0.5", `Zoom 200% stored a viewfinder of ${half}`);
    before = await steps();
    await page
      .getByRole("region", { name: "Camera" })
      .or(page.locator('section[aria-label="Camera"]'))
      .first()
      .getByRole("group", { name: "Motion blur" })
      .getByRole("button", { name: "On" })
      .click();
    await oneMore(before);
    check((await component(camera, "camera")).motionBlur === true, "motion blur is not on");
    await shots(page, page, "camera-editor");
    await shots(page, page.locator(".inspector"), "camera-inspector");

    // 4. A clip under the zoomed, turned camera still follows the hand.
    const there = await middle();
    before = await steps();
    await drag(there, -40, 25);
    await oneMore(before);
    const moved = await middle();
    check(
      near(moved, { x: there.x - 40, y: there.y + 25 }),
      `dragged -40, 25 px under the camera, the clip went ${JSON.stringify(there)} to ${JSON.stringify(moved)}`,
    );
    results.push("Zoom 200% and motion blur from the inspector; a clip dragged under it follows");

    // 5. Every camera move, on the camera and on one clip: one step, its keys where it was put.
    const moves = ["Push in", "Pull out", "Pan left", "Pan right", "Whip", "Ken Burns"];
    for (const [id, type] of [
      [camera, "camera"],
      [b, "transform"],
    ]) {
      await select(id);
      await inspectorTab(page, "Animation");
      const group = page.getByRole("group", { name: "Camera moves" });
      await group.waitFor();
      for (const move of moves) {
        before = await steps();
        await group.getByRole("button", { name: move, exact: true }).click();
        await oneMore(before);
        const keys = (await component(id, type)).keys;
        check(keys?.scale?.length >= 2, `${move} on the ${type}: ${JSON.stringify(keys)}`);
        await undo();
        check((await component(id, type)).keys?.scale === undefined, `${move}: undo left keys`);
      }
      if (type === "camera") await shots(page, page.locator(".inspector"), "camera-moves");
    }
    results.push("six camera moves on the camera and on a clip, one step each");

    // 6. Stretched, a 2 s push in runs over the whole 3 s; what is shown is what is exported.
    await select(camera);
    await page
      .getByRole("group", { name: "Runs for" })
      .getByRole("button", { name: "The whole clip" })
      .click();
    before = await steps();
    await page
      .getByRole("group", { name: "Camera moves" })
      .getByRole("button", { name: "Push in", exact: true })
      .click();
    await oneMore(before);
    const push = (await component(camera, "camera")).keys.scale;
    check(
      push[0].t === 0 && push.at(-1).t === added.clip.duration && push.at(-1).v[0] < push[0].v[0],
      `stretched push in: ${JSON.stringify(push)}`,
    );
    await frame("filmed");
    check((await differs("plain", "filmed")) > 20, "the camera changed nothing");
    const versus = await page.evaluate(async (T) => {
      const exported = await window.renderlyExports.exportPixels(T);
      const shown = window.filmed;
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);

    // 7. Undo everything: the plain frame again, byte for byte.
    while ((await steps()) > baseline) await undo();
    await frame("undone");
    const back = await differs("plain", "undone");
    check(back === 0, `undo left the frame up to ${back} steps off`);
    results.push("a stretched push in with motion blur exports as previewed (max 0); undo all");
    return results.join("; ");
  },

  async "generators: added from the library, changed and keyed in the inspector, split; a pinned one reopens the same; preview equals export"({
    context,
  }) {
    const folder = await projectWith(context, "Generators", [["a.webm", 3, "a", false]]);
    let page = await openEditor(context, folder);
    const T = Math.round(1.2 * SECOND);
    await until(page, () => window.renderlyTimeline["project"].media.length === 1);
    await page.evaluate((T) => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ playhead: 0, selection: [] });
      return T;
    }, T);
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyTimeline["options"].store.undoLabels.length === n + 1, n);
    const undo = () => page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    const selected = () =>
      page.evaluate(() => {
        const t = window.renderlyTimeline;
        const id = t["options"].view.get().selection[0];
        for (const track of t.sequence.tracks)
          for (const clip of track.clips) if (clip.id === id) return { track: track.kind, clip };
        return null;
      });
    const generator = async () =>
      (await selected()).clip.components.find((c) => c.type === "generator");
    /** Reads the frame at T until it differs from `before` and two reads agree. */
    const frame = (name, before = null) =>
      page.evaluate(
        async ({ T, name, before }) => {
          const same = (a, b) => a?.length === b?.length && a.every((v, i) => v === b[i]);
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(T);
            if (last && same(last, bytes) && !(before && same(window[before], bytes))) {
              window[name] = bytes;
              return;
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 100));
          }
          throw new Error(`the preview never settled${before ? ` away from ${before}` : ""}`);
        },
        { T, name, before },
      );
    /** Golden frames' tolerance (decision 0028): a read may be one step off on 0.01% of bytes. */
    const same = async (x, y, what) => {
      const d = await page.evaluate(
        ({ x, y }) => {
          let max = 0;
          let off = 0;
          for (let i = 0; i < window[x].length; i++) {
            const d = Math.abs(window[x][i] - window[y][i]);
            max = Math.max(max, d);
            if (d > 0) off++;
          }
          return { max, off, length: window[x].length, sizes: window[y].length };
        },
        { x, y },
      );
      check(d.length === d.sizes, `${what}: another size`);
      check(
        d.max <= 1 && d.off <= d.length * 1e-4,
        `${what}: up to ${d.max} steps off on ${d.off} of ${d.length} bytes`,
      );
      return d.max;
    };
    const tile = (key) => page.locator(`[data-library="generator"] [data-key="${key}"]`);
    const results = [];
    await until(page, () => window.renderlyViewer.updates > 0);
    await frame("plain");
    const baseline = await steps();

    // 1. The library's tab, and a click: a clip of five seconds over the footage, one step.
    await chooseTab(page, "Library contents", "Generators");
    const RAYS = "builtin.generators/light-rays@1.0.0";
    await tile(RAYS).waitFor();
    const listed = await page.locator('[data-library="generator"] [data-key]').count();
    check(listed === 6, `${listed} of 6 generators are listed`);
    await until(page, () =>
      [...document.querySelectorAll('[data-library="generator"] img')].every(
        (i) => i.complete && i.naturalWidth > 0,
      ),
    );
    await tile(RAYS).locator(".r-library__apply").click();
    await oneMore(baseline);
    const added = await selected();
    check(
      added?.track === "video" && added.clip.start === 0 && added.clip.duration === 5 * SECOND,
      `added ${JSON.stringify(added)}`,
    );
    await frame("rays", "plain");
    results.push("six generators listed; Light rays added at the playhead in one step");

    // 2. Its Generator tab: a value, then a key; one step each.
    await inspectorTab(page, "Generator");
    const intensity = page.getByRole("textbox", { name: "Intensity value" });
    await intensity.waitFor();
    let before = await steps();
    await intensity.fill("1.0");
    await intensity.press("Enter");
    await oneMore(before);
    check((await generator()).params.intensity === 1, "Intensity is not 1");
    await frame("bright", "rays");
    before = await steps();
    await page.getByRole("button", { name: /^Add (an? )?Intensity keyframe/ }).click();
    await oneMore(before);
    await page.evaluate(
      (t) => window.renderlyTimeline["options"].view.set({ playhead: t }),
      2 * SECOND,
    );
    await intensity.fill("0.2");
    await intensity.press("Enter");
    await oneMore(before + 1);
    const keys = (await generator()).keys.intensity;
    check(keys.length === 2, `keys ${JSON.stringify(keys)}`);
    await frame("keyed", "bright");
    await shots(page, page, "generator-editor");
    await shots(page, page.locator(".inspector"), "generator-inspector");
    results.push("Intensity typed and keyed, one step each");

    // 3. Another variation changes the picture; undo brings the same one back. A split keeps it.
    before = await steps();
    await page.getByRole("button", { name: "Another variation" }).click();
    await oneMore(before);
    await frame("other", "keyed");
    await undo();
    await frame("again", "other");
    await same("keyed", "again", "after undo");
    const whole = await selected();
    await page.evaluate(
      ({ id, at }) =>
        window.renderlyTimeline["options"].store.dispatch({
          type: "clip.split",
          payload: { clips: [id], t: at },
        }),
      { id: whole.clip.id, at: 1 * SECOND },
    );
    check((await steps()) === before + 1, "the clip was not split");
    await frame("split");
    const cut = await same("keyed", "split", "after the split");
    results.push(
      "another variation and back; the picture goes on through a split" + ` (max ${cut})`,
    );

    // 4. What is shown is what is exported.
    await page.evaluate(async (T) => {
      window.exported = await window.renderlyExports.exportPixels(T);
    }, T);
    const versus = await same("split", "exported", "export against preview");
    while ((await steps()) > baseline) await undo();
    await frame("undone", "split");
    await same("plain", "undone", "after undoing everything");
    results.push(`export as previewed (max ${versus}); undo all gives the first frame back`);

    // 5. A pack from outside the app: pinned, copied into the project folder, and drawn the same
    //    when the project opens again.
    const sky = new URL("../docs/packs/tutorials/night-sky/", import.meta.url);
    const files = Object.fromEntries(
      readdirSync(sky, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => {
          const path = join(f.parentPath, f.name);
          const name = relative(fileURLToPath(sky), path).replaceAll("\\", "/");
          return [name, readFileSync(path, "utf8")];
        }),
    );
    const problems = await page.evaluate((f) => window.renderlyEffects.add(f), files);
    check(problems.length === 0, problems.join("; "));
    const own = page.locator('[data-library="generator"] [data-key]:not([data-key^="builtin."])');
    await own.waitFor();
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ playhead: 0, selection: [] }),
    );
    await own.locator(".r-library__apply").click();
    await until(page, () => window.renderlyTimeline["project"].packs.length === 1);
    await frame("sky", "plain");
    const id = (await selected()).clip.id;
    await page.evaluate(() => window.renderlyProjectPacks.settled());
    let disk;
    const end = Date.now() + 15_000;
    do {
      check(Date.now() < end, "the generator clip was not saved");
      disk = JSON.stringify((await projectOnDisk(page, folder)).project);
    } while (!disk.includes(id));
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const out = await (await root.getFileHandle("sky", { create: true })).createWritable();
      await out.write(window.sky);
      await out.close();
    });
    await page.close();
    page = await openEditor(context, folder);
    await until(
      page,
      (id) => window.renderlyTimeline.sequence.tracks.some((t) => t.clips.some((c) => c.id === id)),
      id,
    );
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await (await root.getFileHandle("sky")).getFile();
      window.sky = new Uint8Array(await file.arrayBuffer());
    });
    await until(page, () => window.renderlyViewer.updates > 0);
    await page.evaluate(() => window.renderlyProjectPacks.settled());
    await frame("reopened");
    await same("sky", "reopened", "reopened");
    results.push("a pack from outside is pinned and draws the same frame when reopened");
    return results.join("; ");
  },

  async "mattes and masks: a track matte, a second mask and its mode from the inspector; one step each; preview equals export"({
    context,
  }) {
    const folder = await projectWith(context, "Mattes", [
      ["a.webm", 3, "a", false],
      ["b.webm", 3, "b", false],
    ]);
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 2);
    const T = Math.round(1.2 * SECOND);
    // Two clips on two tracks: "a" below, full size; "b" above it, smaller and turned, which
    // becomes the source of a's matte.
    const { a, b } = await page.evaluate(
      ({ T }) => {
        const t = window.renderlyTimeline;
        const media = t["project"].media;
        t.addMedia(
          media.find((m) => m.name.startsWith("a")),
          0,
          null,
        );
        t.addMedia(
          media.find((m) => m.name.startsWith("b")),
          0,
          null,
        );
        const clips = t.sequence.tracks.flatMap((x) => x.clips);
        const a = clips[0].id;
        const b = clips[1].id;
        t["options"].store.dispatch({
          type: "component.setMany",
          payload: { clips: [b], component: "transform", field: "scale", value: [0.6, 0.6] },
        });
        t["options"].store.dispatch({
          type: "component.setMany",
          payload: { clips: [b], component: "transform", field: "rotation", value: 15 },
        });
        t["options"].view.set({ playhead: T, selection: [a] });
        return { a, b };
      },
      { T },
    );
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const label = () => page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels[0]);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyTimeline["options"].store.undoLabels.length === n + 1, n);
    const clipOf = (id) =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id),
        id,
      );
    // The preview's frame at T once two reads in a row agree, kept under `name`.
    const frame = (name) =>
      page.evaluate(
        async ({ T, name }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(T);
            if (last && last.length === bytes.length && last.every((v, i) => v === bytes[i])) {
              window[name] = bytes;
              return bytes.length;
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error("the preview never settled");
        },
        { T, name },
      );
    const differs = (x, y) =>
      page.evaluate(
        ({ x, y }) => {
          let max = 0;
          for (let i = 0; i < window[x].length; i++)
            max = Math.max(max, Math.abs(window[x][i] - window[y][i]));
          return max;
        },
        { x, y },
      );
    const results = [];
    await until(page, () => window.renderlyViewer.updates > 0);
    await frame("plain");

    // 1. a's matte is b's alpha, chosen in the inspector: one step; b is no longer drawn.
    await inspectorTab(page, "Video");
    let before = await steps();
    await page.getByRole("combobox", { name: "Source" }).click();
    await page.getByRole("option", { name: /^b/ }).click();
    await oneMore(before);
    const matte = (await clipOf(a)).components.find((c) => c.type === "matte");
    check(matte?.source === b && matte.channel === "alpha", `matte ${JSON.stringify(matte)}`);
    await frame("matted");
    const matteDiff = await differs("plain", "matted");
    check(matteDiff > 20, `the matte changed the frame by only ${matteDiff} steps`);
    results.push(`matte from the inspector ("${await label()}") changed the frame by ${matteDiff}`);

    // 2. A second mask from the mask list: one step; then it subtracts: one step.
    before = await steps();
    await page.getByRole("button", { name: /^Add mask/ }).click();
    await oneMore(before);
    before = await steps();
    await page.getByRole("button", { name: /^Add mask/ }).click();
    await oneMore(before);
    const masks = (await clipOf(a)).components.filter((c) => c.type === "mask");
    check(masks.length === 2 && masks.every((m) => m.id), `masks ${JSON.stringify(masks)}`);
    before = await steps();
    await page.getByRole("combobox", { name: "Combine" }).click();
    await page.getByRole("option", { name: "Subtract" }).click();
    await oneMore(before);
    const second = (await clipOf(a)).components.filter((c) => c.type === "mask")[1];
    check(second?.mode === "subtract", `second mask ${JSON.stringify(second)}`);
    // A smaller second mask, so it cuts a hole in the first (set through the command; its size
    // row is the existing mask row, checked elsewhere).
    await page.evaluate(
      ({ a, mask }) =>
        window.renderlyTimeline["options"].store.dispatch({
          type: "component.setMany",
          payload: { clips: [a], component: "mask", mask, field: "size", value: [0.25, 0.3] },
        }),
      { a, mask: second.id },
    );
    await frame("masked");
    const maskDiff = await differs("matted", "masked");
    check(maskDiff > 20, `the masks changed the frame by only ${maskDiff} steps`);
    results.push(`two masks, the second subtracting, one step each (${maskDiff})`);
    await page.getByRole("combobox", { name: "Source" }).scrollIntoViewIfNeeded();
    await shots(page, page, "mattes-editor");
    await page.getByRole("group", { name: "Masks" }).scrollIntoViewIfNeeded();
    await shots(page, page, "mattes-mask-list");
    // At the inspector's narrowest width the mask list keeps every label whole.
    await page.getByRole("separator", { name: "Resize the inspector" }).focus();
    await page.keyboard.press("Home");
    await page.waitForFunction(
      () => document.querySelector('section[aria-label="Inspector"]')?.offsetWidth === 200,
      null,
      { polling: 100, timeout: 5000 },
    );
    await page.getByRole("group", { name: "Masks" }).scrollIntoViewIfNeeded();
    await shots(page, page.locator('section[aria-label="Inspector"]'), "mattes-mask-list-narrow");
    // Every mask row fits its section (a mask's own name may be cut short, its title in full).
    // At 200 px the inspector's property rows are already wider than the panel, which scrolls.
    const fit = await page.evaluate(() => {
      const list = document.querySelector(".inspector__masks");
      const box = list.getBoundingClientRect();
      const out = [...list.querySelectorAll("button, [role=combobox]")]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        })
        .map((b) => b.getAttribute("aria-label") ?? b.textContent.trim());
      const add = [...list.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Add mask"),
      );
      return { out, addCut: add.scrollWidth > add.clientWidth + 1 };
    });
    check(fit.out.length === 0, `mask rows wider than their section: ${fit.out.join(", ")}`);
    check(!fit.addCut, "the Add mask label is cut at 200 px");
    const addLabel = await page.getByRole("button", { name: /^Add mask/ }).textContent();
    check(addLabel.includes("Add mask"), `the add button reads "${addLabel}"`);

    // 3. Preview equals export.
    const versus = await page.evaluate(async (T) => {
      const exported = await window.renderlyExports.exportPixels(T);
      const shown = window.masked;
      let max = 0;
      for (let i = 0; i < shown.length; i++) max = Math.max(max, Math.abs(shown[i] - exported[i]));
      return { max, sizes: [shown.length, exported.length] };
    }, T);
    check(versus.sizes[0] === versus.sizes[1], `sizes ${versus.sizes}`);
    check(versus.max === 0, `export differs from the preview by up to ${versus.max} steps`);

    // 4. Undo every step: the plain frame again, byte for byte.
    await page.evaluate(() => {
      const store = window.renderlyTimeline["options"].store;
      for (let i = 0; i < 5; i++) store.undo();
    });
    await frame("undone");
    const back = await differs("plain", "undone");
    check(back === 0, `undo left the frame up to ${back} steps off`);
    results.push("preview equals export (max 0); undo restores the frame byte for byte");
    return results.join("; ");
  },
  async "keyframes from a sound: the level onto scale and the beats onto opacity, from the dialog; each equals the sound at every frame, one step each; preview equals export; undo"({
    context,
  }) {
    const { BEAT_SIGNALS } = await import("../packages/audio/src/beat-signals.ts");
    const signal = BEAT_SIGNALS["drums 128"]({ seconds: 20, rate: 44_100 });
    const wav = writeWav(signal.samples, signal.rate).toString("base64");
    const lab = await openLab(context);
    const folder = await lab.evaluate(async (wav) => {
      await mediaLab.makeClip("a.webm", 6, "a", false);
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("outside", { create: true });
      const file = await (await dir.getFileHandle("song.wav", { create: true })).createWritable();
      await file.write(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)));
      await file.close();
      const folder = await mediaLab.createProject("Sound keys");
      await mediaLab.open(folder);
      await mediaLab.importOutside(["a.webm", "song.wav"]);
      await mediaLab.close();
      return folder;
    }, wav);
    await lab.close();
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 2);
    await until(page, () => window.renderlyViewer.updates > 0);
    // The song from its third second, at one and a half times its speed, from 1 s on the timeline.
    const [IN, SPEED, START] = [2, 1.5, 1];
    const { a, fps } = await page.evaluate(
      ({ SECOND, IN, SPEED, START }) => {
        const t = window.renderlyTimeline;
        const { store, view } = t["options"];
        const run = (type, payload) => {
          const result = store.dispatch({ type, payload });
          if (!result.ok) throw new Error(`${type}: ${result.error.message}`);
        };
        const media = (name) => t["project"].media.find((m) => m.name === name);
        t.addMedia(media("a.webm"), 0, null);
        const a = t.sequence.tracks.flatMap((x) => x.clips)[0].id;
        const [track, song] = ["a".repeat(16), "b".repeat(16)];
        run("track.add", { sequence: t.sequence.id, id: track, kind: "audio" });
        const clip = {
          id: song,
          media: media("song.wav").id,
          start: START * SECOND,
          in: IN * SECOND,
        };
        run("clip.add", { track, clips: [{ ...clip, duration: 6 * SECOND }] });
        run("clip.speed", { clips: [song], speed: SPEED });
        view.set({ selection: [a], playhead: 2 * SECOND });
        return { a, fps: t.sequence.fps[0] / t.sequence.fps[1] };
      },
      { SECOND, IN, SPEED, START },
    );
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const content = () =>
      page.evaluate(() =>
        JSON.stringify({ ...window.renderlyTimeline["options"].store.committed, revision: 0 }),
      );
    const keysOf = (name) =>
      page.evaluate(
        ({ a, name }) =>
          window.renderlyTimeline.sequence.tracks
            .flatMap((x) => x.clips)
            .find((c) => c.id === a)
            .components.find((c) => c.type === "transform")?.keys?.[name] ?? [],
        { a, name },
      );
    /** The value of plain linear keys at every frame of the 6 s clip. */
    const onFrames = (keys) =>
      Array.from({ length: Math.round(6 * fps) }, (_, n) => {
        const time = (n * SECOND) / fps;
        const i = keys.findIndex((k) => k.t >= time);
        if (i === 0) return keys[0].v;
        if (i < 0) return keys[keys.length - 1].v;
        const [p, q] = [keys[i - 1], keys[i]];
        const u = (time - p.t) / (q.t - p.t);
        const at = (x, y) => x + (y - x) * u;
        return Array.isArray(p.v) ? p.v.map((x, axis) => at(x, q.v[axis])) : at(p.v, q.v);
      });
    const frame = (name, time) =>
      page.evaluate(
        async ({ name, time }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(time);
            if (last && last.length === bytes.length && last.every((v, i) => v === bytes[i])) {
              window[name] = bytes;
              return;
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error("the preview never settled");
        },
        { name, time },
      );
    const differs = (a, b) =>
      page.evaluate(
        ({ a, b }) => {
          const [x, y] = [window[a], window[b]];
          if (x.length !== y.length) return 255;
          let max = 0;
          for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - y[i]));
          return max;
        },
        { a, b },
      );

    const original = await content();
    const before = await steps();
    const T = Math.round(2.5 * fps) * (SECOND / fps);
    await frame("plain", T);
    await inspectorTab(page, "Video");
    const dialog = page.locator("dialog[open]");
    const field = async (name, value) => {
      const box = dialog.getByRole("textbox", { name, exact: true });
      await box.fill(String(value));
      await box.press("Tab");
    };
    /** The dialog has faded in. */
    const shownWhole = async () => {
      await dialog.waitFor();
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    };
    const open = async (label) => {
      await page
        .getByRole("button", { name: new RegExp(`^(Add a|Remove the) ${label} keyframe`) })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Keyframes from a sound…" }).click();
      await shownWhole();
    };
    const make = async () => {
      await dialog.getByRole("button", { name: "Make keyframes" }).click();
      await dialog.waitFor({ state: "detached", timeout: 60_000 });
    };

    // The level onto the linked scale, 100% to 150%, unsmoothed.
    await open("Scale");
    check(
      (await dialog.getByRole("combobox", { name: "Sound" }).textContent()).includes("song.wav"),
      "the song is not the sound offered first",
    );
    await field("At its loudest", 150);
    await field("Smoothing", 0);
    await shots(page, page, "sound-keys-level");
    await make();
    check((await steps()) === before + 1, "the level is not one undo step");
    const scaleKeys = await keysOf("scale");
    const scale = onFrames(scaleKeys);
    // Against the samples themselves: peaks are 5 ms long, so a frame's loudest sample lies
    // between those of its stretch less and plus a peak at either end (and a peak is 1/255 fine).
    const loudest = (from, to) => {
      let max = 0;
      const last = Math.min(signal.samples.length, Math.ceil(to * signal.rate));
      for (let i = Math.max(0, Math.floor(from * signal.rate)); i < last; i++)
        max = Math.max(max, Math.abs(signal.samples[i]));
      return max;
    };
    const sourceAt = (n) => IN + (n / fps - START) * SPEED;
    const frames = Array.from({ length: Math.round(4 * fps) }, (_, i) => i); // of the song
    const whole = frames.map((i) => [
      loudest(IN + (i * SPEED) / fps + 0.006, IN + ((i + 1) * SPEED) / fps - 0.006),
      loudest(IN + (i * SPEED) / fps - 0.006, IN + ((i + 1) * SPEED) / fps + 0.006),
    ]);
    const [quietLow, quietHigh] = [0, 1].map((k) => Math.min(...whole.map((w) => w[k])));
    const [loudLow, loudHigh] = [0, 1].map((k) => Math.max(...whole.map((w) => w[k])));
    let spread = [Infinity, -Infinity];
    for (const [n, value] of scale.entries()) {
      check(value[0] === value[1], "the two axes of the scale differ");
      spread = [Math.min(spread[0], value[0]), Math.max(spread[1], value[0])];
      const at = sourceAt(n);
      if (at < IN || n >= (START + 4) * fps) continue;
      const least = loudest(at + 0.006, at + SPEED / fps - 0.006) - 1 / 128;
      const most = loudest(at - 0.006, at + SPEED / fps + 0.006) + 1 / 128;
      const share = (value[0] - 1) / 0.5;
      check(
        share >= (least - quietHigh) / (loudHigh - quietHigh) - 0.01 &&
          share <= (most - quietLow) / (loudLow - quietLow) + 0.01,
        `frame ${n}: ${share.toFixed(3)} for a level of ${least.toFixed(3)} to ${most.toFixed(3)}`,
      );
    }
    for (let n = 0; n < START * fps; n++)
      check(scale[n][0] === 1, `frame ${n}, before the song, is scaled ${scale[n][0]}`);
    check(spread[0] >= 1 && spread[1] <= 1.5 && spread[1] > 1.3, `the scale goes ${spread}`);

    // The beats onto the opacity, from the palette's window this time.
    await page.evaluate(() => window.renderlyActions.run("keyframes.fromSound"));
    await shownWhole();
    await dialog.getByRole("combobox", { name: "Property" }).click();
    await page.getByRole("option", { name: "Transform: opacity", exact: true }).click();
    await dialog.getByRole("combobox", { name: "Follow" }).click();
    await page.getByRole("option", { name: "Its beats" }).click();
    await field("Between beats", 30);
    await field("On a beat", 100);
    await shots(page, page, "sound-keys-beats");
    await make();
    check((await steps()) === before + 2, "the beats are not one undo step");
    const opacityKeys = await keysOf("opacity");
    const opacity = onFrames(opacityKeys);
    const beats = signal.beats
      .map((b) => ({ b, n: ((b - IN) / SPEED + START) * fps }))
      .filter(({ b, n }) => b >= IN + 0.01 && n < (START + 4) * fps - 1);
    check(beats.length >= 10, `only ${beats.length} beats to follow`);
    for (const { b, n } of beats) {
      const near = [Math.floor(n) - 1, Math.floor(n), Math.ceil(n), Math.ceil(n) + 1];
      check(
        near.some((i) => Math.abs(opacity[i] - 1) < 1e-9),
        `no pulse at the beat at ${b.toFixed(3)} s (frame ${n.toFixed(1)}): ${near.map((i) => opacity[i])}`,
      );
    }
    // Nothing else pulses while the song plays (outside it, the opacity stays at its own 100%).
    const peaks = opacity.slice(START * fps, (START + 4) * fps).filter((v) => v > 1 - 1e-9).length;
    check(peaks === beats.length, `${peaks} pulses for ${beats.length} beats`);
    check(Math.min(...opacity) >= 0.3 - 1e-9, `the opacity falls to ${Math.min(...opacity)}`);
    await shots(page, page, "sound-keys-timeline");

    // The film exports with a file that has sound and no picture on its timeline.
    const film = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("outside", { create: true });
      const { done } = window.renderlyExports.start(
        {
          kind: "video",
          preset: "hd",
          container: "mp4",
          videoCodec: "avc",
          size: 360,
          rate: "sequence",
          quality: "high",
          videoMbps: 4,
          audioCodec: "aac",
          audioKbps: 192,
          audioFormat: "wav",
          gifWidth: 480,
          gifFps: 15,
          captions: "burn",
          sidecar: "none",
        },
        null,
        await dir.getFileHandle("sound-keys.mp4", { create: true }),
      );
      return done;
    });
    check(film.ok, `the film does not export: ${JSON.stringify(film)}`);
    check(film.value.frames === 6 * fps, `the film has ${film.value.frames} frames`);

    // What is seen is what is exported, on a pulse and between two.
    const pulse = Math.round(beats[3].n);
    for (const n of [pulse, pulse + Math.round(fps / 10)]) {
      const time = n * (SECOND / fps);
      await frame("baked", time);
      await page.evaluate(async (time) => {
        window.exported = await window.renderlyExports.exportPixels(time);
      }, time);
      const off = await differs("baked", "exported");
      check(off === 0, `frame ${n}: the export is up to ${off} steps off the preview`);
    }
    await frame("baked", T);
    check((await differs("plain", "baked")) > 20, "the keyframes change nothing in the picture");

    await page.evaluate(() => {
      const { store } = window.renderlyTimeline["options"];
      store.undo();
      store.undo();
    });
    check((await content()) === original, "undo did not restore the project");
    await frame("undone", T);
    check((await differs("plain", "undone")) === 0, "undo did not restore the picture");
    return `${scaleKeys.length} scale and ${opacityKeys.length} opacity keys over ${4 * fps} frames of sound; ${beats.length} beats, each with its pulse; scale ${spread.map((v) => v.toFixed(3)).join(" to ")}; preview equals export (max 0)`;
  },

  async "images: every format imports, shows and exports as previewed; transparency, animation, orientation, SVG, paste; reopened and relinked"({
    context,
  }) {
    // Files made outside: canvas pictures here, the rest from scripts/fixtures (made by us).
    const lab = await openLab(context);
    for (const file of ["frames.gif", "frames.webp", "still.avif"])
      await lab.evaluate(
        ([name, data]) => mediaLab.writeBase64(name, data),
        [file, readFileSync(new URL(`fixtures/${file}`, import.meta.url)).toString("base64")],
      );
    const folder = await lab.evaluate(async () => {
      const write = async (name, blob) => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = "";
        for (const b of bytes) text += String.fromCharCode(b);
        await mediaLab.writeBase64(name, btoa(text));
      };
      const draw = (width, height, rects, type) => {
        const canvas = new OffscreenCanvas(width, height);
        const g = canvas.getContext("2d");
        for (const [colour, ...rect] of rects) {
          g.fillStyle = colour;
          g.fillRect(...rect);
        }
        return canvas.convertToBlob({ type, quality: 0.95 });
      };
      // Left half red, the rest clear.
      await write("clear.png", await draw(640, 360, [["#ff0000", 0, 0, 320, 360]], "image/png"));
      const still = [
        ["#20c060", 0, 0, 320, 180],
        ["#e0e0e0", 0, 0, 80, 180],
      ];
      await write("still.webp", await draw(320, 180, still, "image/webp"));
      // A phone photo: stored on its side, blue along the stored left edge, which the EXIF
      // orientation (6: turn it clockwise to show it) makes the top.
      const photo = [
        ["#d0a020", 0, 0, 320, 180],
        ["#2040e0", 0, 0, 80, 180],
      ];
      const jpeg = new Uint8Array(await (await draw(320, 180, photo, "image/jpeg")).arrayBuffer());
      const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0];
      const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0, 0, 0, 0];
      const app1 = [0xff, 0xe1, 0, exif.length + 2, ...exif];
      await write("photo.jpg", new Blob([jpeg.slice(0, 2), new Uint8Array(app1), jpeg.slice(2)]));
      const folder = await mediaLab.createProject("Pictures");
      await mediaLab.open(folder);
      const result = await mediaLab.importOutside([
        "clear.png",
        "photo.jpg",
        "still.webp",
        "still.avif",
        "frames.gif",
        "frames.webp",
      ]);
      await mediaLab.close();
      if (result.failed.length > 0) throw new Error(JSON.stringify(result.failed));
      return folder;
    });
    await lab.close();

    const fetched = [];
    let page = watch(await context.newPage());
    page.on("request", (request) => fetched.push(request.url()));
    page = await openEditor(context, folder, page);
    const items = () =>
      page.evaluate(() =>
        window.renderlyTimeline["project"].media.map((m) => ({
          name: m.name,
          link: m.link,
          duration: m.duration / 705_600_000,
          ...m.image,
        })),
      );
    const named = async (name) => (await items()).find((m) => m.name === name);
    const results = [];
    // 1. What the import says of each.
    const imported = await items();
    check(
      imported.every((m) => m.link === "handle" && m.format && m.duration === 5),
      `imported ${JSON.stringify(imported)}`,
    );
    const photo = await named("photo.jpg");
    check(photo.width === 180 && photo.height === 320, `the photo is ${JSON.stringify(photo)}`);
    for (const name of ["frames.gif", "frames.webp"]) {
      const { animation } = await named(name);
      check(
        animation?.frames === 4 && animation.loop === SECOND,
        `${name}: ${JSON.stringify(animation)}`,
      );
    }
    results.push(
      "PNG, JPEG, WebP, AVIF and GIF linked; a 320 × 180 JPEG turned by EXIF is 180 × 320",
    );

    // 2. An SVG through the file field: drawn, never run or followed; a HEIC is refused.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">
      <script>window.top.svgRan = true; fetch("${BASE}/svg-script")</script>
      <image href="${BASE}/svg-image.png" width="10" height="10"/>
      <style>@import url("${BASE}/svg-style.css");</style>
      <rect x="50" width="50" height="50" fill="#00ff00"/></svg>`;
    await page.locator('.r-bin input[type="file"]').setInputFiles([
      { name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) },
      {
        name: "phone.heic",
        mimeType: "image/heic",
        buffer: Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1"),
      },
    ]);
    await page.getByText(/cannot read HEIC photos/).waitFor({ timeout: 10_000 });
    const logo = await named("logo.svg");
    check(
      logo?.link === "copy" && logo.format === "png" && logo.width === 4096 && logo.height === 2048,
      `the SVG became ${JSON.stringify(logo)}`,
    );
    check(
      !fetched.some((url) => url.includes("/svg-")) && !(await page.evaluate(() => window.svgRan)),
      "the SVG ran a script or fetched a file",
    );
    results.push("SVG kept as the picture it draws, nothing run or fetched; HEIC refused in words");

    // 3. A pasted picture: the paste key reaches the browser when no clips are copied.
    const pass = await page.evaluate(() => {
      const event = new KeyboardEvent("keydown", {
        key: "v",
        code: "KeyV",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      return document.body.dispatchEvent(event);
    });
    check(pass, "Ctrl+V with no clips copied never reaches the browser");
    await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(64, 64);
      canvas.getContext("2d").fillRect(0, 0, 64, 64);
      const data = new DataTransfer();
      data.items.add(new File([await canvas.convertToBlob()], "pasted.png", { type: "image/png" }));
      document.body.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await until(page, () =>
      window.renderlyTimeline["project"].media.some((m) => m.name === "pasted.png"),
    );
    const thumbs = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll(".r-bin__thumb img")].filter((i) => i.naturalWidth > 0)
            .length,
      );
    await until(page, () => document.querySelectorAll(".r-bin__thumb img").length === 8);
    await until(page, () =>
      [...document.querySelectorAll(".r-bin__thumb img")].every((i) => i.naturalWidth > 0),
    );
    check((await thumbs()) === 8, `${await thumbs()} of 8 thumbnails`);

    // 4. One after the other on V1, 5 s each, the transparent PNG over all of them on V2.
    const below = [
      "still.avif",
      "photo.jpg",
      "still.webp",
      "logo.svg",
      "frames.gif",
      "frames.webp",
    ];
    const clips = await page.evaluate((below) => {
      const t = window.renderlyTimeline;
      const media = t["project"].media;
      below.forEach((name, i) =>
        t.addMedia(
          media.find((m) => m.name === name),
          i * 5 * 705_600_000,
          t.sequence.tracks[0]?.id ?? null,
        ),
      );
      const clear = media.find((m) => m.name === "clear.png");
      t.addMedia(clear, 0, null);
      return t.sequence.tracks.map((track) =>
        track.clips.map((c) => ({ id: c.id, duration: c.duration / 705_600_000 })),
      );
    }, below);
    check(
      clips[0].length === 6 && clips.flat().every((c) => c.duration === 5),
      `clips ${JSON.stringify(clips)}`,
    );
    // The PNG's end dragged to 30 s: a still has no end of its own.
    const over = clips[1][0].id;
    await page.evaluate(
      (id) =>
        window.renderlyTimeline["options"].store.dispatch({
          type: "clip.trim",
          payload: { clips: [id], edge: "end", delta: 25 * 705_600_000 },
        }),
      over,
    );
    const long = await page.evaluate(
      () => window.renderlyTimeline.sequence.tracks[1].clips[0].duration / 705_600_000,
    );
    check(long === 30, `the still's clip is ${long} s after a 25 s trim`);

    // The preview's frame at `time` as bytes (bottom row first), and colours at points of it.
    const shown = (time, points) =>
      page.evaluate(
        async ({ time, points }) => {
          await window.renderlyViewer.settled();
          const bytes = await window.renderlyViewer.preview.readFrame(time);
          const exported = await window.renderlyExports.exportPixels(time);
          let max = 0;
          for (let i = 0; i < bytes.length; i++)
            max = Math.max(max, Math.abs(bytes[i] - exported[i]));
          const { width, height } = window.renderlyTimeline.sequence;
          return {
            max: bytes.length === exported.length ? max : -1,
            colours: points.map(([x, y]) => {
              const at =
                ((height - 1 - Math.floor(y * height)) * width + Math.floor(x * width)) * 4;
              return [...bytes.slice(at, at + 3)];
            }),
          };
        },
        { time: Math.round(time * SECOND), points },
      );
    const near = (a, b, by = 12) => a.every((v, i) => Math.abs(v - b[i]) <= by);
    const red = [255, 0, 0];
    // At each format's time: the left of the frame is the PNG's red, the right shows what is below.
    const expected = [
      ["AVIF", 1, [[0.75, 0.5, [32, 96, 192]]]],
      // Upright, 180 × 320 fitted into the middle: blue at the top, ochre below, black beside it.
      [
        "JPEG",
        6,
        [
          [0.55, 0.1, [32, 64, 224]],
          [0.55, 0.7, [208, 160, 32]],
          [0.8, 0.5, [0, 0, 0]],
        ],
      ],
      ["WebP", 11, [[0.75, 0.5, [32, 192, 96]]]],
      ["SVG", 16, [[0.75, 0.5, [0, 255, 0]]]],
    ];
    for (const [name, time, want] of expected) {
      const r = await shown(time, [[0.25, 0.5], ...want.map(([x, y]) => [x, y])]);
      check(r.max === 0, `${name}: export differs from the preview by ${r.max}`);
      check(near(r.colours[0], red, 2), `${name}: the PNG over it is ${r.colours[0]}`);
      want.forEach(([x, y, colour], i) =>
        check(
          near(r.colours[i + 1], colour),
          `${name} at ${x}, ${y} shows ${r.colours[i + 1]}, want ${colour}`,
        ),
      );
    }
    // The SVG alone: where its outside picture would be there is nothing, not a broken-picture icon.
    const bin = await page
      .locator(".r-bin__item", { hasText: "logo.svg" })
      .locator(".r-bin__thumb img")
      .evaluate((img) => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const g = canvas.getContext("2d");
        g.drawImage(img, 0, 0);
        const { data } = g.getImageData(0, 0, canvas.width >> 2, canvas.height);
        const first = [...data.slice(0, 4)];
        return data.every((v, i) => Math.abs(v - first[i % 4]) <= 2);
      });
    check(bin, "the SVG's missing outside picture left a mark");
    results.push("the transparent PNG shows each clip below it; preview equals export (max 0)");

    // 5. The animations, on every frame of one loop and into the next: 0.1, 0.2, 0.3 and 0.4 s.
    const at = (t) => (t % 1 < 0.1 ? 0 : t % 1 < 0.3 ? 1 : t % 1 < 0.6 ? 2 : 3);
    const frames = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [255, 255, 0],
    ];
    for (const [name, start] of [
      ["GIF", 20],
      ["WebP", 25],
    ])
      for (let n = 0; n <= 33; n++) {
        const r = await page.evaluate(
          async (time) => {
            const bytes = await window.renderlyViewer.preview.readFrame(time);
            const { width, height } = window.renderlyTimeline.sequence;
            const i = ((height >> 1) * width + Math.floor(width * 0.6)) * 4;
            return [...bytes.slice(i, i + 3)];
          },
          start * SECOND + (n * SECOND) / 30,
        );
        check(
          near(r, frames[at((n + 0.001) / 30)], 3),
          `${name} at frame ${n} shows ${r}, want ${frames[at((n + 0.001) / 30)]}`,
        );
      }
    for (const time of [20.15, 21.7, 25.45]) {
      const r = await shown(time, []);
      check(r.max === 0, `animation at ${time}: export differs by ${r.max}`);
    }
    results.push("GIF and animated WebP show the right frame on all 34 frames of a loop and after");

    // 6. The inspector: no Speed tab for a still, no Direction for an animation.
    const select = (id) =>
      page.evaluate((id) => window.renderlyTimeline["options"].view.set({ selection: [id] }), id);
    await select(clips[0][0].id);
    await inspectorTab(page, "Video");
    check(!(await inspectorTabs(page)).includes("Speed"), "a still has a Speed tab");
    await select(clips[0][4].id);
    await inspectorTab(page, "Speed");
    check(
      (await page.getByRole("group", { name: "Direction" }).count()) === 0,
      "an animated image offers to play backwards",
    );
    check(
      (await page.getByRole("group", { name: "Pitch" }).count()) === 0,
      "an animated image, which has no sound, offers a pitch",
    );
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ playhead: 6 * 705_600_000 }),
    );
    await inspectorTab(page, "Speed");
    // The filmstrips' pictures are all here.
    await until(page, () => window.renderlyTimeline.thumbnailStats.pending === 0);
    await page
      .getByRole("button", { name: "Zoom to fit" })
      .click({ timeout: 2000 })
      .catch(() => {});
    await page.waitForTimeout(300);
    await shots(page, page, "images-editor");

    // 7. A video file of it, played and decoded.
    await page.evaluate(async () => {
      await window.renderlyViewer.settled();
      window.renderlyTimeline["options"].view.set({ playhead: 0 });
    });
    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    await page.evaluate(() => (window.saveAs = "pictures.mp4"));
    await choose(page, dialog.getByLabel("Preset", { exact: true }), "Full HD 1080p (H.264)");
    await choose(page, dialog.getByLabel("Resolution", { exact: true }), "640 × 360");
    await until(page, () => {
      const b = [...document.querySelectorAll("dialog[open] button")].find((x) =>
        x.textContent?.includes("Export…"),
      );
      return b && !b.disabled;
    });
    await dialog.getByRole("button", { name: "Export…" }).click();
    await until(
      page,
      () => ["done", "failed", "cancelled"].includes(window.renderlyExports.jobs.list()[0]?.state),
      null,
      { timeout: 90_000 },
    );
    const job = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.renderlyExports.jobs.list()[0])),
    );
    check(job.state === "done", `export ended ${job.state}: ${JSON.stringify(job.result)}`);
    const file = await inspect(context, "pictures.mp4");
    check(file.video.frames === 900, `${file.video.frames} frames, want 900`);
    const pixel = (time, x, y) =>
      file.video.thumbs[Math.round(time * 30)].slice((y * 16 + x) * 3, (y * 16 + x) * 3 + 3);
    for (const [time, colour] of [
      [1, [32, 96, 192]],
      [16, [0, 255, 0]],
    ])
      check(
        near(pixel(time, 12, 4), colour, 30) && near(pixel(time, 3, 4), red, 30),
        `the file at ${time} s: ${pixel(time, 3, 4)} and ${pixel(time, 12, 4)}`,
      );
    for (let n = 0; n < 30; n += 2)
      check(
        near(pixel(20 + n / 30, 9, 4), frames[at((n + 0.001) / 30)], 60),
        `the file's GIF at frame ${n}: ${pixel(20 + n / 30, 9, 4)}`,
      );
    results.push("a 30 s MP4 has 900 frames with the same pictures");

    // 8. Playback shows them too (images are decoded before their clips start).
    await page.evaluate(() =>
      window.renderlyTimeline["options"].view.set({ playhead: 4.5 * 705_600_000 }),
    );
    await page.evaluate(() => window.renderlyViewer.play());
    await until(
      page,
      () => window.renderlyTimeline["options"].view.get().playhead > 5.5 * 705_600_000,
      null,
      { timeout: 10_000 },
    );
    await page.evaluate(() => window.renderlyViewer.pause());
    const errors = await page.evaluate(() => window.renderlyViewer.errors);
    check(errors.length === 0, `engine errors: ${errors.join("; ")}`);

    // 9. Reopened after a reload: the same frames, byte for byte.
    const digest = () =>
      page.evaluate(async () => {
        await window.renderlyViewer.settled();
        const sums = [];
        for (const t of [1, 6, 11, 16, 20.15]) {
          const bytes = await window.renderlyViewer.preview.readFrame(Math.round(t * 705_600_000));
          const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
          sums.push([...hash.slice(0, 8)].join("."));
        }
        return sums;
      });
    const before = await digest();
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved");
    await page.reload();
    await openEditor(context, folder, page);
    const online = (count) =>
      until(
        page,
        (count) =>
          window.renderlyTimeline["project"].media.filter(
            (m) => window.renderlyTimeline["options"].status.get(m.id)?.status === "online",
          ).length === count,
        count,
        { timeout: 20_000 },
      );
    await online(8);
    const again = await digest();
    check(String(again) === String(before), "a reopened project draws other frames");

    // 10. The photo moved away: offline, its clip empty; found again in its new folder.
    await page.close();
    const mover = await openLab(context);
    await mover.evaluate(() => mediaLab.moveOutside("photo.jpg", "Archive/holiday.jpg"));
    page = await openEditor(context, folder);
    await online(7);
    const gone = await shown(6, [[0.55, 0.1]]);
    check(near(gone.colours[0], [0, 0, 0], 2), `the offline photo shows ${gone.colours[0]}`);
    check(
      (await page.getByText("1 file is offline").count()) > 0,
      "the bin does not say the photo is offline",
    );
    await page.close();
    const relinked = await mover.evaluate(async (folder) => {
      await mediaLab.open(folder);
      const ids = await mediaLab.relinkFromOutside("Archive");
      await mediaLab.close();
      return ids.length;
    }, folder);
    check(relinked === 1, `${relinked} files relinked`);
    await mover.close();
    page = await openEditor(context, folder);
    await online(8);
    const back = await digest();
    check(String(back) === String(before), "the relinked photo draws another frame");
    results.push("reopened and relinked: the same frames byte for byte");
    return results.join("; ");
  },

  async "property links: an expression and a link from the property row, errors, a counter and stagger; one step each; preview equals export"({
    context,
  }) {
    const folder = await projectWith(context, "Links", [
      ["a.webm", 4, "a", false],
      ["b.webm", 4, "b", false],
    ]);
    const start = async () => {
      const page = await openEditor(context, folder);
      await until(page, () => window.renderlyTimeline["project"].media.length === 2);
      await until(page, () => window.renderlyViewer.updates > 0);
      return page;
    };
    let page = await start();
    const T = Math.round(1.2 * SECOND);
    // "a" below turns 0 to 90 degrees over two seconds; "b" above it, smaller, will follow.
    const { a, b } = await page.evaluate(
      ({ SECOND, T }) => {
        const t = window.renderlyTimeline;
        const { store, view } = t["options"];
        const run = (type, payload) => {
          const result = store.dispatch({ type, payload });
          if (!result.ok) throw new Error(JSON.stringify(result.error));
        };
        const named = (n) => t["project"].media.find((m) => m.name.startsWith(n));
        t.addMedia(named("a"), 0, null);
        run("track.add", { sequence: t.sequence.id, kind: "video", id: "trackv2000000000" });
        t.addMedia(named("b"), 0, "trackv2000000000");
        const of = (n) =>
          t.sequence.tracks.flatMap((x) => x.clips).find((c) => c.media === named(n).id).id;
        const [a, b] = [of("a"), of("b")];
        const set = (clip, field, value, time) =>
          run("component.setMany", { clips: [clip], component: "transform", field, value, time });
        for (const time of [0, 2 * SECOND])
          run("keyframe.add", { clips: [a], component: "transform", fields: ["rotation"], time });
        set(a, "rotation", 90, 2 * SECOND);
        set(b, "scale", [0.5, 0.5], 0);
        view.set({ selection: [b], playhead: T });
        return { a, b };
      },
      { SECOND, T },
    );
    const frame = (name, time = T) =>
      page.evaluate(
        async ({ name, time }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(time);
            if (last && last.length === bytes.length && last.every((v, i) => v === bytes[i])) {
              window[name] = bytes;
              const hash = await crypto.subtle.digest("SHA-256", bytes);
              return [...new Uint8Array(hash)].join();
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error("the preview never settled");
        },
        { name, time },
      );
    /**
     * Two kept frames are the same picture: golden frames' tolerance, within one step on all but
     * 0.01% of bytes. On Direct3D 11 a turned layer's read is now and then one step off on 5 to 9
     * of 8.3 million bytes, with no expression in the project too.
     */
    const same = async (a, b, what) => {
      const off = await page.evaluate(
        ({ a, b }) => {
          const [x, y] = [window[a], window[b]];
          if (x.length !== y.length) return { max: 255, share: 1 };
          let max = 0;
          let bytes = 0;
          for (let i = 0; i < x.length; i++) {
            const d = Math.abs(x[i] - y[i]);
            if (d > 0) bytes += 1;
            if (d > max) max = d;
          }
          return { max, share: bytes / x.length };
        },
        { a, b },
      );
      check(off.max <= 1 && off.share <= 0.0001, `${what}: ${JSON.stringify(off)}`);
      return off.max;
    };
    const versusExport = async (name) => {
      await page.evaluate(async (T) => {
        window.exported = await window.renderlyExports.exportPixels(T);
      }, T);
      log(
        `${name}: export against preview, max`,
        await same(name, "exported", `${name}, exported`),
      );
    };
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const oneMore = (n) =>
      until(page, (n) => window.renderlyTimeline["options"].store.undoLabels.length === n + 1, n);
    const content = () =>
      page.evaluate(() =>
        JSON.stringify({ ...window.renderlyTimeline["options"].store.committed, revision: 0 }),
      );
    /** The stored expression of a component's number. */
    const stored = (clip, type, path) =>
      page.evaluate(
        ({ clip, type, path }) =>
          window.renderlyTimeline.sequence.tracks
            .flatMap((x) => x.clips)
            .find((c) => c.id === clip)
            .components.find((c) => c.type === type)?.exprs?.[path] ?? null,
        { clip, type, path },
      );
    const select = (clips) =>
      page.evaluate(
        (selection) => window.renderlyTimeline["options"].view.set({ selection }),
        clips,
      );
    const dialog = page.locator("dialog[open]");
    const open = async (label) => {
      await page
        .getByRole("button", {
          name: new RegExp(`^(Add a|Remove the) ${label} keyframe`),
        })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Expression or link…" }).click();
      await dialog.waitFor();
    };
    const source = () => page.getByRole("textbox", { name: "Expression" });
    const apply = () => dialog.getByRole("button", { name: "Apply" });

    const original = await content();
    const first = await steps();
    const plain = await frame("plain");
    await inspectorTab(page, "Video");

    // A link, through the interface: the other clip's same number, fifteen frames later.
    await open("Rotation");
    await dialog.getByRole("button", { name: "Add a link" }).click();
    check((await source().inputValue()) === "a", "adding a link did not fill the expression");
    const delay = dialog.getByRole("textbox", { name: "Delay" });
    await delay.fill("15");
    await delay.press("Tab");
    // The source half a second earlier, 0.35 of the way along its eased span: 0.28175 of 90.
    await until(
      page,
      () => document.querySelector(".links__state")?.textContent === "At the playhead: 25.3575",
    );
    await shots(page, page, "links-dialog");
    await source().fill("a * (2 +");
    await dialog.getByText(/\(character \d+\)/).waitFor();
    check(await apply().isDisabled(), "an expression that does not parse can be applied");
    await shots(page, dialog, "links-error");
    await source().fill("a * 2");
    let before = await steps();
    await apply().click();
    await dialog.waitFor({ state: "detached" });
    await oneMore(before);
    const link = await stored(b, "transform", "rotation");
    check(
      link?.source === "a * 2" && link.links.a.clip === a && link.links.a.delay === SECOND / 2,
      `stored ${JSON.stringify(link)}`,
    );
    check((await frame("linked")) !== plain, "the linked clip did not turn");
    await versusExport("linked");
    const shown = page.getByRole("textbox", { name: "Rotation value" });
    check((await shown.inputValue()) === "50.7", `the row shows ${await shown.inputValue()}`);
    check(!(await shown.isEditable()), "a number an expression gives can be typed over");
    await shots(page, page, "links-driven-row");

    // The other way round is a circle: refused as it is typed.
    await select([a]);
    await open("Rotation");
    await dialog.getByRole("button", { name: "Add a link" }).click();
    await dialog.locator(".r-field-message").waitFor();
    check(await apply().isDisabled(), "a circle of links can be applied");
    await shots(page, dialog, "links-circle");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });

    // A wiggle on top of the property's own value.
    await select([b]);
    await open("Position X");
    await source().fill("value + wiggle(3, 0.2)");
    before = await steps();
    await source().press("Enter");
    await dialog.waitFor({ state: "detached" });
    await oneMore(before);
    const moved = await frame("wiggled");
    await versusExport("wiggled");

    // A text that counts: its number from an expression too.
    await page.evaluate(() => {
      window.renderlyTimeline["options"].view.set({ selection: [] });
      window.renderlyActions.run("text.add");
    });
    const texts = () =>
      page.evaluate(() =>
        window.renderlyTimeline.sequence.tracks
          .filter((x) => x.kind === "text")
          .flatMap((x) => x.clips.map((c) => ({ id: c.id, start: c.start }))),
      );
    const [text] = await texts();
    await page.evaluate(
      ({ clip, T }) => {
        const { store, view } = window.renderlyTimeline["options"];
        store.dispatch({
          type: "clip.move",
          payload: { clips: [clip], delta: -T },
        });
        view.set({ selection: [clip], playhead: T });
      },
      { clip: text.id, T },
    );
    await inspectorTab(page, "Text");
    before = await steps();
    await page
      .getByRole("group", { name: "Counter", exact: true })
      .getByRole("button", { name: "A number" })
      .click();
    await oneMore(before);
    await open("Number");
    await source().fill("time * 10000");
    before = await steps();
    await apply().click();
    await dialog.waitFor({ state: "detached" });
    await oneMore(before);
    const counted = await frame("counted");
    check(counted !== moved, "the counter is not drawn");
    await versusExport("counted");
    await page.getByRole("textbox", { name: "After" }).fill(" km");
    await page.getByRole("textbox", { name: "After" }).press("Enter");
    const final = await frame("final");
    check(final !== counted, "the text after the number is not drawn");
    await shots(page, page, "links-counter");

    // Stagger three texts from the toolbar, five frames apart.
    await page.evaluate(() => {
      const view = window.renderlyTimeline["options"].view;
      for (let i = 0; i < 2; i++) {
        view.set({ selection: [], playhead: 0 });
        window.renderlyActions.run("text.add");
      }
    });
    const three = (await texts()).map((x) => x.id);
    check(three.length === 3, `${three.length} texts`);
    await select(three);
    await page.getByRole("button", { name: /^Stagger the selected clips/ }).click();
    await dialog.getByRole("textbox", { name: "Step" }).fill("5");
    await dialog.getByRole("textbox", { name: "Step" }).press("Tab");
    await shots(page, page, "links-stagger");
    before = await steps();
    await dialog.getByRole("button", { name: "Stagger" }).click();
    await dialog.waitFor({ state: "detached" });
    await oneMore(before);
    const starts = (await texts()).map((x) => (x.start * 30) / SECOND).sort((x, y) => x - y);
    check(JSON.stringify(starts) === "[0,5,10]", `the texts start at frames ${starts}`);
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());

    // Wiggle and all: the frame after playing from the start, and cold in a new page.
    await page.evaluate(() => {
      window.renderlyTimeline["options"].view.set({ selection: [], playhead: 0 });
      window.renderlyActions.run("playback.toggle");
    });
    await until(page, (T) => window.renderlyTimeline["options"].view.get().playhead > T, T, {
      timeout: 20_000,
    });
    await page.evaluate(() => window.renderlyActions.run("playback.toggle"));
    await frame("played");
    await page.evaluate(async () =>
      (await caches.open("links-check")).put("/played", new Response(window.played)),
    );
    // Undoing it all brings back the bytes and the picture; redoing, the end again.
    const end = await content();
    const edits = (await steps()) - first;
    await page.evaluate((n) => {
      for (let i = 0; i < n; i++) window.renderlyTimeline["options"].store.undo();
    }, edits);
    check((await content()) === original, "undoing every edit did not restore the project");
    await frame("undone");
    await same("undone", "plain", "undoing every edit did not restore the picture");
    await page.evaluate((n) => {
      for (let i = 0; i < n; i++) window.renderlyTimeline["options"].store.redo();
    }, edits);
    check((await content()) === end, "redoing every edit did not give the same project");
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
      timeout: 20_000,
    });
    await page.close();
    page = await start();
    await frame("cold");
    await page.evaluate(async () => {
      const held = await (await caches.open("links-check")).match("/played");
      window.played = new Uint8Array(await held.arrayBuffer());
    });
    log("cold against played, max", await same("cold", "played", "cold differs from played"));

    // Taking the expression away is one step, and the own value is there again.
    await select([b]);
    await inspectorTab(page, "Video");
    before = await steps();
    await page.getByRole("button", { name: "Remove the expression of Rotation" }).click();
    await oneMore(before);
    check((await stored(b, "transform", "rotation")) === null, "the expression is still there");
    check(
      /^0(\.0)?$/.test(await page.getByRole("textbox", { name: "Rotation value" }).inputValue()),
      "the rotation's own value did not come back",
    );
  },

  async "shapes: added, drawn, every inspector edit one undo step, keys, links, align; preview equals export"({
    context,
  }) {
    const folder = await projectWith(context, "Shapes", [["a.webm", 4, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 1);
    await until(page, () => window.renderlyViewer.updates > 0);
    const T = SECOND;
    await page.evaluate(() => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ selection: [], playhead: 0 });
    });
    /** The frame at `time`, once two reads agree, kept on the page as `name`; its hash. */
    const frame = (name, time = T) =>
      page.evaluate(
        async ({ name, time }) => {
          let last = null;
          const started = performance.now();
          while (performance.now() - started < 30_000) {
            await window.renderlyViewer.settled();
            const bytes = await window.renderlyViewer.preview.readFrame(time);
            if (last && last.length === bytes.length && last.every((v, i) => v === bytes[i])) {
              window[name] = bytes;
              const hash = await crypto.subtle.digest("SHA-256", bytes);
              return [...new Uint8Array(hash)].join();
            }
            last = bytes;
            await new Promise((r) => setTimeout(r, 100));
          }
          throw new Error("the preview never settled");
        },
        { name, time },
      );
    const versusExport = async (name, time = T) => {
      await frame(name, time);
      const max = await page.evaluate(
        async ({ name, time }) => {
          const [a, b] = [window[name], await window.renderlyExports.exportPixels(time)];
          return a.length === b.length
            ? a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0)
            : 255;
        },
        { name, time },
      );
      check(max === 0, `${name}: the export differs from the preview by up to ${max}`);
    };
    const steps = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const content = () =>
      page.evaluate(() =>
        JSON.stringify({ ...window.renderlyTimeline["options"].store.committed, revision: 0 }),
      );
    /** The selected shape's component. */
    const shape = () =>
      page.evaluate(() => {
        const t = window.renderlyTimeline;
        const id = t["options"].view.get().selection[0];
        return t.sequence.tracks
          .flatMap((x) => x.clips)
          .find((c) => c.id === id)
          ?.components.find((c) => c.type === "shape");
      });
    let edits = 0;
    /** Runs one edit of the interface and checks it left exactly one undo step and a new project. */
    const edit = async (what, run) => {
      const [before, was] = [await steps(), await content()];
      await run();
      await until(
        page,
        (n) => window.renderlyTimeline["options"].store.undoLabels.length > n,
        before,
        { timeout: 10_000 },
      ).catch(() => {
        throw new Error(`${what}: no undo step`);
      });
      const after = await steps();
      check(after === before + 1, `${what}: ${after - before} undo steps`);
      const now = await content();
      check(now !== was, `${what}: nothing changed`);
      // One undo takes exactly this edit back.
      const undone = await page.evaluate(() => {
        const store = window.renderlyTimeline["options"].store;
        store.undo();
        const bytes = JSON.stringify({ ...store.committed, revision: 0 });
        store.redo();
        return bytes;
      });
      check(undone === was, `${what}: undo did not restore the project`);
      edits += 1;
    };
    const inspector = page.locator(".inspector");
    const button = (name, exact = true) => inspector.getByRole("button", { name, exact });
    const type = (label, value) => async () => {
      const field = inspector.getByRole("textbox", { name: `${label} value`, exact: true });
      await field.fill(String(value));
      await field.press("Enter");
    };
    const segment = (group, name) => () =>
      inspector
        .getByRole("group", { name: group, exact: true })
        .getByRole("button", { name, exact: true })
        .click();
    const addPart = (name) => async () => {
      await button("Add a part to the shape").click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const part = (name) =>
      inspector.locator(".inspector__shape-tree").getByRole("button", { name, exact: true });
    const colour = (hex) => () => inspector.getByLabel("Colour", { exact: true }).fill(hex);

    const original = await content();
    const plain = await frame("plain");
    await edit("add a rectangle", async () => {
      await page.getByRole("button", { name: "Add a shape", exact: true }).click();
      await page.getByRole("menuitem", { name: "Add a rectangle", exact: true }).click();
    });
    await inspectorTab(page, "Shape");
    check(
      JSON.stringify(await inspectorTabs(page)) ===
        JSON.stringify(["Shape", "Video", "Animation", "Effects"]),
      `a shape's tabs are ${await inspectorTabs(page)}`,
    );
    check((await frame("rectangle")) !== plain, "the rectangle is not drawn");

    // The rectangle: typed, dragged and named.
    await edit("width", type("Width", 640));
    await edit("corners, dragged", async () => {
      const slider = inspector.getByRole("slider", { name: "Corners", exact: true });
      const box = await slider.boundingBox();
      await page.mouse.move(box.x + 3, box.y + box.height / 2);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++)
        await page.mouse.move(box.x + 3 + (box.width * i) / 40, box.y + box.height / 2);
      await page.mouse.up();
    });
    check(Object.values((await shape()).nodes)[0].radius > 20, "the corners did not turn round");
    await edit("name", async () => {
      await inspector.getByRole("textbox", { name: "Name", exact: true }).fill("Card");
      await inspector.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
    });
    // The fill: a colour, then a gradient.
    await part("Fill").click();
    await edit("fill colour", colour("#2266cc"));
    await edit("linear fill", segment("Paint", "Linear"));
    await edit("gradient end", type("End X", 320));
    await edit("radial fill", segment("Paint", "Radial"));
    await edit("highlight", type("Highlight", 40));
    await edit("overlaps", segment("Overlaps", "Cut out"));
    // A dashed stroke under the rectangle.
    await part("Card").click();
    await edit("add a stroke", addPart("Add a stroke to the shape"));
    await edit("stroke width", type("Width", 24));
    await edit("dashed", segment("Line", "Dashed"));
    await edit("dash length", type("Dash", 60));
    await edit("corners", () =>
      choose(page, inspector.getByRole("combobox", { name: "Corners" }), "Sharp"),
    );
    await edit("line ends", () =>
      choose(page, inspector.getByRole("combobox", { name: "Line ends" }), "Flat"),
    );
    await edit("stroke colour", colour("#ffcc33"));
    // A star in a group of its own, over the card.
    await part("Card").click();
    await edit("add a group", addPart("Add a group to the shape"));
    await edit("add a star", addPart("Add a star to the shape"));
    await edit("points", type("Points", 7));
    await edit("inner radius", type("Inner radius", 150));
    await part("Group").click();
    await edit("group turn", type("Rotation", 20));
    await edit("group scale", type("Scale X", 70));
    await edit("add a fill", addPart("Add a fill to the shape"));
    await edit("star colour", colour("#f04060"));
    await versusExport("built");
    await shots(page, page, "shape-inspector");

    // Moving a part: out of the group, back in, down; hiding and removing it.
    await part("Star").click();
    await edit("out of the group", () => button("Take Star out of its group").click());
    await edit("into the group", () => button("Move Star into the group next to it").click());
    await edit("down", () => button("Move Star down").click());
    const built = await frame("built");
    await edit("hide", () => button("Hide Star").click());
    check((await frame("hidden")) !== built, "a hidden part is still drawn");
    await edit("show", () => button("Show Star").click());
    await edit("up", () => button("Move Star up").click());
    await edit("remove the fill", async () => {
      await part("Fill").first().click();
      await button("Remove Fill").click();
    });
    await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    edits -= 1;

    // Keys: the star's outer radius at 0 and at 2 s, through the property row.
    await part("Star").click();
    await edit("first key", () => button("Add a Outer radius keyframe").click());
    await page.evaluate(
      (t) => window.renderlyTimeline["options"].view.set({ playhead: t }),
      2 * SECOND,
    );
    await edit("second key", type("Outer radius", 420));
    const star = Object.entries((await shape()).nodes).find(([, n]) => n.kind === "polystar")[0];
    const keys = (await shape()).keys?.[`nodes.${star}.outerRadius`];
    check(
      keys?.length === 2 && keys[1].t === 2 * SECOND && keys[1].v === 420,
      `keys ${JSON.stringify(keys)}`,
    );
    const atOne = await frame("keyed", T);
    check(atOne !== (await frame("later", 2 * SECOND)), "the star does not grow");
    await versusExport("keyed", T);
    await shots(page, page, "shape-keys");

    // An expression on another of its numbers, from the same menu every property has.
    await button("Add a Rotation keyframe").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Expression or link…" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    await page.getByRole("textbox", { name: "Expression" }).fill("time * 45");
    await edit("expression", async () => {
      await dialog.getByRole("button", { name: "Apply" }).click();
      await dialog.waitFor({ state: "detached" });
    });
    check(
      (await shape()).exprs?.[`nodes.${star}.rotation`]?.source === "time * 45",
      "the expression is not on the star",
    );
    check((await frame("driven", T)) !== atOne, "the expression does not turn the star");
    await versusExport("driven", T);

    // Lined up by what it paints, not by its layer.
    await page.evaluate(() => {
      window.renderlyTimeline["options"].view.set({ selection: [] });
      window.renderlyActions.run("shape.add.ellipse");
    });
    edits += 1;
    await edit("align left", () =>
      page.evaluate(() => void window.renderlyActions.run("layout.alignLeft")),
    );
    const left = await page.evaluate(async () => {
      const { view } = window.renderlyTimeline["options"];
      await window.renderlyViewer.settled();
      const { width, height } = window.renderlyTimeline.sequence;
      const id = view.get().selection[0];
      const clip = window.renderlyTimeline.sequence.tracks
        .flatMap((x) => x.clips)
        .find((c) => c.id === id);
      const at = clip.components.find((c) => c.type === "transform").position[0];
      // 400 style units across, its middle that far from the left edge.
      return (0.5 + at) * width - (200 * Math.min(width, height)) / 1080;
    });
    check(Math.abs(left) < 0.01, `the ellipse's left edge is ${left} px from the frame's`);

    // The panel stands up to the accessibility check, and everything undoes to the start.
    const found = await accessibility(page);
    check(found.problems.length === 0, found.problems.join("\n"));
    for (let i = 0; i < edits; i++)
      await page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    check((await content()) === original, "undoing every edit did not restore the project");
    check((await frame("undone")) === plain, "undoing every edit did not restore the picture");
    log(`${edits} edits, one undo step each`);
  },

  async "layout tools: align, guides, snapping, scale handles and clip markers"({ context }) {
    const folder = await projectWith(context, "Layout", [["a.webm", 3, "a", false]]);
    const page = await openEditor(context, folder);
    await until(page, () => window.renderlyTimeline["project"].media.length === 1);
    const ids = await page.evaluate((S) => {
      const t = window.renderlyTimeline;
      t.addMedia(t["project"].media[0], 0, null);
      t["options"].view.set({ playhead: S, selection: [] });
      return { sequence: t.sequence.id, video: t.sequence.tracks[0].clips[0].id };
    }, SECOND);
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    const text = await page.evaluate(() => {
      const t = window.renderlyTimeline;
      const clip = t.sequence.tracks.find((x) => x.kind === "text").clips[0].id;
      t["options"].view.set({ selection: [clip], playhead: 705_600_000 * 1.5 });
      return clip;
    });
    // Align and snapping use the text's laid-out block, measured once its font is loaded.
    await until(page, (clip) => window.renderlyOverlay.shares([clip])[clip] !== undefined, text, {
      timeout: 20_000,
    });
    const undoCount = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels.length);
    const lastUndo = () =>
      page.evaluate(() => window.renderlyTimeline["options"].store.undoLabels[0]);
    const undo = () => page.evaluate(() => window.renderlyTimeline["options"].store.undo());
    const clipOf = (id) =>
      page.evaluate(
        (id) =>
          window.renderlyTimeline.sequence.tracks.flatMap((x) => x.clips).find((c) => c.id === id),
        id,
      );
    const position = async (id) =>
      (await clipOf(id)).components.find((c) => c.type === "transform")?.position ?? [0, 0];
    const results = [];

    // Each tool is one undo step, and undo puts the clip back.
    const tool = async (action, label) => {
      const before = await undoCount();
      const was = await position(text);
      await page.evaluate((a) => window.renderlyActions.run(a), action);
      await until(
        page,
        (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
        before + 1,
      );
      check((await lastUndo()) === label, `${action}: undo step "${await lastUndo()}"`);
      const moved = await position(text);
      check(moved.join() !== was.join(), `${action} did not move the text: ${moved}`);
      await undo();
      check(
        (await position(text)).join() === was.join(),
        `${action}: undo left ${await position(text)}`,
      );
      return moved;
    };
    const left = await tool("layout.alignLeft", "Align left edges to the frame");
    const bottom = await tool("layout.alignBottom", "Align bottom edges to the frame");
    check(left[0] < 0 && left[1] === 0 && bottom[1] > 0, `align: ${left} and ${bottom}`);
    results.push(`align left ${left[0].toFixed(3)}, bottom ${bottom[1].toFixed(3)}, one step each`);

    // Clip markers: one step, kept on the clip's picture when the clip moves later.
    await page.evaluate(
      ({ clip, S }) => {
        window.renderlyTimeline["options"].view.set({ selection: [clip], playhead: S });
        window.renderlyActions.run("timeline.addClipMarker");
      },
      { clip: ids.video, S: SECOND },
    );
    await until(
      page,
      () => window.renderlyTimeline["options"].store.undoLabels[0] === "Add clip marker",
    );
    const marker = (await clipOf(ids.video)).markers;
    check(marker?.length === 1 && marker[0].t === SECOND, `clip marker: ${JSON.stringify(marker)}`);
    await undo();
    check((await clipOf(ids.video)).markers === undefined, "undo kept the clip marker");
    results.push("clip marker at 1 s, one step");

    // Rulers on; the text selected again.
    await page.evaluate((clip) => {
      if (!window.renderlyOverlay.layout.rulers) window.renderlyActions.run("viewer.rulers");
      window.renderlyTimeline["options"].view.set({ selection: [clip] });
    }, text);
    await until(page, () => window.renderlyOverlay.layout.rulers === true);

    // A page point for a point of the frame (fractions from its top left).
    const at = (fx, fy, dx = 0, dy = 0) =>
      page.evaluate(
        ({ fx, fy, dx, dy }) => {
          const r = window.renderlyOverlay.pictureRect();
          return window.renderlyOverlay.canvasPointAt(
            r.x + r.width * fx + dx,
            r.y + r.height * fy + dy,
          );
        },
        { fx, fy, dx, dy },
      );
    const drag = async (from, to) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
    };
    const setZoom = async (zoom) => {
      await page.evaluate((z) => window.renderlyActions.run(z), zoom);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
    };
    const setScale = async (percent) => {
      await page.evaluate((p) => window.renderlyActions.run(`interface.scale${p}`), percent);
      await until(
        page,
        (z) => Math.abs(document.documentElement.currentCSSZoom - z) < 1e-6,
        percent / 100,
      );
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
    };

    // A guide dragged out of the top ruler: one step, then a guide at 0.45 across for snapping.
    {
      const before = await undoCount();
      const top = await page.evaluate(() => {
        const r = window.renderlyOverlay.pictureRect();
        return window.renderlyOverlay.canvasPointAt(r.x + r.width * 0.3, 9);
      });
      await drag(top, await at(0.3, 0.3));
      await until(page, () => window.renderlyTimeline.sequence.guides.length === 1);
      const [guide] = await page.evaluate(() => window.renderlyTimeline.sequence.guides);
      check(
        guide.axis === "y" && Math.abs(guide.at - 0.3) < 0.01,
        `ruler guide: ${JSON.stringify(guide)}`,
      );
      check(
        (await undoCount()) === before + 1 && (await lastUndo()) === "Add guide",
        "guide: not one step",
      );
      await undo();
      check(
        (await page.evaluate(() => window.renderlyTimeline.sequence.guides.length)) === 0,
        "guide undo",
      );
      results.push(`guide from the ruler at ${guide.at.toFixed(4)}, one step`);
    }
    await page.evaluate((sequence) => {
      window.renderlyTimeline["options"].store.dispatch({
        type: "guide.add",
        payload: { sequence, id: "g100000000000000", axis: "x", at: 0.45 },
      });
    }, ids.sequence);

    // Snapping: the text's centre (the frame's centre) dragged to 3 screen pixels right of the
    // guide snaps onto it; 20 pixels right does not. At every viewer zoom and interface scale.
    const cases = [
      [100, "viewer.zoom25"],
      [100, "viewer.zoom50"],
      [100, "viewer.zoom100"],
      [100, "viewer.zoom200"],
      [100, "viewer.fit"],
      [90, "viewer.fit"],
      [150, "viewer.fit"],
      [150, "viewer.zoom200"],
    ];
    for (const [scale, zoom] of cases) {
      await setScale(scale);
      await setZoom(zoom);
      for (const [off, snaps] of [
        [3, true],
        [20, false],
      ]) {
        const before = await undoCount();
        await drag(await at(0.5, 0.5, 1, 1), await at(0.45, 0.5, off, 0));
        await until(
          page,
          (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
          before + 1,
        );
        const [x, y] = await position(text);
        const onGuide = Math.abs(x - -0.05) < 1e-9;
        check(
          onGuide === snaps && Math.abs(y) < 1e-9,
          `${scale}% ${zoom}, ${off} px off the guide: position ${x}, ${y}`,
        );
        await undo();
      }
      results.push(`${scale}% ${zoom.replace("viewer.", "")} snaps`);
    }

    // Scale handles: the video at half size (0.25 to 0.75 across), a guide at 0.85 across. Its
    // right side dragged to 2 px from the guide lands on it (scale 0.7 about the centre); 19 px
    // away it does not; a corner keeps the ratio. At two viewer zooms and interface scales.
    await page.evaluate(({ sequence, video }) => {
      const o = window.renderlyTimeline["options"];
      o.store.dispatch({
        type: "component.setMany",
        payload: { clips: [video], component: "transform", field: "scale", values: [[0.5, 0.5]] },
      });
      o.store.dispatch({
        type: "guide.add",
        payload: { sequence, id: "g200000000000000", axis: "x", at: 0.85 },
      });
      o.view.set({ selection: [video] });
    }, ids);
    const scaleOf = async () =>
      (await clipOf(ids.video)).components.find((c) => c.type === "transform").scale;
    for (const [scale, zoom] of [
      [100, "viewer.fit"],
      [100, "viewer.zoom50"],
      [150, "viewer.fit"],
    ]) {
      await setScale(scale);
      await setZoom(zoom);
      for (const [handle, off, snaps] of [
        ["scale-e", 3, true],
        ["scale-e", 20, false],
        ["scale-se", 3, true],
      ]) {
        const from = await page.evaluate((h) => window.renderlyOverlay.handleAt(h), handle);
        check(from !== null, `no ${handle} handle`);
        const before = await undoCount();
        // From 1 px inside the handle, so the side lands off - 1 px from the guide.
        const start = { x: from.x - 1, y: from.y };
        const to = await at(0.85, handle === "scale-se" ? 0.7 : 0.5, off, 0);
        await drag(start, { x: to.x, y: handle === "scale-se" ? to.y : start.y });
        await until(
          page,
          (n) => window.renderlyTimeline["options"].store.undoLabels.length === n,
          before + 1,
        );
        const [sx, sy] = await scaleOf();
        const onGuide = Math.abs(sx - 0.7) < 1e-9;
        const ratio = handle === "scale-se" ? Math.abs(sx - sy) < 1e-9 : sy === 0.5;
        check(
          onGuide === snaps && ratio,
          `${scale}% ${zoom}, ${handle} ${off} px off the guide: scale ${sx}, ${sy}`,
        );
        await undo();
      }
      results.push(`${scale}% ${zoom.replace("viewer.", "")} scale handles snap`);
    }
    await setScale(100);
    await setZoom("viewer.fit");
    return results.join("; ");
  },
};

/** Runs on a production build: offline. */
const offline = {
  async "offline: the built app loads and edits with the network off"({ context }) {
    const page = watch(await context.newPage());
    const cdp = await context.newCDPSession(page);
    await page.goto(`${BASE}/`);
    await until(page, () => window.appReadyAt !== undefined, null, { timeout: 20_000 });
    await until(page, () => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 });
    const files = await page.evaluate(async () => {
      const text = await (await fetch("/sw.js", { cache: "no-store" })).text();
      return JSON.parse(/const FILES = (\[.*?\]);/s.exec(text)[1]);
    });
    // Installable: no complaint but that a test context is a private one.
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    const complaints = installabilityErrors.filter((e) => e.errorId !== "in-incognito");
    check(complaints.length === 0, `not installable: ${JSON.stringify(complaints)}`);
    // Packs load on demand: the worker installs the pack index, not the packs or their previews;
    // an archive and a preview fetched once (as using an item does) are kept for offline use.
    check(files.includes("packs/index.json"), "the pack index is part of the app");
    const extra = files.filter((f) => f.startsWith("packs/") && f !== "packs/index.json");
    check(extra.length === 0, `packs are installed with the app: ${extra.join(", ")}`);
    const used = await page.evaluate(async () => {
      const index = await (await fetch("/packs/index.json")).json();
      const archive = `/packs/${index.packs[0].archive}`;
      const preview = `/packs/${index.items.find((i) => i.preview).preview}`;
      for (const url of [archive, preview]) await (await fetch(url)).arrayBuffer();
      return [archive, preview];
    });

    await context.setOffline(true);
    check(
      !(await page.evaluate(() =>
        fetch("/sw.js", { cache: "no-store" }).then(
          () => true,
          () => false,
        ),
      )),
      "the network is still reachable",
    );
    await page.reload();
    await until(page, () => window.appReadyAt !== undefined, null, { timeout: 20_000 });
    const state = await page.evaluate(() => ({
      isolated: crossOriginIsolated,
      controlled: navigator.serviceWorker.controller !== null,
    }));
    check(state.isolated, "not cross-origin isolated offline");
    check(state.controlled, "the page is not controlled by the service worker");
    // Every built file comes from the cache, with the isolation headers.
    const missing = await page.evaluate(async (files) => {
      const bad = [];
      for (const file of files) {
        const response = await fetch(`/${file}`).catch(() => null);
        if (
          !response?.ok ||
          response.headers.get("cross-origin-embedder-policy") !== "require-corp"
        )
          bad.push(file);
      }
      return bad;
    }, files);
    check(missing.length === 0, `not available offline: ${missing.join(", ")}`);
    const kept = await page.evaluate(async (urls) => {
      const bad = [];
      for (const url of urls) if (!(await fetch(url).catch(() => null))?.ok) bad.push(url);
      return bad;
    }, used);
    check(kept.length === 0, `a pack or preview used online is gone offline: ${kept.join(", ")}`);

    // Create a project from home, add an adjustment layer, see it saved.
    await page.getByRole("button", { name: "New project" }).click();
    await page.keyboard.type("Offline project");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    await until(page, () => document.title.startsWith("Offline project"));
    const adjustment = page.getByRole("button", {
      name: "Add an adjustment layer: grades everything below it",
    });
    await until(
      page,
      () =>
        [...document.querySelectorAll("button")].some(
          (b) => b.getAttribute("aria-label")?.startsWith("Add an adjustment layer") && !b.disabled,
        ),
      null,
      { timeout: 20_000 },
    );
    await adjustment.click();
    await until(page, () => document.querySelector(".r-status")?.textContent === "Saved", null, {
      timeout: 10_000,
    });
    const preview = await page.evaluate(
      () => document.querySelector(".viewer__message")?.textContent ?? null,
    );
    check(preview === null, `the preview did not start offline: ${preview}`);
    await page.screenshot({ path: out("offline-editor.png") });
    // Reload, still offline: the edit is there.
    await page.reload();
    await until(page, () => document.title.startsWith("Offline project"), null, {
      timeout: 20_000,
    });
    const clips = await page.evaluate(async () => {
      const folder = decodeURIComponent(location.hash.split("/").pop());
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
      const dir = await root.getDirectoryHandle(folder);
      const project = JSON.parse(
        await (await (await dir.getFileHandle("project.json")).getFile()).text(),
      );
      return project.sequences[0].tracks.flatMap((t) => t.clips).length;
    });
    check(clips === 1, `the reloaded project has ${clips} clips, not the adjustment layer`);
    await context.setOffline(false);
    return `installable; offline reload isolated and controlled; ${files.length} built files served from the cache with COEP (no pack archive or preview among them; ${used.join(" and ")}, fetched once online, served offline); project created, edited and reloaded offline`;
  },
};

async function runAll(browser, list) {
  let failed = 0;
  for (const [name, run] of Object.entries(list)) {
    if (only && !name.includes(only)) continue;
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    await context.addInitScript(stubSavePicker);
    const started = Date.now();
    pageErrors.length = 0;
    try {
      // A page that crashed never answers, and the check would wait for it without end. Some checks
      // crash one on purpose and go on: they get two minutes.
      const crash = new Promise((_, reject) => {
        const watch = (page) =>
          page.on("crash", () => setTimeout(() => reject(new Error("the page crashed")), 120_000));
        context.on("page", watch);
      });
      const detail = await Promise.race([run({ context }), crash]);
      check(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join("; ")}`);
      log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
    } catch (error) {
      failed++;
      log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await context.close();
    }
  }
  return failed;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const wanted = (list) => Object.keys(list).some((name) => !only || name.includes(only));
  // --software: as CI's runner has it: SwiftShader for the GPU, no hardware video.
  const software = process.argv.includes("--software");
  // --browser firefox or webkit: Playwright's own builds (R.3); other names are Chromium channels.
  const engine = { firefox, webkit }[channel];
  const browser = await (engine ?? chromium).launch({
    ...(engine ? {} : { channel }),
    headless: true,
    args: [
      // Voice-over (S8.4): a made-up microphone that beeps, allowed without a question.
      ...(engine ? [] : ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]),
      ...(software
        ? [
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--disable-accelerated-video-encode",
            "--disable-accelerated-video-decode",
          ]
        : []),
    ],
  });
  let failed = 0;
  try {
    if (wanted(scenarios)) {
      log(`starting the dev server on ${PORT}; browser: ${channel}`);
      running = await startServer("dev");
      try {
        failed += await runAll(browser, scenarios);
      } finally {
        await stop(running);
        running = null;
      }
    }
    if (wanted(offline)) {
      log("building the app");
      execSync("pnpm --filter @renderly/editor build", { cwd: root, stdio: "ignore" });
      log(`serving the build on ${PORT}`);
      running = await startServer("preview");
      try {
        failed += await runAll(browser, offline);
      } finally {
        await stop(running);
        running = null;
      }
    }
  } finally {
    await browser.close();
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
