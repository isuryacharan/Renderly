import { describe, expect, it } from "vitest";
import { SUITES, selectSuites } from "./verify-select.mjs";

describe("selectSuites", () => {
  it("runs no suite for words alone", () => {
    const r = selectSuites([
      "MEMORY.md",
      "docs/decisions/0021-gpu-resilience.md",
      "docs/design-system/components/segmented.md",
      "docs/design-system/preview/index.html",
    ]);
    expect(r.suites).toEqual([]);
    expect(r.unknown).toEqual([]);
  });

  it("runs everything, the slow pass included, for the engine, media, sound and core", () => {
    for (const file of [
      "packages/engine/src/renderer.ts",
      "packages/media/src/device.ts",
      "packages/audio/src/mix.ts",
      "packages/core/src/commands.ts",
    ])
      expect(selectSuites([file]).suites).toEqual(SUITES);
  });

  it("runs everything for a file no rule knows, and names it", () => {
    const r = selectSuites(["package.json"]);
    expect(r.suites).toEqual(SUITES);
    expect(r.unknown).toEqual(["package.json"]);
    expect(selectSuites(["apps/editor/vite.config.ts"]).suites).toEqual(SUITES);
  });

  it("runs the interface suites, not the picture or speech ones, for an interface change", () => {
    const r = selectSuites([
      "apps/editor/src/editor/Layout.tsx",
      "packages/ui/src/react/controls.tsx",
    ]);
    for (const s of ["editor", "timeline", "app", "a11y-sw"]) expect(r.suites).toContain(s);
    for (const s of ["golden", "golden-sw", "export-sw", "ai", "m4", "slow", "text-sw"])
      expect(r.suites).not.toContain(s);
  });

  it("keeps the slow pass for the timeline and viewer", () => {
    expect(selectSuites(["apps/editor/src/timeline/view.ts"]).suites).toContain("slow");
    expect(selectSuites(["apps/editor/src/viewer/link.ts"]).suites).toContain("slow");
    expect(selectSuites(["apps/editor/src/inspector/Inspector.tsx"]).suites).not.toContain("slow");
  });

  it("runs a suite when its own script changes", () => {
    expect(selectSuites(["scripts/export-e2e.mjs"]).suites).toEqual(["export", "export-sw"]);
    expect(selectSuites(["scripts\\golden-e2e.mjs"]).suites).toEqual(["golden", "golden-sw"]);
  });

  it("says which file chose each suite", () => {
    const r = selectSuites(["scripts/gpu-e2e.mjs", "apps/editor/src/gpu/health.ts"]);
    expect(r.reasons["gpu"]).toBe("scripts/gpu-e2e.mjs");
    expect(r.reasons["editor"]).toBe("apps/editor/src/gpu/health.ts");
  });

  it("runs the picture suites for packs and the text suites for text", () => {
    expect(selectSuites(["packs/builtin/effects/pack.json"]).suites).toContain("golden-sw");
    expect(selectSuites(["packages/text/src/layout.ts"]).suites).toContain("text-sw");
  });

  it("runs no suite for the filters' generator and the launch-content review", () => {
    const r = selectSuites([
      "scripts/filter-luts.mjs",
      "scripts/filter-luts.test.mjs",
      "scripts/review-builtin-items.mjs",
    ]);
    expect(r.suites).toEqual([]);
    expect(r.unknown).toEqual([]);
  });
});
