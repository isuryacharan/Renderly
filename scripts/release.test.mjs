// Releases (scripts/release.mjs, .github/workflows/release.yml): versions, the changelog draft,
// cutting and rolling back against a local release store, the GitHub path as a dry run, and the
// workflow's shape.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  changelogSection,
  compareVersions,
  cut,
  draftChangelog,
  packBuild,
  parseVersion,
  readChecksums,
  rollback,
  sha256,
  unpackBuild,
} from "./release.mjs";

describe("versions", () => {
  it("accepts release versions only", () => {
    for (const v of ["0.9.0", "1.0.0", "1.0.0-rc.1", "10.20.30"])
      expect(parseVersion(v)).not.toBeNull();
    for (const v of ["1.0", "v1.0.0", "01.0.0", "1.0.0+abc", "1.0.0-", "1.0.0 ", "1.0.0;rm"])
      expect(parseVersion(v)).toBeNull();
  });

  it("orders by SemVer precedence", () => {
    const sorted = [
      "1.0.0",
      "0.9.0",
      "1.0.0-rc.10",
      "1.0.0-rc.2",
      "1.0.0-beta",
      "1.1.0",
      "1.0.10",
    ].sort(compareVersions);
    expect(sorted).toEqual([
      "0.9.0",
      "1.0.0-beta",
      "1.0.0-rc.2",
      "1.0.0-rc.10",
      "1.0.0",
      "1.0.10",
      "1.1.0",
    ]);
  });
});

describe("changelog", () => {
  it("drafts a section from merged pull requests, by title and number", () => {
    const draft = draftChangelog(
      [
        { subject: "Merge pull request #57 from o/r2-r4-batch", body: "R.2-R.4: browsers\n" },
        { subject: "Fix a typo", body: "" },
        { subject: "Merge pull request #56 from o/accept-0025", body: "\nDecision 0025 accepted" },
      ],
      "1.0.0",
      "2026-12-10",
    );
    expect(draft).toBe(
      "## [1.0.0] - 2026-12-10\n\n### Changes\n\n- R.2-R.4: browsers (#57)\n- Decision 0025 accepted (#56)\n",
    );
  });

  it("without pull requests, lists the commits", () => {
    expect(draftChangelog([{ subject: "First", body: "" }], "0.1.0", "2026-01-01")).toContain(
      "- First\n",
    );
  });

  it("finds a version's notes and nothing else", () => {
    const text =
      "# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - x\n\n- b\n\n## [1.0.0] - y\n\n- a\n";
    expect(changelogSection(text, "1.1.0")).toBe("- b\n");
    expect(changelogSection(text, "1.0.0")).toBe("- a\n");
    expect(changelogSection(text, "1.0")).toBeNull();
    expect(changelogSection(text, "2.0.0")).toBeNull();
  });

  it("the repository's CHANGELOG has a section for package.json's version", () => {
    const root = new URL("..", import.meta.url);
    const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
    expect(
      changelogSection(readFileSync(new URL("CHANGELOG.md", root), "utf8"), version),
    ).not.toBeNull();
  });
});

/** A fake repository folder and a fake build of `version`. */
function repo(version) {
  const root = mkdtempSync(join(tmpdir(), "renderly-release-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "renderly", version }));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## [1.1.0] - 2026-12-11\n\n- Faster.\n\n## [1.0.0] - 2026-12-10\n\n- First.\n",
  );
  return root;
}

function build(root, version) {
  const dist = join(root, `dist-${version}`);
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), `<!doctype html><title>Renderly ${version}</title>`);
  writeFileSync(join(dist, "sw.js"), `const VERSION = "${version}";`);
  writeFileSync(join(dist, "manifest.webmanifest"), "{}");
  writeFileSync(join(dist, "_headers"), "/*\n  X-Test: 1\n");
  writeFileSync(join(dist, "assets", `index-${version}.js`), `console.log("${version}")`);
  return dist;
}

const quiet = () => {
  const lines = [];
  return { lines, log: (line) => lines.push(line) };
};

describe("cut and roll back (local release store)", () => {
  it("cuts 1.0.0 and 1.1.0, then rolls back to 1.0.0's exact build", async () => {
    const root = repo("1.0.0");
    const store = join(root, "store");
    const one = await cut({
      version: "1.0.0",
      root,
      store,
      dist: build(root, "1.0.0"),
      out: join(root, "o1"),
      ...quiet(),
    });
    expect(JSON.parse(readFileSync(join(store, "live.json"), "utf8")).version).toBe("1.0.0");
    expect(readFileSync(join(store, "v1.0.0", "notes.md"), "utf8")).toBe("- First.\n");

    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.1.0" }));
    await cut({
      version: "1.1.0",
      root,
      store,
      dist: build(root, "1.1.0"),
      out: join(root, "o2"),
      ...quiet(),
    });
    expect(readFileSync(join(store, "live", "sw.js"), "utf8")).toContain("1.1.0");

    const back = await rollback({
      version: "1.0.0",
      root,
      store,
      out: join(root, "rb"),
      ...quiet(),
    });
    expect(back.hash).toBe(one.hash);
    expect(JSON.parse(readFileSync(join(store, "live.json"), "utf8"))).toEqual({
      version: "1.0.0",
      sha256: one.hash,
    });
    expect(readFileSync(join(store, "live", "sw.js"), "utf8")).toBe('const VERSION = "1.0.0";');
    expect(readFileSync(join(store, "live", "assets", "index-1.0.0.js"), "utf8")).toContain(
      "1.0.0",
    );
  });

  it("refuses what is not ready to release", async () => {
    const root = repo("1.0.0");
    const store = join(root, "store");
    const dist = build(root, "1.0.0");
    const go = (version, extra = {}) =>
      cut({ version, root, store, dist, out: join(root, "o"), ...quiet(), ...extra });
    await expect(go("1.0")).rejects.toThrow(/not a release version/);
    await expect(go("1.1.0")).rejects.toThrow(/package.json says 1.0.0/);
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
    await expect(go("2.0.0")).rejects.toThrow(/CHANGELOG.md has no section for 2.0.0/);
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.0.0" }));
    await go("1.0.0");
    await expect(go("1.0.0")).rejects.toThrow(/already exists/);
    await expect(
      cut({
        version: "1.0.0",
        root,
        store: join(root, "s2"),
        dist: join(root, "nothing"),
        out: join(root, "o3"),
        ...quiet(),
      }),
    ).rejects.toThrow();
    await expect(rollback({ version: "3.0.0", root, store, ...quiet() })).rejects.toThrow(
      /no release 3.0.0/,
    );
  });

  it("refuses an older version than the last release", async () => {
    const root = repo("1.1.0");
    const store = join(root, "store");
    await cut({
      version: "1.1.0",
      root,
      store,
      dist: build(root, "1.1.0"),
      out: join(root, "o"),
      ...quiet(),
    });
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.0.0" }));
    await expect(
      cut({
        version: "1.0.0",
        root,
        store,
        dist: build(root, "1.0.0"),
        out: join(root, "o2"),
        ...quiet(),
      }),
    ).rejects.toThrow(/not newer than the last release, 1.1.0/);
  });

  it("refuses to roll back to an archive that does not match its checksum", async () => {
    const root = repo("1.0.0");
    const store = join(root, "store");
    await cut({
      version: "1.0.0",
      root,
      store,
      dist: build(root, "1.0.0"),
      out: join(root, "o"),
      ...quiet(),
    });
    const zip = join(store, "v1.0.0", "renderly-1.0.0.zip");
    const bytes = readFileSync(zip);
    bytes[bytes.length - 30] ^= 1;
    writeFileSync(zip, bytes);
    await expect(
      rollback({ version: "1.0.0", root, store, out: join(root, "rb"), ...quiet() }),
    ).rejects.toThrow(/does not match its SHA256SUMS/);
  });
});

describe("packing", () => {
  it("is deterministic and refuses a build that is not whole", async () => {
    const root = repo("1.0.0");
    const dist = build(root, "1.0.0");
    const a = await packBuild(dist, "1.0.0");
    const b = await packBuild(dist, "1.0.0");
    expect(sha256(a.zip)).toBe(sha256(b.zip));
    expect(Object.keys(await unpackBuild(a.zip)).sort()).toEqual([
      "_headers",
      "assets/index-1.0.0.js",
      "index.html",
      "manifest.webmanifest",
      "sw.js",
    ]);
    writeFileSync(join(root, "dist-x"), "");
    await expect(packBuild(join(root, "nothing-here"), "1.0.0")).rejects.toThrow();
  });

  it("reads SHA256SUMS lines", () => {
    const h = "a".repeat(64);
    expect(readChecksums(`${h}  renderly-1.0.0.zip\n${h} *other\nnonsense\n`)).toEqual(
      new Map([
        ["renderly-1.0.0.zip", h],
        ["other", h],
      ]),
    );
  });
});

describe("GitHub releases, dry run", () => {
  /** A runner that answers reads from a table and records writes, as a dry run does. */
  function fakeRun(tags, downloads = {}) {
    const writes = [];
    return {
      writes,
      read(cmd, args) {
        if (cmd === "git" && args[0] === "tag") return tags.map((t) => `v${t}`).join("\n");
        if (cmd === "git" && args[0] === "rev-parse") return "0123456789abcdef\n";
        if (cmd === "gh" && args[1] === "download") {
          const dir = args[args.indexOf("--dir") + 1];
          for (const [name, data] of Object.entries(downloads))
            writeFileSync(join(dir, name), data);
          return "";
        }
        throw new Error(`unexpected read: ${cmd} ${args.join(" ")}`);
      },
      write(cmd, args) {
        writes.push([cmd, ...args].join(" "));
        return "";
      },
      async post(url, body) {
        writes.push(`POST ${url} ${JSON.stringify(body)}`);
      },
    };
  }

  it("cut prints the tag, the push and the release with its three files, and changes nothing", async () => {
    const root = repo("1.1.0");
    const run = fakeRun(["1.0.0"]);
    await cut({
      version: "1.1.0",
      root,
      run,
      dry: true,
      dist: build(root, "1.1.0"),
      out: join(root, "o"),
      ...quiet(),
    });
    expect(run.writes[0]).toBe("git tag -a v1.1.0 -m Renderly 1.1.0 0123456789abcdef");
    expect(run.writes[1]).toBe("git push origin v1.1.0");
    expect(run.writes[2]).toMatch(
      /^gh release create v1\.1\.0 .*renderly-1\.1\.0\.zip .*SHA256SUMS .*release\.json --title Renderly 1\.1\.0 --notes-file .*notes\.md --verify-tag$/,
    );
    expect(run.writes).toHaveLength(3);
  });

  it("rollback downloads and checks the old archive, then marks it latest", async () => {
    const root = repo("1.0.0");
    const { zip } = await packBuild(build(root, "1.0.0"), "1.0.0");
    const run = fakeRun(["1.0.0", "1.1.0"], {
      "renderly-1.0.0.zip": zip,
      SHA256SUMS: `${sha256(zip)}  renderly-1.0.0.zip\n`,
    });
    await rollback({ version: "1.0.0", root, run, dry: true, out: join(root, "rb"), ...quiet() });
    expect(run.writes).toEqual(["gh release edit v1.0.0 --latest"]);
  });
});

describe("the release workflow", () => {
  const text = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");

  it("is started by hand, dry by default, one at a time", () => {
    expect(text).toMatch(/^on:\n {2}workflow_dispatch:/m);
    expect(text).toMatch(/dry_run:\n(?: {8}.*\n)*? {8}default: true/);
    expect(text).toMatch(/concurrency:\n {2}group: release\n {2}cancel-in-progress: false/);
    expect(text).toMatch(/^permissions:\n {2}contents: read$/m);
  });

  it("tests before it cuts; cut and rollback run the release script", () => {
    expect(text).toMatch(/ {2}cut:\n(?: {4}.*\n)*? {4}needs: check/);
    for (const step of ["pnpm typecheck", "pnpm lint", "pnpm test", "pnpm test:release"])
      expect(text).toContain(`- run: ${step}`);
    expect(text).toContain('args=(cut "$VERSION" --out release-out)');
    expect(text).toContain('args=(rollback "$VERSION" --out release-out)');
    expect(text.match(/args\+=\(--dry-run\)/g)).toHaveLength(2);
  });

  it("never pastes an input into a command", () => {
    const runBlocks = text
      .split(/\n\s+run: \|\n/)
      .slice(1)
      .map((b) => b.split(/\n\s{6}- /)[0]);
    expect(runBlocks.length).toBe(2);
    for (const block of runBlocks) expect(block).not.toContain("${{");
    for (const line of text.split("\n").filter((l) => /^\s+- run: /.test(l)))
      expect(line).not.toContain("${{");
  });
});
