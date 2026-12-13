// S1.5 app shell checks in a real browser: the home screen's project actions and the editor's
// panels, driven by the keyboard only (Tab, arrows, Enter, Escape), plus the unsupported-browser
// message.
//
//   pnpm test:editor                  installed Edge
//   pnpm test:editor --browser chrome installed Chrome (CI)
//   pnpm test:editor --cpu-slowdown 6 a slow machine, for races

import { execSync, spawn } from "node:child_process";
import { chromium } from "playwright-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const channel = arg("browser", "msedge");
const only = arg("only", null);
// Slows the page CPU this many times (DevTools throttling) to catch races a fast machine hides.
const slowdown = Number(arg("cpu-slowdown", "1"));
const PORT = Number(process.env.PORT ?? 5181);
const BASE = `http://localhost:${PORT}`;

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

async function startServer() {
  // A server left on the port from an earlier, interrupted run would answer instead of ours (and
  // ours would fail to start without a word): refuse rather than test the wrong server.
  if (
    await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    )
  )
    throw new Error(
      `Port ${PORT} is already in use, probably by a dev server from an earlier run. Stop it and try again.`,
    );
  const server = spawn(`pnpm --filter @renderly/editor exec vite --port ${PORT} --strictPort`, {
    detached: process.platform !== "win32",
    cwd: new URL("..", import.meta.url),
    shell: true,
    stdio: "ignore",
  });
  // Stop the server if this run is interrupted (Ctrl+C or a kill), so it does not outlive us.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => void stop(server).then(() => process.exit(130)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Dev server did not start");
}

/**
 * Stops the dev server and everything it started, and waits until its port is free, so the next
 * run can start its own server on it.
 */
async function stop(server) {
  if (process.platform === "win32") {
    // Killing only the shell would leave Vite running; taskkill /T takes the whole tree.
    try {
      execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    // The server runs in its own process group (see startServer): stop all of it.
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill();
    }
  }
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    (await fetch(`${BASE}/`).then(
      () => true,
      () => false,
    ))
  )
    await new Promise((resolve) => setTimeout(resolve, 200));
}

class Failure extends Error {}
function check(condition, message) {
  if (!condition) throw new Failure(message);
}

async function openApp(context, hash = "#/") {
  const page = await context.newPage();
  page.on("pageerror", (error) => log("page error:", error.message));
  // A reload in the middle of a check (Vite optimising a dependency it found late) loses its state.
  let loads = 0;
  page.on("load", () => ++loads > 1 && log("page reloaded:", page.url()));
  if (slowdown > 1)
    await (
      await context.newCDPSession(page)
    ).send("Emulation.setCPUThrottlingRate", { rate: slowdown });
  await page.goto(`${BASE}/${hash}`);
  await page.waitForFunction(() => window.appReadyAt !== undefined);
  return page;
}

/** The accessible name of the focused element: aria-label, else its text. */
const focusedName = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return "";
    return (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
  });

/** Presses Tab until the focused control's name starts with `name`, as a keyboard user would. */
async function tabTo(page, name, limit = 60) {
  const visited = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    const focused = await focusedName(page);
    if (focused.startsWith(name)) return;
    visited.push(focused || "(page)");
  }
  // Say where focus went (CI once could not reach "New project" on home; not reproduced here).
  const state = await page.evaluate(() => ({
    hash: location.hash,
    dialogs: [...document.querySelectorAll("dialog[open]")].map((d) => d.className),
    inert: [...document.querySelectorAll("[inert]")].map((e) => e.className),
    hasFocus: document.hasFocus(),
  }));
  throw new Failure(
    `could not reach "${name}" with Tab; visited ${JSON.stringify([...new Set(visited)].slice(0, 20))}; ${JSON.stringify(state)}`,
  );
}

async function activate(page, name, limit = 60) {
  await tabTo(page, name, limit);
  await page.keyboard.press("Enter");
}

/** Waits for `fn` to be true in the page; on a timeout, says what it waited for and where. */
const until = (page, fn, arg) =>
  page.waitForFunction(fn, arg, { timeout: 10_000, polling: 50 }).catch(async (error) => {
    const condition = String(fn).replace(/\s+/g, " ").slice(0, 160);
    const at = await page
      .evaluate(() => `${location.hash || "/"}, "${document.title}"`)
      .catch(() => "no answer");
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} — waiting for: ${condition} (page at ${at})`,
    );
  });
// Types a new name into the name dialog once its field has focus with the old name selected, as
// a person would see it before typing; keys pressed before that reach the page and are lost.
const typeName = async (page, text) => {
  await until(page, () => {
    const field = document.activeElement;
    return (
      field instanceof HTMLInputElement &&
      field.closest("dialog[open]") !== null &&
      field.value.length > 0 &&
      field.selectionStart === 0 &&
      field.selectionEnd === field.value.length
    );
  });
  await page.keyboard.type(text);
};
const cardsAre = (page, names) =>
  until(
    page,
    (expected) =>
      JSON.stringify(
        [...document.querySelectorAll(".r-card__name")].map((el) => el.textContent).sort(),
      ) === JSON.stringify([...expected].sort()),
    names,
  ).catch(async (error) => {
    const shown = await page
      .evaluate(() => [...document.querySelectorAll(".r-card__name")].map((el) => el.textContent))
      .catch(() => "unreadable");
    throw new Error(
      `cards ${JSON.stringify(shown)}, wanted ${JSON.stringify(names)}: ${error.message}`,
    );
  });

/** Every visible control that Tab should reach, by a selector-like description. */
const tabbables = (page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.checkVisibility())
      .map((el) =>
        (el.getAttribute("aria-label") ?? el.textContent ?? el.id).trim().replace(/\s+/g, " "),
      ),
  );

/** Tabs through the page twice over and returns the controls never reached. */
async function unreached(page) {
  const all = await tabbables(page);
  const seen = new Set();
  for (let i = 0; i < all.length * 2 + 4; i++) {
    await page.keyboard.press("Tab");
    seen.add(await focusedName(page));
  }
  return all.filter((name) => !seen.has(name));
}

const scenarios = {
  async "home: create, rename, duplicate, delete, restore and purge by keyboard"({ context }) {
    const page = await openApp(context);
    await activate(page, "New project");
    await typeName(page, "Keyboard project"); // the name is selected, so this replaces it
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    await until(page, () => document.title.startsWith("Keyboard project"));
    await activate(page, "Home");
    await cardsAre(page, ["Keyboard project"]);

    await activate(page, "More actions for Keyboard project");
    await page.keyboard.press("ArrowDown"); // Open → Rename…
    check((await focusedName(page)) === "Rename…", "the menu moves with the arrows");
    await page.keyboard.press("Enter");
    await typeName(page, "Renamed by keys");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Renamed by keys"]);

    await activate(page, "More actions for Renamed by keys");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    check((await focusedName(page)) === "Duplicate", "Duplicate is third");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Renamed by keys", "Renamed by keys copy"]);

    await activate(page, "More actions for Renamed by keys copy");
    await page.keyboard.press("End");
    check((await focusedName(page)) === "Delete", "End goes to Delete");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Renamed by keys"]);

    await activate(page, "Recycle bin (1)");
    await activate(page, "Restore");
    await cardsAre(page, ["Renamed by keys", "Renamed by keys copy"]);
    await page.keyboard.press("Escape");

    await activate(page, "More actions for Renamed by keys copy");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Renamed by keys"]);
    await activate(page, "Recycle bin (1)");
    await activate(page, "Delete for good");
    await activate(page, "Delete");
    await until(page, () => document.body.textContent.includes("The recycle bin is empty."));
    await page.keyboard.press("Escape");

    const folders = await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
      const names = [];
      for await (const handle of root.values()) names.push(handle.name);
      const bin = await root.getDirectoryHandle(".recycle");
      for await (const handle of bin.values()) names.push(`.recycle/${handle.name}`);
      return names.sort();
    });
    check(
      folders.length === 2 &&
        folders[0] === ".recycle" &&
        folders[1].startsWith("keyboard-project-"),
      `folders on storage: ${folders.join(", ")}`,
    );
    return `storage holds ${folders.join(", ")}`;
  },

  async "home: a project's cover is its picture, kept by a duplicate and redrawn after edits"({
    context,
  }) {
    const page = await openApp(context);
    await activate(page, "New project");
    await page.keyboard.type("Cover project");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    await until(page, () => window.renderlyActions?.isEnabled("text.add") === true);
    const folder = await page.evaluate(() => decodeURIComponent(location.hash.split("/").pop()));
    /** The project's meta file as stored, read straight from browser storage. */
    const metaOf = (name) =>
      page.evaluate(async (name) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
        const dir = await root.getDirectoryHandle(name);
        const file = await (await dir.getFileHandle("project.meta.json")).getFile();
        return JSON.parse(await file.text());
      }, name);
    check((await metaOf(folder)).cover === null, "a new project has no cover");

    // A text at the playhead: its cover is drawn a few seconds after the edit, in the editor.
    await page.evaluate(() => window.renderlyActions.run("text.add"));
    // (Polled from here: a check that returns a promise would pass at once.)
    const deadline = Date.now() + 30_000;
    let meta = await metaOf(folder);
    while (meta.cover !== "cache/cover.jpg") {
      check(Date.now() < deadline, `no cover 30 s after the edit: ${JSON.stringify(meta)}`);
      await page.waitForTimeout(250);
      meta = await metaOf(folder);
    }
    check(meta.duration > 0, "the meta file has the text's length");

    await activate(page, "Home");
    await cardsAre(page, ["Cover project"]);
    /** Each card's cover once decoded: its size, how many pixels are bright, and a checksum. */
    const covers = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll(".r-card")].map((card) => {
            const name = card.querySelector(".r-card__name").textContent;
            const img = card.querySelector(".r-card__cover img");
            if (!img || !img.complete || img.naturalWidth === 0) return [name, null];
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const context = canvas.getContext("2d");
            context.drawImage(img, 0, 0);
            const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let bright = 0;
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] + data[i + 1] + data[i + 2] > 600) bright++;
              sum = (sum * 31 + data[i] + data[i + 1] * 7 + data[i + 2] * 13) % 1_000_000_007;
            }
            return [
              name,
              { width: img.naturalWidth, height: img.naturalHeight, bright, sum, alt: img.alt },
            ];
          }),
        ),
      );
    const coversAre = (want) =>
      until(
        page,
        (want) =>
          [...document.querySelectorAll(".r-card")].every((card) => {
            const name = card.querySelector(".r-card__name").textContent;
            const img = card.querySelector(".r-card__cover img");
            const shown = img !== null && img.complete && img.naturalWidth > 0;
            return name in want && want[name] === shown;
          }) && document.querySelectorAll(".r-card").length === Object.keys(want).length,
        want,
      ).catch(async (error) => {
        // Say what the cards show and what storage holds: which of the two is behind.
        const cards = await page.evaluate(() =>
          [...document.querySelectorAll(".r-card")].map((card) => {
            const img = card.querySelector(".r-card__cover img");
            const name = card.querySelector(".r-card__name").textContent;
            return `${name}: ${img ? `picture ${img.naturalWidth} wide` : "no picture"}`;
          }),
        );
        const stored = await page.evaluate(async () => {
          const root = await (
            await navigator.storage.getDirectory()
          ).getDirectoryHandle("projects");
          const out = [];
          for await (const [name, dir] of root.entries()) {
            if (name.startsWith(".")) continue; // the recycle bin
            const meta = await (await dir.getFileHandle("project.meta.json")).getFile();
            const picture = await dir
              .getDirectoryHandle("cache")
              .then((cache) => cache.getFileHandle("cover.jpg"))
              .catch(() => null);
            out.push({ name, meta: JSON.parse(await meta.text()), picture: picture !== null });
          }
          return out;
        });
        throw new Error(
          `${error.message}; wanted ${JSON.stringify(want)}, cards: ${cards.join(", ")}; stored: ${JSON.stringify(stored)}`,
        );
      });
    /**
     * The covers once every wanted one can be read. The list may redraw a card between showing
     * its picture and reading it (a new picture not decoded yet), so read until all are there.
     */
    const coversWhen = async (want) => {
      const started = Date.now();
      for (;;) {
        await coversAre(want);
        const read = await covers();
        if (Object.entries(want).every(([name, shown]) => !shown || read[name] !== null))
          return read;
        if (Date.now() - started > 10_000)
          throw new Error(`covers could not be read: ${JSON.stringify(read)}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    const first = (await coversWhen({ "Cover project": true }))["Cover project"];
    check(first.width === 320 && first.height === 180, `cover ${first.width}×${first.height}`);
    check(first.alt === "", "the cover is decoration: the card's name says what it is");
    // "Your text" in white on black: some pixels are bright, most are not.
    check(
      first.bright > 50 && first.bright < 320 * 180 * 0.5,
      `${first.bright} bright pixels in the cover`,
    );

    await activate(page, "More actions for Cover project");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Cover project", "Cover project copy"]);
    const both = await coversWhen({ "Cover project": true, "Cover project copy": true });
    check(
      both["Cover project copy"].sum === first.sum,
      "the duplicate shows the same picture as the original",
    );

    // An edit and leaving the project redraw the cover: with the text deleted there is nothing
    // to show, and the card goes back to the plain fill. The original keeps its picture.
    await page.evaluate(() => delete window.renderlyActions);
    await activate(page, "More actions for Cover project copy");
    await page.keyboard.press("Enter"); // Open
    await until(page, () => window.renderlyActions?.isEnabled("timeline.selectAll") === true);
    await page.evaluate(() => window.renderlyActions.run("timeline.selectAll"));
    await until(page, () => window.renderlyActions.isEnabled("timeline.delete"));
    await page.evaluate(() => window.renderlyActions.run("timeline.delete"));
    await until(page, () => !window.renderlyActions.isEnabled("timeline.selectAll"));
    await activate(page, "Home");
    const after = await coversWhen({ "Cover project": true, "Cover project copy": false });
    check(after["Cover project"].sum === first.sum, "the original's cover is unchanged");
    return `cover 320×180 with ${first.bright} bright pixels; the duplicate's is identical; deleting the text cleared the copy's`;
  },

  async "home: find a project by name; restore one from a backup, undo it, refused while open elsewhere"({
    context,
  }) {
    const page = await openApp(context);
    for (const name of ["Holiday edit", "Wedding final", "Holiday B-roll"]) {
      await page.getByRole("button", { name: "New project" }).click();
      await typeName(page, name);
      await page.keyboard.press("Enter");
      await until(page, () => location.hash.startsWith("#/project/"));
      await page.getByRole("button", { name: "Home" }).click();
      await until(page, () => location.hash === "#/" || location.hash === "");
    }
    await cardsAre(page, ["Holiday edit", "Wedding final", "Holiday B-roll"]);

    // Search by keyboard: Tab reaches the field, typing filters at once, a miss says so.
    await tabTo(page, "Find a project");
    await page.keyboard.type("holiday");
    await cardsAre(page, ["Holiday edit", "Holiday B-roll"]);
    await page.keyboard.type(" roll");
    await cardsAre(page, ["Holiday B-roll"]);
    await page.keyboard.press("Control+A");
    await page.keyboard.type("nothing like it");
    await cardsAre(page, []);
    await until(page, () =>
      document.body.textContent.includes("No project is called anything like"),
    );
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await cardsAre(page, ["Holiday edit", "Wedding final", "Holiday B-roll"]);

    // A backup of "Wedding final" under another name, as autosave writes them.
    const folder = await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
      for await (const handle of root.values()) {
        if (handle.kind !== "directory" || !handle.name.startsWith("wedding-final")) continue;
        const text = await (await (await handle.getFileHandle("project.json")).getFile()).text();
        const project = JSON.parse(text);
        const backups = await handle.getDirectoryHandle("backups", { create: true });
        const file = await backups.getFileHandle("2026-01-02T03-04-05-006Z-r1.json", {
          create: true,
        });
        const writable = await file.createWritable();
        await writable.write(JSON.stringify({ ...project, name: "Wedding draft", revision: 1 }));
        await writable.close();
        return handle.name;
      }
      return null;
    });
    check(folder !== null, "no folder for Wedding final");
    const backupNames = () =>
      page.evaluate(async (folder) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
        const backups = await (await root.getDirectoryHandle(folder)).getDirectoryHandle("backups");
        const names = [];
        for await (const handle of backups.values()) names.push(handle.name);
        return names.sort();
      }, folder);
    const before = await backupNames();

    // Restore it from the card's menu, by keyboard: the card takes the backup's name.
    await activate(page, "More actions for Wedding final");
    await page.keyboard.press("End"); // Delete
    await page.keyboard.press("ArrowUp"); // Save as one file…
    await page.keyboard.press("ArrowUp"); // Restore from a backup…
    check((await focusedName(page)) === "Restore from a backup…", "the menu has the restore item");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Restore Wedding final from a backup" });
    await dialog.waitFor({ timeout: 5000 });
    await until(page, () => document.querySelectorAll("dialog[open] [data-backup]").length > 0);
    await tabTo(page, "Restore the backup from");
    await page.keyboard.press("Enter");
    await cardsAre(page, ["Holiday edit", "Wedding draft", "Holiday B-roll"]);
    // The version it replaced is kept as a new backup, so the restore can be undone.
    const after = await backupNames();
    const added = after.filter((name) => !before.includes(name));
    check(added.length === 1, `backups added by the restore: ${JSON.stringify(added)}`);
    const kept = await page.evaluate(
      async ({ folder, name }) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("projects");
        const backups = await (await root.getDirectoryHandle(folder)).getDirectoryHandle("backups");
        return JSON.parse(await (await (await backups.getFileHandle(name)).getFile()).text()).name;
      },
      { folder, name: added[0] },
    );
    check(kept === "Wedding final", `the kept backup is "${kept}"`);
    await page.getByRole("button", { name: "More actions for Wedding draft" }).click();
    await page.getByRole("menuitem", { name: "Restore from a backup…" }).click();
    await until(page, () => document.querySelectorAll("dialog[open] [data-backup]").length >= 2);
    // Newest first: the kept version is at the top.
    await page.locator("dialog[open] [data-backup]").first().getByRole("button").click();
    await cardsAre(page, ["Holiday edit", "Wedding final", "Holiday B-roll"]);

    // Open in another tab: refused, nothing changed.
    const other = await context.newPage();
    await other.goto(`${BASE}/#/project/browser/${folder}`);
    await other.waitForFunction(() => document.title.startsWith("Wedding final"), null, {
      timeout: 20_000,
    });
    const settled = await backupNames();
    await page.getByRole("button", { name: "More actions for Wedding final" }).click();
    await page.getByRole("menuitem", { name: "Restore from a backup…" }).click();
    await until(page, () => document.querySelectorAll("dialog[open] [data-backup]").length >= 2);
    await page.locator("dialog[open] [data-backup]").last().getByRole("button").click();
    await until(page, () => document.body.textContent.includes("open in another tab"));
    await cardsAre(page, ["Holiday edit", "Wedding final", "Holiday B-roll"]);
    check(
      JSON.stringify(await backupNames()) === JSON.stringify(settled),
      "a refused restore wrote a backup",
    );
    await other.close();
    return `search filtered 3 projects to 2, 1 and 0 (with its message) by keyboard; a backup restored by keyboard, its replaced version kept (${added[0]}) and restored back; refused while another tab had the project open`;
  },

  async "editor: panel sizes survive a reload"({ context }) {
    const page = await openApp(context);
    await activate(page, "New project");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    // The route changes before the project has opened; the panels appear once it has.
    await until(page, () => document.querySelector('section[aria-label="Library"]') !== null);
    const sizes = () =>
      page.evaluate(() => {
        const width = (label) =>
          Math.round(
            document.querySelector(`section[aria-label="${label}"]`).getBoundingClientRect().width,
          );
        const height = (label) =>
          Math.round(
            document.querySelector(`section[aria-label="${label}"]`).getBoundingClientRect().height,
          );
        return {
          library: width("Library"),
          inspector: width("Inspector"),
          timeline: height("Timeline"),
        };
      });
    const before = await sizes();
    await tabTo(page, "Resize the library");
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
    await tabTo(page, "Resize the inspector");
    await page.keyboard.press("Shift+ArrowLeft"); // inverted: left grows the inspector
    await tabTo(page, "Resize the timeline");
    await page.keyboard.press("ArrowUp"); // inverted: up grows the timeline
    await page.keyboard.press("ArrowUp");
    const after = await sizes();
    check(after.library === before.library + 64, `library ${before.library} → ${after.library}`);
    check(
      after.inspector === before.inspector + 64,
      `inspector ${before.inspector} → ${after.inspector}`,
    );
    check(
      after.timeline === before.timeline + 32,
      `timeline ${before.timeline} → ${after.timeline}`,
    );
    await page.reload();
    await page.waitForFunction(() => window.appReadyAt !== undefined);
    await until(page, () => document.querySelector('section[aria-label="Library"]') !== null);
    const reloaded = await sizes();
    check(
      JSON.stringify(reloaded) === JSON.stringify(after),
      `after reload ${JSON.stringify(reloaded)}, expected ${JSON.stringify(after)}`,
    );
    return `library ${before.library}→${after.library}, inspector ${before.inspector}→${after.inspector}, timeline ${before.timeline}→${after.timeline} px, kept after reload`;
  },

  async "every control is reachable by keyboard"({ context }) {
    const page = await openApp(context);
    await activate(page, "New project");
    await page.keyboard.press("Enter");
    await until(page, () => location.hash.startsWith("#/project/"));
    await until(page, () => document.querySelector("#project-name") !== null);
    const editor = await unreached(page);
    check(editor.length === 0, `not reachable in the editor: ${editor.join(", ")}`);
    const editorCount = (await tabbables(page)).length;
    // From wherever the walk ended, Home may be a whole round of the editor's controls away.
    await activate(page, "Home", editorCount + 10);
    await until(page, () => document.querySelector(".r-card") !== null);
    const home = await unreached(page);
    check(home.length === 0, `not reachable on home: ${home.join(", ")}`);
    const homeCount = (await tabbables(page)).length;
    // An open dialog makes the page behind it inert: Tab moves between the dialog's controls and
    // the browser's own interface (focus on <body>), never to the page behind.
    await activate(page, "New project");
    const outside = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const el = document.activeElement;
        return !el || el === document.body || el.closest("dialog")
          ? null
          : el.outerHTML.slice(0, 60);
      });
      if (where) outside.push(where);
    }
    check(outside.length === 0, `focus left the dialog: ${outside.join(", ")}`);
    await page.keyboard.press("Escape");
    return `${homeCount} controls on home, ${editorCount} in the editor, all reached with Tab`;
  },

  async "an unsupported browser gets a clear message"({ context }) {
    // Without cross-origin isolation there is no shared memory: the probe must say so.
    await context.route("**/*", async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers() };
      delete headers["cross-origin-opener-policy"];
      delete headers["cross-origin-embedder-policy"];
      await route.fulfill({ response, headers });
    });
    const page = await openApp(context);
    const text = await page.evaluate(() => document.body.innerText);
    await context.unrouteAll({ behavior: "ignoreErrors" }); // no request left mid-route at close
    check(text.includes("Renderly cannot run in this browser"), "the message is shown");
    check(text.includes("Shared memory"), "it names what is missing");
    return text.split("\n").find((line) => line.startsWith("Shared memory"));
  },
};

async function main() {
  log(`starting dev server; browser: ${channel}`);
  const server = await startServer();
  const browser = await chromium.launch({ channel, headless: true });
  let failed = 0;
  try {
    for (const [name, run] of Object.entries(scenarios)) {
      if (only && !name.includes(only)) continue;
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const started = Date.now();
      try {
        const detail = await run({ context });
        log(`PASS ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
      } catch (error) {
        failed++;
        log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await stop(server);
  }
  log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
