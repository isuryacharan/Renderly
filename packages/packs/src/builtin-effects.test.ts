// The app's own effects pack (packs/builtin/effects, S3.4) passes the validator with no issues.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPackFromFiles } from "./load";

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
    const result = await loadPackFromFiles(files(ROOT));
    expect(result.ok).toBe(false);
  });

  it("has every item as an effect with a category", async () => {
    const result = await loadPackFromFiles(files(ROOT), { allowBuiltin: true });
    if (!result.ok) throw new Error("not valid");
    expect(result.pack.items.map((i) => (i.type === "effect" ? i.def.id : i.type))).toEqual([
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
    for (const item of result.pack.items)
      if (item.type === "effect") expect(item.def.category, item.def.id).toBeTruthy();
  });
});
