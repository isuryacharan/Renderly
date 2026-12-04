// App quality checks in a real browser (S2.11):
// - accessibility on home, the editor (and its effects library, S3.4) and the export dialog: every control, image and dialog has
//   an accessible name (Chrome's own accessibility tree), no positive tabindex, every control is
//   reached with Tab and shows a focus ring when it is;
// - the first-run tour by keyboard: shown once, remembered, opened again from Help;
// - the performance HUD while playing, and preview quality 1/2 and 1/4 (export stays full size);
// - the error screen saves a copy of the project and reloads;
// - the M2 exit: several clips, picture-in-picture, a colour adjustment, music under speech and a
//   speed change, exported from the dialog, and the file decoded back (frames and duration);
// - offline: a production build served by `vite preview`, loaded once, then with the network off
//   it reloads (still cross-origin isolated), every built file comes from the service worker, and
//   a project is created and edited and the edit survives another offline reload.
// Screenshots in dark and light go to test-results/app-e2e/.
//
//   pnpm test:app                    installed Edge
//   pnpm test:app --browser chrome   installed Chrome
//   pnpm test:app --only offline     scenarios whose name contains "offline"
//   PORT=5350 pnpm test:app          on another port

/* global mediaLab -- the media lab page's test hooks, used inside page.evaluate() */

import { execSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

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

const setTheme = (page, theme) =>
  page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);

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

function watch(page) {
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
const inspectorTabs = (page) =>
  page.getByRole("tablist", { name: "Inspector sections" }).getByRole("tab").allTextContents();

/** Shows the inspector's tab `name`. */
async function inspectorTab(page, name) {
  const tab = page
    .getByRole("tablist", { name: "Inspector sections" })
    .getByRole("tab", { name, exact: true });
  await tab.waitFor({ timeout: 10000 });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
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
  const focused = await page.screenshot({ clip, animations: "disabled" });
  await page.evaluate(() => document.activeElement?.blur());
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

const scenarios = {
  async "accessibility: home, the editor and the export dialog"({ context }) {
    const results = [];
    const home = watch(await context.newPage());
    await home.goto(`${BASE}/`);
    await until(
      home,
      () => document.querySelector("main") !== null && window.appReadyAt !== undefined,
    );
    const h = await accessibility(home);
    results.push(`home ${h.controls} controls`);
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
    results.push(`editor ${e.controls}`);
    check(e.problems.length === 0, `editor:\n  ${e.problems.join("\n  ")}`);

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
    results.push(`effects library and an effect ${l.controls}`);
    check(l.problems.length === 0, `effects library:\n  ${l.problems.join("\n  ")}`);
    // The Presets and Stickers tabs (S3.10).
    for (const name of ["Presets", "Stickers"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      await until(
        page,
        (kind) => document.querySelector(`[data-library="${kind}"] .r-library__item`) !== null,
        name === "Presets" ? "preset" : "sticker",
      );
      const p = await accessibility(page);
      results.push(`${name} tab ${p.controls}`);
      check(p.problems.length === 0, `${name} tab:\n  ${p.problems.join("\n  ")}`);
    }
    await page.getByRole("tab", { name: "Media" }).click();
    // Every other tab of the inspector, each on its own (only the shown tab's sections exist).
    for (const tab of ["Animation", "Colour", "Transition", "Audio", "Speed", "Video"]) {
      if ((await inspectorTabs(page)).includes(tab)) {
        await inspectorTab(page, tab);
        const i = await accessibility(page);
        results.push(`inspector ${tab} ${i.controls}`);
        check(i.problems.length === 0, `inspector ${tab}:\n  ${i.problems.join("\n  ")}`);
      }
    }
    // Focus out of the inspector's fields, so the export shortcut is not typed into one.
    await page.getByRole("tab", { name: "Media" }).focus();

    await page.keyboard.press("Control+E");
    const dialog = page.getByRole("dialog", { name: "Export" });
    await dialog.waitFor({ timeout: 5000 });
    const d = await accessibility(page);
    results.push(`export dialog ${d.controls}`);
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
    await page.getByRole("button", { name: "Performance overlay" }).click();
    const hud = page.getByRole("group", { name: "Performance" });
    await hud.waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await until(
      page,
      () => {
        const fps = parseFloat(document.querySelector('[data-hud="fps"]')?.textContent ?? "0");
        const decode = document.querySelector('[data-hud="decode"]')?.textContent ?? "";
        return fps > 25 && !decode.endsWith(" 0 a second");
      },
      null,
      { timeout: 10_000 },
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
    await choose("Preview quality: Full");
    await working(seq.width);
    check(
      (await page.evaluate(() => localStorage.getItem("renderly:preview-quality:v1"))) === "1",
      "the quality choice was not kept",
    );
    return `HUD ${JSON.stringify(values)}; 1/2 and 1/4 rendered at ${seq.width / 2} and ${seq.width / 4} wide; PNG at 1/4 preview: ${size.join("×")}`;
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
      const detail = await run({ context });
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
  const browser = await chromium.launch({
    channel,
    headless: true,
    ...(software
      ? {
          args: [
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--disable-accelerated-video-encode",
            "--disable-accelerated-video-decode",
          ],
        }
      : {}),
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
