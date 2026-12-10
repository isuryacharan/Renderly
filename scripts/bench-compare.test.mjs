import { describe, expect, it } from "vitest";
import {
  MEASURES,
  baselineFrom,
  compareToBaseline,
  measuresOf,
  renderReport,
  verdict,
} from "./bench-compare.mjs";

const run = (results, targets = [{ measure: "A", target: "< 1", value: "0.5", pass: true }]) => ({
  date: "2026-12-10T03:00:00.000Z",
  commit: "abc1234",
  browser: "msedge",
  environment: { gpu: "Test GPU" },
  results,
  targets,
});

const good = {
  decode: { openMs: 40, mainHeapMB: 9, seekMedianMs: 108 },
  play4k: { fpsMin: 59.6, droppedPercent: 0 },
  scrub: { updatesPerSecond: 40, maxUiFrameMs: 6.2 },
  export: { timesRealTime: 16 },
  coldStart: { readyMs: 170 },
};

describe("bench-compare", () => {
  it("reads the tracked measures by path and leaves out missing ones", () => {
    const m = measuresOf(run(good));
    expect(m["decode.seekMedianMs"]).toBe(108);
    expect(m["play4k.fpsMin"]).toBe(59.6);
    expect("graded.fpsMin" in m).toBe(false);
  });

  it("passes a run equal to its baseline", () => {
    const report = run(good);
    const v = verdict(report, baselineFrom(report));
    expect(v.ok).toBe(true);
    expect(v.rows.filter((r) => r.status === "same").length).toBe(
      Object.keys(measuresOf(report)).length,
    );
  });

  it("tolerates noise but flags a clear regression, both ways round", () => {
    const base = baselineFrom(run(good));
    // A seek 12 ms slower is within 15% of 108; 30 ms slower is not.
    expect(verdict(run({ ...good, decode: { ...good.decode, seekMedianMs: 120 } }), base).ok).toBe(
      true,
    );
    const slow = verdict(run({ ...good, decode: { ...good.decode, seekMedianMs: 138 } }), base);
    expect(slow.ok).toBe(false);
    expect(slow.regressed.map((r) => r.key)).toEqual(["decode.seekMedianMs"]);
    // Higher is better: a frame rate one and a half frames lower regresses, half a frame does not.
    expect(verdict(run({ ...good, play4k: { fpsMin: 59.1, droppedPercent: 0 } }), base).ok).toBe(
      true,
    );
    const fps = verdict(run({ ...good, play4k: { fpsMin: 58, droppedPercent: 0 } }), base);
    expect(fps.regressed.map((r) => r.key)).toEqual(["play4k.fpsMin"]);
  });

  it("uses the fixed amount for measures near zero", () => {
    const base = baselineFrom(run({ ...good, play4k: { fpsMin: 59.6, droppedPercent: 0 } }));
    expect(verdict(run({ ...good, play4k: { fpsMin: 59.6, droppedPercent: 0.03 } }), base).ok).toBe(
      true,
    );
    expect(verdict(run({ ...good, play4k: { fpsMin: 59.6, droppedPercent: 0.08 } }), base).ok).toBe(
      false,
    );
  });

  it("fails on a missed target or a scenario error even without a regression", () => {
    const missed = run(good, [{ measure: "Seek", target: "< 120", value: "130", pass: false }]);
    expect(verdict(missed, baselineFrom(missed)).ok).toBe(false);
    const errored = run({ ...good, scrub: { error: "Error: page crashed" } });
    const v = verdict(errored, baselineFrom(run(good)));
    expect(v.ok).toBe(false);
    expect(v.errors).toEqual([{ name: "scrub", error: "Error: page crashed" }]);
    // The scrub measures are reported as not run, not as regressions.
    expect(v.rows.find((r) => r.key === "scrub.updatesPerSecond")?.status).toBe("missing");
    const uncompared = { ...run(good), targets: { error: "A scenario failed" } };
    expect(verdict(uncompared, null).ok).toBe(false);
  });

  it("treats measures without a baseline as new", () => {
    const rows = compareToBaseline({ "decode.openMs": 40 }, null);
    expect(rows.find((r) => r.key === "decode.openMs")?.status).toBe("new");
    expect(verdict(run(good), null).ok).toBe(true);
  });

  it("writes a report naming every problem", () => {
    const base = baselineFrom(run(good));
    const report = run(
      { ...good, decode: { ...good.decode, seekMedianMs: 150 }, scrub: { error: "boom" } },
      [{ measure: "Exact seek", target: "median < 120 ms", value: "150 ms", pass: false }],
    );
    const md = renderReport(report, base);
    expect(md).toContain("# Benchmark FAILED");
    expect(md).toContain("Target missed: **Exact seek**");
    expect(md).toContain("Regression: **Exact seek, median** 150 ms against 108");
    expect(md).toContain("Scenario **scrub** failed: boom");
    expect(md).toContain("| **WORSE** | Exact seek, median |");
    expect(renderReport(run(good), base)).toContain("# Benchmark passed");
  });

  it("names each tracked measure once, with a direction and a tolerance", () => {
    const keys = MEASURES.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of MEASURES) {
      expect(["lower", "higher"]).toContain(m.better);
      expect(m.share > 0 || m.amount > 0).toBe(true);
    }
  });
});
