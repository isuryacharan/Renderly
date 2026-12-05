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
//
// Exits 1 if anything failed; the summary lists every step with its time.

import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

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
    { name: `storage${pass}`, command: `pnpm test:storage --browser ${browser}`, cold },
    { name: `editor${pass}`, command: `pnpm test:editor --browser ${browser}` },
    { name: `media${pass}`, command: `pnpm test:media --browser ${browser}` },
    { name: `timeline${pass}`, command: `pnpm test:timeline --browser ${browser}` },
    { name: `golden${pass}`, command: `pnpm test:golden --browser ${browser}` },
    { name: `export${pass}`, command: `pnpm test:export --browser ${browser}` },
    // Accessibility, tour, HUD, error screen, the M2 exit, and offline from a production build.
    { name: `app${pass}`, command: `pnpm test:app --browser ${browser}` },
    // The text engine against the browser's own text, its layout speed and glyph animation (S4.1).
    { name: `text${pass}`, command: `pnpm test:text --browser ${browser}` },
    // GPU resets: real graphics-process crashes and lost contexts at random moments (0021).
    { name: `gpu${pass}`, command: `pnpm test:gpu --browser ${browser}` },
    // Speech models (consent, download, removal) and, with the fetched models, transcription (S4.7).
    { name: `ai${pass}`, command: `pnpm test:ai --browser ${browser}` },
    // The M4 exit needs a 64-bit browser (large-v3 turbo); it skips in a 32-bit one.
    ...(browser === "msedge"
      ? []
      : [
          {
            name: `M4 exit in Edge${pass}`,
            command: `pnpm test:ai --browser msedge --only "M4 exit"`,
          },
        ]),
  );
  if (slowSeek > 0)
    steps.push({
      name: `timeline, slow machine${pass}`,
      command: `pnpm test:timeline --browser ${browser} --slow-seek ${slowSeek} --slow-start ${slowStart}`,
    });
}
// CI renders the goldens on a software GPU (SwiftShader), which rounds differently: once more
// that way (S2.6's grain passed here on the GPU and failed in CI).
steps.push({
  name: "golden, software GPU",
  command: `pnpm test:golden --browser ${browser} --software`,
});
// CI's runner has no hardware video: its software codecs shift colours and run slower (the M2
// export checks passed here and failed there). Export once more that way.
steps.push({
  name: "export, software video",
  command: `pnpm test:export --browser ${browser} --software`,
});
// CI runs the accessibility check on a software GPU, where every focus-ring screenshot waits
// for the viewer's frame (the M3 batch's hover previews made one wait over 30 s there).
steps.push({
  name: "accessibility, software GPU",
  command: `pnpm test:app --browser ${browser} --software --only accessibility`,
});
// CI compares text with the browser's on a software GPU: once more that way.
steps.push({
  name: "text, software GPU",
  command: `pnpm test:text --browser ${browser} --software`,
});
steps.push({ name: "build", command: "pnpm build" });

const start = from ? steps.findIndex((step) => step.name.includes(from)) : 0;
if (start < 0) throw new Error(`No step matches "${from}"`);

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
const failed = results.filter((r) => !r.ok);
console.log(
  failed.length === 0
    ? `\nAll ${results.length} steps passed. Safe to push.`
    : `\n${failed.length} of ${results.length} steps failed: ${failed.map((r) => r.name).join(", ")}. Do not push.`,
);
process.exit(failed.length === 0 ? 0 : 1);
