// Everything CI checks, run locally before a push, in CI's order, under conditions that catch what
// a fast, warm machine hides:
// - a cold Vite cache (CI always starts cold; dependency discovery at run time reloads pages);
// - the timeline and viewer suite again as on a slow machine: every decoder seek slowed down and
//   the engine's first load held back (races that only open when those are slow, as with software
//   decoding and rendering on CI);
// - optionally several runs, so a check that fails one time in three is seen before merging.
//
//   pnpm verify                     all checks once, browser suites in Chrome (as CI)
//   pnpm verify --repeat 3          browser suites three times (the first from a cold cache)
//   pnpm verify --browser msedge    browser suites in Edge
//   pnpm verify --slow-seek 1500    slow seeks by 1500 ms (default 800; 0 skips that pass)
//   pnpm verify --from timeline     start at the first step whose name contains "timeline"
//   pnpm verify --changed           only the suites this branch's changes can affect (against
//                                   origin/main, uncommitted and new files included); the static
//                                   checks, unit tests and build always run
//   pnpm verify --changed main      the same against another base
//   pnpm verify --changed --list    what would run and what would be skipped, without running
//
// --changed is for everyday pushes. The full run stays the rule before merging a batch and for
// engine, media, sound or core changes (which --changed turns into the full run anyway).
//
// Exits 1 if anything failed; the summary lists every step with its time.

import { execSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { selectSuites } from "./verify-select.mjs";

const root = join(import.meta.dirname, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const repeat = Math.max(1, Number(arg("repeat", "1")));
const browser = arg("browser", "chrome");
// 800 ms: slower than CI's software decoding, which 300 ms was not (a fixed 500 ms wait in a check
// passed locally at 300 ms and failed on CI).
const slowSeek = Number(arg("slow-seek", "800"));
// 3 s: the engine's first load held back, as with software rendering on CI. A check that pressed
// a key before the engine was up passed locally and failed on CI (2026-11-27).
const slowStart = Number(arg("slow-start", "3000"));
const from = arg("from", null);
const changedAt = process.argv.indexOf("--changed");
const changedBase =
  changedAt < 0
    ? null
    : process.argv[changedAt + 1] && !process.argv[changedAt + 1].startsWith("--")
      ? process.argv[changedAt + 1]
      : "origin/main";

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

/** Vite's dependency caches: removed so the browser suites start the way CI does. */
const VITE_CACHES = ["apps/editor/node_modules/.vite", "apps/spike/node_modules/.vite"];

function coldCache() {
  for (const dir of VITE_CACHES) rmSync(join(root, dir), { recursive: true, force: true });
}

function run(command) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, { cwd: root, shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const keep = (chunk) => {
      output += chunk;
      process.stdout.write(chunk);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("close", (code) => resolve({ ok: code === 0, ms: Date.now() - started, output }));
  });
}

const steps = [
  { name: "typecheck", command: "pnpm typecheck" },
  { name: "lint", command: "pnpm lint" },
  { name: "format", command: "pnpm format:check" },
  { name: "tokens", command: "pnpm check:tokens" },
  { name: "icons", command: "pnpm check:icons" },
  { name: "unit tests", command: "pnpm test" },
];
for (let i = 1; i <= repeat; i++) {
  const pass = repeat > 1 ? ` (run ${i} of ${repeat})` : "";
  const cold = i === 1;
  steps.push(
    {
      suite: "storage",
      name: `storage${pass}`,
      command: `pnpm test:storage --browser ${browser}`,
      cold,
    },
    { suite: "editor", name: `editor${pass}`, command: `pnpm test:editor --browser ${browser}` },
    { suite: "media", name: `media${pass}`, command: `pnpm test:media --browser ${browser}` },
    {
      suite: "timeline",
      name: `timeline${pass}`,
      command: `pnpm test:timeline --browser ${browser}`,
    },
    { suite: "golden", name: `golden${pass}`, command: `pnpm test:golden --browser ${browser}` },
    { suite: "export", name: `export${pass}`, command: `pnpm test:export --browser ${browser}` },
    // Accessibility, tour, HUD, error screen, the M2 exit, and offline from a production build.
    { suite: "app", name: `app${pass}`, command: `pnpm test:app --browser ${browser}` },
    // The text engine against the browser's own text, its layout speed and glyph animation (S4.1).
    { suite: "text", name: `text${pass}`, command: `pnpm test:text --browser ${browser}` },
    // GPU resets: real graphics-process crashes and lost contexts at random moments (0021).
    { suite: "gpu", name: `gpu${pass}`, command: `pnpm test:gpu --browser ${browser}` },
    // Speech models (consent, download, removal) and, with the fetched models, transcription (S4.7).
    { suite: "ai", name: `ai${pass}`, command: `pnpm test:ai --browser ${browser}` },
    // The production build under its own _headers: no policy violation, updates, problem reports (R.6).
    {
      suite: "release",
      name: `release${pass}`,
      command: `pnpm test:release --browser ${browser}`,
    },
    // The M4 exit needs a 64-bit browser (large-v3 turbo); it skips in a 32-bit one.
    ...(browser === "msedge"
      ? []
      : [
          {
            suite: "m4",
            name: `M4 exit in Edge${pass}`,
            command: `pnpm test:ai --browser msedge --only "M4 exit"`,
          },
          // So do exports split over several workers.
          {
            suite: "export",
            name: `export, several workers in Edge${pass}`,
            command: `pnpm test:export --browser msedge --only "parallel:"`,
          },
        ]),
  );
  if (slowSeek > 0)
    steps.push({
      suite: "slow",
      name: `timeline, slow machine${pass}`,
      command: `pnpm test:timeline --browser ${browser} --slow-seek ${slowSeek} --slow-start ${slowStart}`,
    });
}
// CI renders the goldens on a software GPU (SwiftShader), which rounds differently: once more
// that way (S2.6's grain passed here on the GPU and failed in CI).
steps.push({
  suite: "golden-sw",
  name: "golden, software GPU",
  command: `pnpm test:golden --browser ${browser} --software`,
});
// CI's runner has no hardware video: its software codecs shift colours and run slower (the M2
// export checks passed here and failed there). Export once more that way.
steps.push({
  suite: "export-sw",
  name: "export, software video",
  command: `pnpm test:export --browser ${browser} --software`,
});
if (browser !== "msedge")
  steps.push({
    suite: "export-sw",
    name: "export, several workers in Edge, software video",
    command: `pnpm test:export --browser msedge --software --only "parallel:"`,
  });
// CI runs the accessibility check on a software GPU, where every focus-ring screenshot waits
// for the viewer's frame (the M3 batch's hover previews made one wait over 30 s there).
steps.push({
  suite: "a11y-sw",
  name: "accessibility, software GPU",
  command: `pnpm test:app --browser ${browser} --software --only accessibility`,
});
// CI compares text with the browser's on a software GPU: once more that way.
steps.push({
  suite: "text-sw",
  name: "text, software GPU",
  command: `pnpm test:text --browser ${browser} --software`,
});
steps.push({ name: "build", command: "pnpm build" });

// --changed: keep the steps without a suite (static checks, unit tests, build) and the suites the
// changed files choose; say which file chose each and what is skipped.
const skipped = [];
if (changedBase) {
  const git = (command) => execSync(`git ${command}`, { cwd: root, encoding: "utf8" });
  const base = git(`merge-base HEAD ${changedBase}`).trim();
  const lines = (text) => text.split(/\r?\n/).filter(Boolean);
  const files = [
    ...new Set([
      ...lines(git(`diff --name-only ${base}`)),
      ...lines(git("ls-files --others --exclude-standard")),
    ]),
  ];
  const { suites, reasons, unknown } = selectSuites(files);
  log(`--changed against ${changedBase}: ${files.length} files changed`);
  for (const suite of suites) log(`  ${suite.padEnd(10)} because of ${reasons[suite]}`);
  if (unknown.length > 0)
    log(`  no rule for ${unknown.join(", ")}: everything runs (add a rule in verify-select.mjs)`);
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.suite && !suites.includes(step.suite)) {
      skipped.unshift(step);
      steps.splice(i, 1);
    }
  }
  // The cold Vite cache belongs to the first browser step that still runs.
  const firstBrowser = steps.find((step) => step.command.includes("test:"));
  if (firstBrowser) firstBrowser.cold = true;
}

const start = from ? steps.findIndex((step) => step.name.includes(from)) : 0;
if (start < 0) throw new Error(`No step matches "${from}"`);

// --list: the plan only.
if (process.argv.includes("--list")) {
  for (const step of steps.slice(start)) console.log(`  run   ${step.name}`);
  for (const step of skipped) console.log(`  skip  ${step.name} (not affected)`);
  process.exit(0);
}

// The browser suites start their own dev servers on these ports; one left over from an earlier,
// interrupted run would make them fail. Say so up front.
const TEST_PORTS = [5181, 5182, 5183, 5184, 5186, 5188, 5198];
const busy = [];
for (const port of TEST_PORTS)
  if (
    await fetch(`http://localhost:${port}/`).then(
      () => true,
      () => false,
    )
  )
    busy.push(port);
if (busy.length > 0 && steps.slice(start).some((step) => step.command.includes("test:"))) {
  console.error(
    `Ports ${busy.join(", ")} are in use, probably by dev servers left from an earlier run. Stop them first.`,
  );
  process.exit(1);
}

const results = [];
for (const step of steps.slice(start)) {
  log(`▶ ${step.name}`);
  // The first browser pass starts from a cold cache, the way CI does; so does a --from start.
  if (step.cold || (from && step === steps[start] && step.command.includes("test:"))) coldCache();
  const result = await run(step.command);
  results.push({ ...step, ...result });
  log(`${result.ok ? "✔" : "✘"} ${step.name} (${(result.ms / 1000).toFixed(1)} s)`);
}

console.log("\nSummary");
for (const r of results)
  console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(36)} ${(r.ms / 1000).toFixed(1)} s`);
for (const step of skipped) console.log(`  skip  ${step.name.padEnd(36)} (not affected)`);
const failed = results.filter((r) => !r.ok);
const scope = changedBase
  ? ` (--changed: ${skipped.length} unaffected steps skipped; run the full verify before merging a batch)`
  : "";
console.log(
  failed.length === 0
    ? `\nAll ${results.length} steps passed. Safe to push${scope}.`
    : `\n${failed.length} of ${results.length} steps failed: ${failed.map((r) => r.name).join(", ")}. Do not push.`,
);
process.exit(failed.length === 0 ? 0 : 1);
