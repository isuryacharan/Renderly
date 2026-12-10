// The launch-content review (R.5): every item of the app's own packs (packs/builtin and
// packs/scripted) through the registry's browser checks on this machine's GPU: compile errors,
// determinism (frame N cold equals frame N after playing from 0), a transition's ends, and the time
// it adds to a 1920 × 1080 frame (each run is the page's own timing, a median of 20 frames; the
// table gives the median and the best of the runs, since other work on the GPU only adds time).
// Prints a Markdown table and writes the numbers as JSON for docs/release/launch-content.md.
//
//   PORT=5904 node scripts/review-builtin-items.mjs [--runs 5] [--only liquid-ink,pixel-sort]
//     [--browser msedge] [--out review.json]

import { register } from "node:module";
import { writeFileSync } from "node:fs";

register("../packages/cli/bin/ts-hooks.mjs", import.meta.url);
const { openPreviews } = await import("../packages/cli/src/previews.ts");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const RUNS = Number(arg("runs", "3"));
const ONLY = arg("only", "").split(",").filter(Boolean);
const BUDGET_MS = 4;

const session = await openPreviews({
  channel: arg("browser", "msedge"),
  port: Number(process.env.PORT ?? 5186),
  log: (line) => console.error(line),
});
const rows = [];
try {
  const keys = (await session.keys()).filter(
    (k) =>
      k.startsWith("builtin.") && (ONLY.length === 0 || ONLY.some((o) => k.includes(`/${o}@`))),
  );
  for (const key of keys) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await session.check(key, true));
    const first = runs[0];
    const times = runs
      .map((r) => (r.frameTime && "ms" in r.frameTime ? r.frameTime.ms : null))
      .filter((ms) => ms !== null)
      .sort((a, b) => a - b);
    const ms = times.length > 0 ? times[Math.floor(times.length / 2)] : null;
    const row = {
      key,
      kind: first.kind,
      errors: [...new Set(runs.flatMap((r) => r.errors))],
      deterministic: first.determinism ? runs.every((r) => r.determinism?.identical) : null,
      endpoints: first.endpoints,
      ms,
      bestMs: times.length > 0 ? times[0] : null,
      runsMs: times,
      skipped: first.frameTime && "skipped" in first.frameTime ? first.frameTime.skipped : null,
    };
    rows.push(row);
    console.error(
      `${key}: ${ms === null ? "not timed" : `${ms.toFixed(2)} ms (runs ${times.map((t) => t.toFixed(2)).join(", ")})`}, deterministic ${row.deterministic}, ends ${JSON.stringify(row.endpoints)}${row.errors.length ? `, errors ${row.errors.join("; ")}` : ""}`,
    );
  }
  const errors = session.pageErrors();
  if (errors.length > 0) console.error(`page errors: ${errors.join("; ")}`);
} finally {
  await session.close();
}

const out = arg("out", null);
if (out) writeFileSync(out, JSON.stringify(rows, null, 2));
console.log("| Item | Kind | 1080p ms, median | best | Determinism | Ends (0, 1) |");
console.log("|---|---|---|---|---|---|");
for (const r of rows)
  console.log(
    `| ${r.key} | ${r.kind} | ${r.ms === null ? "—" : `${r.ms.toFixed(2)}${r.ms > BUDGET_MS ? " (over)" : ""}`} | ${r.bestMs === null ? "—" : r.bestMs.toFixed(2)} | ${r.deterministic === null ? "—" : r.deterministic ? "pass" : "FAIL"} | ${r.endpoints ? `${r.endpoints.start}, ${r.endpoints.end}` : "—"} |`,
  );
const failed = rows.filter(
  (r) =>
    r.errors.length > 0 ||
    r.deterministic === false ||
    (r.ms ?? 0) > BUDGET_MS ||
    (r.endpoints && (r.endpoints.start > 1 || r.endpoints.end > 1)),
);
console.error(failed.length ? `${failed.length} item(s) need work` : "every item passes");
process.exitCode = failed.length ? 1 : 0;
