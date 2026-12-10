// The tutorials in docs/packs/authoring.md: each tutorial pack in docs/packs/tutorials/ passes
// `renderly-pack validate` with no issues, every item type has one, and the files the guide shows
// are the files in the folders.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Io, run } from "./main";
import { templateTypes } from "./new";

const REPO = join(import.meta.dirname, "..", "..", "..");
const TUTORIALS = join(REPO, "docs", "packs", "tutorials");
const GUIDE = join(REPO, "docs", "packs", "authoring.md");
const folders = readdirSync(TUTORIALS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

interface ValidateJson {
  ok: boolean;
  results: { ok: boolean; issues: unknown[]; pack?: { items?: { type: string }[] } }[];
}

async function validate(folder: string): Promise<{ code: number; json: ValidateJson }> {
  const out: string[] = [];
  const io: Io = { cwd: REPO, out: (line) => out.push(line), err: (line) => out.push(line) };
  const code = await run(["validate", join(TUTORIALS, folder), "--json"], io);
  return { code, json: JSON.parse(out.join("\n")) as ValidateJson };
}

describe("pack tutorials", () => {
  it.each(folders)("%s passes renderly-pack validate with no issues", async (folder) => {
    const { code, json } = await validate(folder);
    expect(json.results[0]?.issues).toEqual([]);
    expect(code).toBe(0);
  });

  it("cover every item type there is a template for", async () => {
    const covered = new Set<string>();
    for (const folder of folders) {
      const manifest = JSON.parse(readFileSync(join(TUTORIALS, folder, "pack.json"), "utf8")) as {
        items: { type: string }[];
      };
      for (const item of manifest.items) covered.add(item.type);
    }
    expect([...covered].sort()).toEqual([...(await templateTypes())].sort());
  });

  it("show in the guide exactly the files in their folders", () => {
    const guide = readFileSync(GUIDE, "utf8").replace(/\r\n/g, "\n");
    const shown = [...guide.matchAll(/<!-- tutorial-file: (\S+) -->\n```\w*\n([\s\S]*?)```/g)];
    expect(shown.length).toBeGreaterThan(0);
    for (const [, path, body] of shown) {
      const file = readFileSync(join(TUTORIALS, path as string), "utf8").replace(/\r\n/g, "\n");
      expect(body, path).toBe(file.endsWith("\n") ? file : `${file}\n`);
    }
    for (const folder of folders)
      expect(
        shown.some(([, path]) => path?.startsWith(`${folder}/`)),
        `${folder} is not in the guide`,
      ).toBe(true);
  });
});
