// S3.10's item types: the app's own presets and stickers packs and the CLI's template folders
// (packages/cli/templates/<item-type>, copied by `renderly new`) all validate with no issues, and
// every item type the format has beyond the shader items has a template.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPackFromFiles } from "./load";
import { ITEM_TYPES } from "./manifest";
import { readFolder } from "./test-fixtures";

const REPO = join(import.meta.dirname, "..", "..", "..");
const TEMPLATES = join(REPO, "packages", "cli", "templates");
const NEW_TYPES = ["animation", "curve", "sticker", "adjustment"] as const;

const issues = (result: Awaited<ReturnType<typeof loadPackFromFiles>>) =>
  result.issues.map((i) => `${i.file} ${i.path} ${i.message}`);

describe("built-in packs of the new item types", () => {
  it.each(["presets", "stickers", "text", "captions", "generators"])(
    "builtin.%s validates with no errors or warnings",
    async (name) => {
      const result = await loadPackFromFiles(readFolder(join(REPO, "packs", "builtin", name)), {
        allowBuiltin: true,
      });
      expect(issues(result)).toEqual([]);
      expect(result.ok).toBe(true);
    },
  );

  it("between them have an example of every new item type and every sticker kind", async () => {
    const kinds = new Set<string>();
    for (const name of ["presets", "stickers"]) {
      const result = await loadPackFromFiles(readFolder(join(REPO, "packs", "builtin", name)), {
        allowBuiltin: true,
      });
      if (!result.ok) continue;
      for (const item of result.pack.items) {
        kinds.add(item.type);
        if (item.type === "sticker") kinds.add(`sticker:${item.def.kind}`);
        if (item.type === "curve") kinds.add(`curve:${item.def.kind}`);
        if (item.type === "animation") kinds.add(`animation:${item.def.kind}`);
      }
    }
    expect([...kinds].sort()).toEqual(
      [
        ...NEW_TYPES,
        "animation:combo",
        "animation:in",
        "animation:out",
        "curve:easing",
        "curve:speed",
        "sticker:animated",
        "sticker:image",
        "sticker:lottie",
      ].sort(),
    );
  });
});

describe("CLI templates (packages/cli/templates)", () => {
  it.each([...NEW_TYPES, "textAnimation", "captionStyle", "generator"])(
    "has a %s template",
    (type) => {
      expect(existsSync(join(TEMPLATES, type, "pack.json"))).toBe(true);
    },
  );

  const folders = existsSync(TEMPLATES) ? readdirSync(TEMPLATES) : [];
  it.each(folders)("%s validates with zero issues and holds one item of its type", async (name) => {
    const result = await loadPackFromFiles(readFolder(join(TEMPLATES, name)));
    expect(issues(result)).toEqual([]);
    expect(result.ok).toBe(true);
    if (result.ok && (ITEM_TYPES as readonly string[]).includes(name))
      expect(result.pack.items.map((i) => i.type)).toEqual([name]);
  });
});
