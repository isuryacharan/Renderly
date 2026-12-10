// The shortcuts page of the user guide is generated from the registry. This test fails when the
// committed page is out of date; `pnpm docs:shortcuts` rewrites it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_ACTION_LISTS } from "./all-actions";
import { SCOPE_WORDS, docKey, shortcutDocs } from "./shortcut-docs";

const file = join(import.meta.dirname, "..", "..", "..", "..", "docs", "guide", "shortcuts.md");

describe("the guide's shortcuts page", () => {
  it("writes keys the guide's way", () => {
    expect(docKey("Mod+Shift+Z")).toBe("Ctrl+Shift+Z");
    expect(docKey("Shift+ArrowUp")).toBe("Shift+↑");
    expect(docKey(",")).toBe(",");
  });

  it("has words for every scope a key can have", () => {
    for (const list of ALL_ACTION_LISTS)
      for (const action of list)
        if (action.scope) expect(SCOPE_WORDS[action.scope], action.id).toBeDefined();
  });

  it("is up to date in docs/guide/shortcuts.md", () => {
    const fresh = shortcutDocs(ALL_ACTION_LISTS.flat());
    if (process.env["UPDATE_DOCS"]) writeFileSync(file, fresh);
    let committed = "";
    try {
      committed = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    } catch {
      // missing: fails below
    }
    expect(committed, "Run `pnpm docs:shortcuts`").toBe(fresh);
  });
});
