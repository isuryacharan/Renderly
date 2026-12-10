// The 1.0 project format (R.6, docs/schema/README.md, docs/decisions/0031-project-format-1.0.md):
// schema version 18, frozen. Every earlier version with a fixture upgrades to it, and the format
// cannot change without a new schema version and an upgrade function.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "./caption-style";
import "./captions";
import { migrate, parseProject, serialiseProject } from "./migrate";
import { CURRENT_VERSION } from "./schema";

const FIXTURES = join(import.meta.dirname, "..", "fixtures");
const SCHEMA = join(import.meta.dirname, "..", "..", "..", "docs", "schema");
const current = readFileSync(join(FIXTURES, "holiday-edit.project.json"), "utf8");
const frozen = JSON.parse(readFileSync(join(SCHEMA, "format-1.0.json"), "utf8")) as {
  formatVersion: string;
  schemaVersion: number;
  schema: string;
  sha256: string;
};

/** Every older fixture by version, found on disk (so a new one is tested without editing this). */
const older = new Map(
  readdirSync(FIXTURES)
    .map((name) => [name, /^holiday-edit\.v(\d+)\.project\.json$/.exec(name)?.[1]] as const)
    .filter((entry): entry is readonly [string, string] => entry[1] !== undefined)
    .map(([name, v]) => [Number(v), readFileSync(join(FIXTURES, name), "utf8")] as const),
);

describe("project format 1.0", () => {
  it("is schema version 18; this build writes a later version through upgrades", () => {
    expect(frozen.formatVersion).toBe("1.0");
    expect(frozen.schemaVersion).toBe(18);
    expect(JSON.parse(current).version).toBe(CURRENT_VERSION);
  });

  it("has a fixture for every earlier schema version, 1 to the one before the current", () => {
    const versions = [...older.keys()].sort((a, b) => a - b);
    expect(versions).toEqual(Array.from({ length: CURRENT_VERSION - 1 }, (_, i) => i + 1));
  });

  it.each([...older.keys()].sort((a, b) => a - b))(
    "version %i upgrades all the way to exactly the current project",
    (version) => {
      const text = older.get(version) as string;
      expect(JSON.parse(text).version).toBe(version);
      const result = parseProject(text);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(serialiseProject(result.project)).toBe(current);
      // Upgrading changes nothing it was given.
      const document = JSON.parse(text) as unknown;
      const before = JSON.stringify(document);
      migrate(document);
      expect(JSON.stringify(document)).toBe(before);
    },
  );

  it("the 1.0 schema is unchanged since the freeze", () => {
    const bytes = readFileSync(join(SCHEMA, frozen.schema));
    const hash = createHash("sha256").update(bytes).digest("hex");
    // A change to the project schema must come with a new schema version and an upgrade function
    // (AGENTS.md rule 9): the 1.0 file then stays as it is, and this still holds.
    expect(hash, "the 1.0 project format is frozen: add a schema version instead").toBe(
      frozen.sha256,
    );
  });

  it("refuses a project from a newer version rather than guessing", () => {
    const document = JSON.parse(current) as { version: number };
    document.version = CURRENT_VERSION + 1;
    const result = migrate(document);
    expect(result).toEqual({ ok: false, reason: "newer", version: CURRENT_VERSION + 1 });
  });
});
