// The user guide, the architecture notes and the pack author guide name files of the repository
// and link to each other. This test fails when one of those files or headings is gone, so the
// documents cannot quietly fall behind the code.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const DOCS = [
  ...readdirSync(join(root, "docs", "guide")).map((f) => join("docs", "guide", f)),
  ...readdirSync(join(root, "docs", "architecture")).map((f) => join("docs", "architecture", f)),
  join("docs", "packs", "authoring.md"),
].filter((f) => f.endsWith(".md"));

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens. */
const anchor = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

const anchorsOf = (text) =>
  new Set(
    [...text.replace(/```[\s\S]*?```/g, "").matchAll(/^#{1,6} (.+)$/gm)].map((m) => anchor(m[1])),
  );

/** Prose only: fenced code is example code, which may name files the reader is to create. */
const prose = (text) => text.replace(/```[\s\S]*?```/g, "");

/** Backticked repository paths: `packages/…`, `apps/…`, `docs/…`, `scripts/…`. */
const PATH = /`((?:apps|packages|docs|scripts|packs|registry)\/[^`\s*<>{}]+)`/g;

/** Paths written in the docs as examples of what to create, not as files that exist. */
const NEW_FILES = new Set([
  "packages/core/fixtures/holiday-edit.v18.project.json",
  "docs/schema/project.v19.schema.json",
]);

describe("documentation", () => {
  it("finds the documents", () => {
    expect(DOCS.length).toBeGreaterThan(10);
  });

  for (const doc of DOCS) {
    const text = readFileSync(join(root, doc), "utf8").replace(/\r\n/g, "\n");

    it(`${doc}: every repository path it names exists`, () => {
      const missing = [...prose(text).matchAll(PATH)]
        .map((m) => m[1].replace(/[.,:;)]+$/, ""))
        .filter((p) => !NEW_FILES.has(p) && !existsSync(join(root, p)));
      expect(missing).toEqual([]);
    });

    it(`${doc}: every relative link leads to a file and heading that exist`, () => {
      const broken = [];
      for (const [, target] of prose(text).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/.test(target)) continue; // http:, https:, mailto:
        const [file, hash] = target.split("#");
        const path = file ? join(root, dirname(doc), file) : join(root, doc);
        if (!existsSync(path)) {
          broken.push(target);
          continue;
        }
        if (hash && path.endsWith(".md") && !anchorsOf(readFileSync(path, "utf8")).has(hash))
          broken.push(`${target} (no heading #${hash} in ${relative(root, path)})`);
      }
      expect(broken).toEqual([]);
    });
  }
});
