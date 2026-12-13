// The app's people effects (packs/builtin/people, S11.2) pass the validator with no issues.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadPackFromFiles } from "./load";

const ROOT = join(__dirname, "../../../packs/builtin/people");

it("builtin.people validates, and every item reads the person mask", async () => {
  const files = Object.fromEntries(
    readdirSync(ROOT, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.(json|frag)$/.test(path))
      .map((path) => [path.replace(/\\/g, "/"), readFileSync(join(ROOT, path), "utf8")]),
  );
  const result = await loadPackFromFiles(files, { allowBuiltin: true });
  expect(result.issues).toEqual([]);
  if (!result.ok) throw new Error("not valid");
  expect(result.pack.items.map((i) => (i.type === "effect" ? i.def.inputs : null))).toEqual([
    ["personMask"],
    ["personMask"],
    ["personMask"],
  ]);
});
