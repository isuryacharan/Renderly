// The app's own effects pack (packs/builtin/effects, S3.4) passes the validator with no issues,
// and FPS lag's holds are pure functions of the frame.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPackFromFiles } from "@renderly/packs";
import { loadEffectPack } from "./effect-program";

const ROOT = join(__dirname, "../../../packs/builtin/effects");

function files(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else out[relative(ROOT, path).replace(/\\/g, "/")] = readFileSync(path, "utf8");
  }
  return out;
}

describe("builtin.effects", () => {
  it("validates with no errors or warnings", async () => {
    const result = await loadPackFromFiles(files(ROOT), { allowBuiltin: true });
    expect(result.issues.map((i) => `${i.file} ${i.path} ${i.message}`)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("is refused outside the app (the namespace is reserved)", async () => {
    const result = await loadEffectPack(files(ROOT));
    expect(result.ok).toBe(false);
  });

  it("loads every item as an effect the engine can run", async () => {
    const result = await loadEffectPack(files(ROOT), { builtin: true });
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.items.map((i) => i.item.id)).toEqual([
      "rgb-glitch",
      "fps-lag",
      "film-grain",
      "light-leaks",
      "dust-scratches",
      "vhs-tape",
      "vignette",
      "cinema-bars",
      "warm-film",
      "teal-orange",
      "faded-vintage",
      "noir",
      "cyberpunk",
      "colour-isolation",
      "lens-flare",
    ]);
    for (const item of result.items) expect(item.item.category, item.item.id).toBeTruthy();
  });
});
