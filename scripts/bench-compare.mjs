// Compares a `pnpm bench` results file with a stored baseline and the spec §6.4 targets (R.2),
// for the nightly benchmark on the fixed machine (.github/workflows/bench.yml).
//
//   node scripts/bench-compare.mjs --results bench-results/nightly.json
//        [--baseline scripts/bench-baseline.json] [--report bench-results/report.md]
//        [--update-baseline]
//
// A run fails (exit code 1) when a target is missed, a scenario errored, or a measure is clearly
// worse than the baseline: beyond its tolerance, which is the larger of a share of the baseline
// and a fixed amount (so a measure near zero does not alert on noise). The report is Markdown:
// the targets, then every tracked measure against the baseline. --update-baseline writes the
// run's measures as the new baseline (after a change that moves a number on purpose).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The measures tracked against the baseline: where each is in the results, which way is better,
 * and how much worse it may get before it counts as a regression (`share` of the baseline, or
 * `amount` in its own unit, whichever is larger). Tolerances come from the run-to-run spread seen
 * on the reference machine (MEMORY.md log): seeks and starts vary by tens of milliseconds, frame
 * rates by a fraction of a frame.
 */
export const MEASURES = [
  {
    key: "decode.openMs",
    label: "Open a 6 GB file",
    unit: "ms",
    better: "lower",
    share: 0.5,
    amount: 50,
  },
  {
    key: "decode.mainHeapMB",
    label: "Main heap after import",
    unit: "MB",
    better: "lower",
    share: 0.25,
    amount: 4,
  },
  {
    key: "decode.seekMedianMs",
    label: "Exact seek, median",
    unit: "ms",
    better: "lower",
    share: 0.15,
    amount: 10,
  },
  {
    key: "play4k.fpsMin",
    label: "4K60 playback, lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "play4k.droppedPercent",
    label: "4K60 playback, dropped",
    unit: "%",
    better: "lower",
    share: 0,
    amount: 0.05,
  },
  {
    key: "layers.threeLayers1080p.fpsMin",
    label: "Three 1080p layers, lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "effects.fpsMin",
    label: "Three 1080p layers with effects, lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "effects.stackP95Ms",
    label: "Effect stack per frame (1080p), 95th percentile",
    unit: "ms",
    better: "lower",
    share: 0.3,
    amount: 0.3,
  },
  {
    key: "manyLayers.fpsMin",
    label: "300 sticker and text layers (1080p60), lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "manyLayers.droppedPercent",
    label: "300 sticker and text layers (1080p60), dropped",
    unit: "%",
    better: "lower",
    share: 0,
    amount: 0.5,
  },
  {
    key: "prerender.effects.cached.fpsMin",
    label: "Rendered ranges (4K60), lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "shapeLayers.fpsMin",
    label: "300 animated shape layers (1080p60), lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "prerender.effects.cached.droppedPercent",
    label: "Rendered ranges (4K60), dropped",
    unit: "%",
    better: "lower",
    share: 0,
    amount: 0.5,
  },
  {
    key: "shapeLayers.droppedPercent",
    label: "300 animated shape layers (1080p60), dropped",
    unit: "%",
    better: "lower",
    share: 0,
    amount: 0.5,
  },
  {
    key: "scopes.gpuMeanMs",
    label: "Four scopes per frame (4K60), GPU mean",
    unit: "ms",
    better: "lower",
    share: 0.3,
    amount: 0.3,
  },
  {
    key: "scrub.updatesPerSecond",
    label: "Scrub picture updates",
    unit: "/s",
    better: "higher",
    share: 0.1,
    amount: 2,
  },
  {
    key: "scrub.maxUiFrameMs",
    label: "Scrub, worst UI frame",
    unit: "ms",
    better: "lower",
    share: 0.5,
    amount: 8,
  },
  {
    key: "proxies.scrubProxy.updatesPerSecond",
    label: "Proxied 4K scrub picture updates",
    unit: "/s",
    better: "higher",
    share: 0.1,
    amount: 6,
  },
  {
    key: "graded.fpsMin",
    label: "Colour 4K60, lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "text.fpsMin",
    label: "Text over 4K60, lowest fps",
    unit: "fps",
    better: "higher",
    share: 0,
    amount: 1,
  },
  {
    key: "export.timesRealTime",
    label: "Export 1080p30",
    unit: "× real time",
    better: "higher",
    share: 0.2,
    amount: 0,
  },
  {
    key: "waveform.firstMs",
    label: "Waveform first part",
    unit: "ms",
    better: "lower",
    share: 0.5,
    amount: 50,
  },
  {
    key: "mix.timesRealTime",
    label: "One-hour mix export",
    unit: "× real time",
    better: "higher",
    share: 0.2,
    amount: 0,
  },
  {
    key: "coldStart.readyMs",
    label: "Cold start (engine page)",
    unit: "ms",
    better: "lower",
    share: 0.5,
    amount: 100,
  },
];

/** The value at a dotted path, or null when it is missing or not a finite number. */
export function valueAt(results, key) {
  let value = results;
  for (const part of key.split(".")) value = value?.[part];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The tracked measures of a results file: { key: value } (missing measures left out). */
export function measuresOf(report) {
  const out = {};
  for (const m of MEASURES) {
    const value = valueAt(report.results ?? {}, m.key);
    if (value !== null) out[m.key] = value;
  }
  return out;
}

/**
 * Each tracked measure against the baseline: `regressed` when it is worse by more than its
 * tolerance; `improved` when better by as much. Measures missing on either side are `new` or
 * `missing` (a missing measure is not a regression by itself: its scenario's error fails the run).
 */
export function compareToBaseline(measures, baseline) {
  return MEASURES.map((m) => {
    const value = measures[m.key] ?? null;
    const base = baseline?.measures?.[m.key] ?? null;
    if (value === null) return { ...m, value, base, status: "missing" };
    if (base === null) return { ...m, value, base, status: "new" };
    const tolerance = Math.max(Math.abs(base) * m.share, m.amount);
    const worse = m.better === "lower" ? value - base : base - value;
    const status = worse > tolerance ? "regressed" : -worse > tolerance ? "improved" : "same";
    return { ...m, value, base, tolerance, status };
  });
}

/** Scenarios that ended with an error instead of results. */
export function failedScenarios(report) {
  return Object.entries(report.results ?? {})
    .filter(([, r]) => r && typeof r === "object" && "error" in r && Object.keys(r).length === 1)
    .map(([name, r]) => ({ name, error: String(r.error) }));
}

/** The verdict of a run: what failed, and whether the run as a whole passes. */
export function verdict(report, baseline) {
  const targets = Array.isArray(report.targets) ? report.targets : [];
  const missed = targets.filter((t) => t.pass === false);
  const errors = failedScenarios(report);
  if (!Array.isArray(report.targets))
    errors.push({ name: "targets", error: report.targets?.error ?? "no targets compared" });
  const rows = compareToBaseline(measuresOf(report), baseline);
  const regressed = rows.filter((r) => r.status === "regressed");
  return {
    ok: missed.length === 0 && errors.length === 0 && regressed.length === 0,
    missed,
    errors,
    regressed,
    rows,
    targets,
  };
}

const fmt = (v) =>
  v === null || v === undefined ? "–" : Math.abs(v) >= 100 ? v.toFixed(0) : String(+v.toFixed(3));

/** The run as Markdown: a summary line, the targets, the measures against the baseline. */
export function renderReport(report, baseline, v = verdict(report, baseline)) {
  const lines = [];
  const where = [
    report.commit && `commit ${report.commit}`,
    report.browser,
    report.environment?.gpu,
  ]
    .filter(Boolean)
    .join(", ");
  lines.push(`# Benchmark ${v.ok ? "passed" : "FAILED"}`, "");
  lines.push(`${report.date ?? ""} — ${where}`, "");
  if (baseline?.commit)
    lines.push(`Baseline: commit ${baseline.commit} (${baseline.date ?? "no date"}).`, "");
  else lines.push("No baseline yet: every measure is new.", "");
  if (report.quick) lines.push("Quick run (--quick): shortened, not a recorded result.", "");
  const problems = [
    ...v.errors.map((e) => `- Scenario **${e.name}** failed: ${e.error}`),
    ...v.missed.map((t) => `- Target missed: **${t.measure}** (${t.target}): ${t.value}`),
    ...v.regressed.map(
      (r) =>
        `- Regression: **${r.label}** ${fmt(r.value)} ${r.unit} against ${fmt(r.base)} (allowed ${fmt(r.tolerance)})`,
    ),
  ];
  if (problems.length) lines.push("## Problems", "", ...problems, "");
  lines.push("## Spec §6.4 targets", "", "| | Measure | Target | Result |", "|---|---|---|---|");
  for (const t of v.targets) {
    const mark = t.pass === null ? "n/a" : t.pass ? "pass" : "**FAIL**";
    lines.push(
      `| ${mark} | ${t.measure} | ${t.target} | ${String(t.value ?? t.note ?? "").replace(/\|/g, "/")} |`,
    );
  }
  lines.push(
    "",
    "## Against the baseline",
    "",
    "| | Measure | Now | Baseline | Change |",
    "|---|---|---|---|---|",
  );
  for (const r of v.rows) {
    const mark = {
      regressed: "**WORSE**",
      improved: "better",
      same: "",
      new: "new",
      missing: "not run",
    }[r.status];
    const change =
      r.value !== null && r.base !== null && r.base !== 0
        ? `${r.value >= r.base ? "+" : ""}${(((r.value - r.base) / Math.abs(r.base)) * 100).toFixed(1)}%`
        : "";
    lines.push(`| ${mark} | ${r.label} | ${fmt(r.value)} ${r.unit} | ${fmt(r.base)} | ${change} |`);
  }
  return lines.join("\n") + "\n";
}

/** A baseline made from a run: its measures, commit and date. */
export function baselineFrom(report) {
  return {
    commit: report.commit ?? null,
    date: report.date ?? null,
    gpu: report.environment?.gpu ?? null,
    browser: report.browser ?? null,
    measures: measuresOf(report),
  };
}

async function main() {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const resultsPath = arg("results", null);
  if (!resultsPath) throw new Error("--results <file> is required");
  const baselinePath = arg("baseline", join(root, "scripts", "bench-baseline.json"));
  const reportPath = arg("report", null);
  const report = JSON.parse(readFileSync(resultsPath, "utf8"));
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : null;
  if (process.argv.includes("--update-baseline")) {
    writeFileSync(baselinePath, JSON.stringify(baselineFrom(report), null, 2) + "\n");
    console.log(`wrote ${baselinePath}`);
    return;
  }
  const v = verdict(report, baseline);
  const markdown = renderReport(report, baseline, v);
  if (reportPath) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, markdown);
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, { flag: "a" });
  console.log(markdown);
  if (!v.ok) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(2);
  });
}
