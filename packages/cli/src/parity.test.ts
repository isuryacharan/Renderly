// S3.6 done-when: "The CLI validator and the in-app validator give the same result on a test
// corpus." The corpus (test-corpus.ts) is written to disk as folders and zips; the CLI runs as a
// real process (bin/renderly-pack.mjs, `validate --json`, the Node file-system source and Node's
// Blob for archives), and the app's paths run here: `loadPackFromDirectory` over File System
// Access-shaped directory handles (as the editor and Pack Studio use) and `loadPackFromArchive`
// over the archive's bytes. Every case must give the same issues, in the same order.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  type BlobLike,
  type DirectoryHandleLike,
  type FileHandleLike,
  loadPackFromArchive,
  loadPackFromDirectory,
  type ValidateResult,
} from "@renderly/packs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CorpusCase, writeCorpus } from "./test-corpus";
import type { ValidateReport } from "./validate";

const BIN = join(import.meta.dirname, "..", "bin", "renderly-pack.mjs");

/** A directory handle over a folder on disk, read through Blob slices like the browser's. */
function handle(folder: string, name = basename(folder)): DirectoryHandleLike {
  return {
    kind: "directory",
    name,
    async *values() {
      for (const entry of readdirSync(folder)) {
        const full = join(folder, entry);
        if (statSync(full).isDirectory()) yield handle(full, entry);
        else {
          const file: FileHandleLike = {
            kind: "file",
            name: entry,
            getFile: async (): Promise<BlobLike> => new Blob([readFileSync(full)]),
          };
          yield file;
        }
      }
    },
  };
}

async function cli(targets: string[], builtin: boolean): Promise<ValidateReport[]> {
  const args = [BIN, "validate", ...targets, "--json", ...(builtin ? ["--builtin"] : [])];
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { stdout?: string; code?: number }) => {
    // Exit code 1 means "some pack has errors", which the corpus expects.
    if (error.code !== 1 || !error.stdout) throw error;
    return { stdout: error.stdout };
  });
  const parsed = JSON.parse(stdout) as { ok: boolean; results: ValidateReport[] };
  expect(parsed.results).toHaveLength(targets.length);
  return parsed.results;
}

let root = "";
let cases: CorpusCase[] = [];
const cliFolders = new Map<string, ValidateReport>();
const cliArchives = new Map<string, ValidateReport>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "renderly-parity-"));
  cases = await writeCorpus(root);
  for (const builtin of [false, true]) {
    const group = cases.filter((c) => c.builtin === builtin);
    const folders = group.filter((c) => c.folder !== null);
    const folderReports = await cli(
      folders.map((c) => c.folder as string),
      builtin,
    );
    folders.forEach((c, i) => cliFolders.set(c.name, folderReports[i] as ValidateReport));
    const archiveReports = await cli(
      group.map((c) => c.archive),
      builtin,
    );
    group.forEach((c, i) => cliArchives.set(c.name, archiveReports[i] as ValidateReport));
  }
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const appOptions = (c: CorpusCase) => (c.builtin ? { allowBuiltin: true } : {});

describe("validator parity: CLI against the app", () => {
  it("covers a broad corpus", () => {
    expect(cases.length).toBeGreaterThan(100);
    const reports = [...cliFolders.values(), ...cliArchives.values()];
    const valid = reports.filter((r) => r.ok).length;
    const issues = reports.flatMap((r) => r.issues);
    const messages = new Set(issues.map((i) => i.message));
    // Valid packs (examples, built-in packs, templates, the base pack) and many kinds of problem.
    expect(valid).toBeGreaterThanOrEqual(2 * 9);
    expect(messages.size).toBeGreaterThan(80);
    expect(issues.some((i) => i.severity === "warning")).toBe(true);
    expect(issues.some((i) => i.line !== undefined)).toBe(true);
  });

  it("gives the same issues as the app's folder loader, case by case", async () => {
    const mismatches: string[] = [];
    for (const c of cases) {
      if (c.folder === null) continue;
      const app: ValidateResult = await loadPackFromDirectory(handle(c.folder), appOptions(c));
      const report = cliFolders.get(c.name) as ValidateReport;
      if (JSON.stringify(report.issues) !== JSON.stringify(app.issues) || report.ok !== app.ok)
        mismatches.push(c.name);
      expect(report.issues, c.name).toEqual(app.issues);
      expect(report.ok, c.name).toBe(app.ok);
      expect(report.kind).toBe("folder");
    }
    expect(mismatches).toEqual([]);
  });

  it("gives the same issues as the app's archive loader, case by case", async () => {
    for (const c of cases) {
      const app = await loadPackFromArchive(new Uint8Array(readFileSync(c.archive)), {
        ...appOptions(c),
        name: basename(c.archive),
      });
      const report = cliArchives.get(c.name) as ValidateReport;
      expect(report.issues, c.name).toEqual(app.issues);
      expect(report.ok, c.name).toBe(app.ok);
    }
  });

  it("finds the same issues in a pack's folder and in its archive", () => {
    for (const c of cases) {
      if (c.folder === null) continue;
      const folder = cliFolders.get(c.name) as ValidateReport;
      const archive = cliArchives.get(c.name) as ValidateReport;
      expect(archive.issues, c.name).toEqual(folder.issues);
    }
  });

  it("reports what is valid and what is not as expected", () => {
    const ok = (name: string) => cliFolders.get(name)?.ok;
    expect(ok("base-valid")).toBe(true);
    expect(ok("dot-files-skipped")).toBe(true);
    expect(ok("warning-unused-target")).toBe(true);
    for (const name of ["template-effect", "template-filter", "template-transition"])
      expect(cliFolders.get(name)?.issues, name).toEqual([]);
    expect(ok("builtin-effects")).toBe(true);
    expect(ok("builtin-effects-refused")).toBe(false);
    expect(ok("many-problems")).toBe(false);
    expect(cliFolders.get("many-problems")?.issues.length).toBeGreaterThanOrEqual(3);
    expect(cliArchives.get("archive-not-a-zip")?.ok).toBe(false);
  });
});
