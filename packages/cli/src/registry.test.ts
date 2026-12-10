// The registry's checks and publish job, without a browser: the static checks (URLs, size,
// folder, licence, version rules), which packs a pull request changed, the bot comment, and
// publishing into a CDN folder (immutable archives, signing, yanks). The browser checks
// (determinism, compile, endpoints, frame time, previews) run in the "pack registry" scenario of
// `pnpm test:timeline`. Signing keys here are made for the test run only.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateSigningKeys,
  publishCatalogue,
  readStoreIndex,
  type PackCatalogue,
} from "@renderly/packs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderSource } from "./fs-source";
import {
  changedPacks,
  checkRegistry,
  commentMarkdown,
  DEFAULT_LIMITS,
  findUrls,
  previewLinksFor,
  publishRegistry,
  type RegistryConfig,
  type RegistryReport,
  staticChecks,
} from "./registry";

const TEST_PACKS = join(import.meta.dirname, "..", "test-packs");
const REGISTRY = join(import.meta.dirname, "..", "..", "..", "registry");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "renderly-registry-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function files(name: string): Promise<Record<string, Uint8Array>> {
  const source = await folderSource(join(TEST_PACKS, name));
  const out: Record<string, Uint8Array> = {};
  for (const path of (await source.files()).keys()) out[path] = await source.read(path);
  return out;
}

const config: RegistryConfig = {
  format: "renderly-registry",
  formatVersion: 1,
  cdnBaseUrl: "https://packs.example.invalid/",
  publicKeys: [],
  limits: DEFAULT_LIMITS,
  frameTimeBudgetMs: 4,
};

const status = (checks: { check: string; status: string }[], name: string) =>
  checks.find((c) => c.check === name)?.status;

/** A registry folder (a copy of registry/) as a git repository with one commit on main. */
function registryRepo(): string {
  const root = join(dir, "registry");
  cpSync(REGISTRY, root, { recursive: true });
  // The live registry lists its real public key; the tests sign with keys of their own, so the
  // copy starts with none (the tests that need one set it).
  const settings = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")) as object;
  writeFileSync(join(root, "registry.json"), JSON.stringify({ ...settings, publicKeys: [] }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd: root,
        stdio: "pipe",
      },
    );
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "registry");
  return root;
}

const gitIn = (root: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd: root,
    stdio: "pipe",
  });

describe("static checks", () => {
  it("passes a correct new pack", async () => {
    const { report, valid } = await staticChecks(
      "community.warm-pulse",
      await files("warm-pulse"),
      config,
      null,
    );
    expect(valid).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => `${c.check}: ${c.status}`)).toEqual([
      "Schema: pass",
      "Size limits: pass",
      "No external URLs: pass",
      "Folder: pass",
      "Licence: pass",
      "Version: pass",
    ]);
  });

  it("refuses a builtin. id unless the app's own packs are checked", async () => {
    const pack = await files("warm-pulse");
    const manifest = JSON.parse(new TextDecoder().decode(pack["pack.json"])) as { id: string };
    const reserved = {
      ...pack,
      "pack.json": new TextEncoder().encode(
        JSON.stringify({ ...manifest, id: "builtin.warm-pulse" }),
      ),
    };
    const community = await staticChecks("builtin.warm-pulse", reserved, config, null);
    expect(community.valid).toBe(false);
    expect(status(community.report.checks, "Schema")).toBe("fail");
    const own = await staticChecks("builtin.warm-pulse", reserved, config, null, true);
    expect(own.valid).toBe(true);
    expect(own.report.ok).toBe(true);
  });

  it("refuses a pack with external URLs, naming each file and line", async () => {
    const pack = await files("remote-grain");
    expect(findUrls(pack)).toEqual([
      "effects/remote-grain/effect.json:4: https://example.com/grain.png",
      "effects/remote-grain/remote-grain.frag:1: http://cdn.example.net/grain-demo",
    ]);
    const { report } = await staticChecks("community.remote-grain", pack, config, null);
    expect(report.ok).toBe(false);
    const line = report.checks.find((c) => c.check === "No external URLs");
    expect(line?.status).toBe("fail");
    expect(line?.detail).toMatch(/^packs never reach the network; remove: /);
    expect(line?.detail).toContain("remote-grain.frag:1: http://cdn.example.net/grain-demo");
    // pack.json's homepage and author.url are links for people: not counted.
    expect(line?.detail).not.toContain("example.org");
  });

  it("finds URLs in any file, and protocol-relative ones", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    expect(
      findUrls({
        "a.frag": enc("// fine: no link here\nvec2 x; // see //cdn.example.com/x.png"),
        "b.bin": new Uint8Array([0, 1, ...enc("ws://host:1/x"), 0]),
        "c.json": enc('{"note":"data:image/png;base64,AAAA"}'),
      }),
    ).toEqual(["a.frag:2: //cdn.example.com/x.png", "b.bin:1: ws://host:1/x"]);
  });

  it("refuses a folder not named after the id, and a pack over the size limits", async () => {
    const pack = await files("warm-pulse");
    const wrong = await staticChecks("warm-pulse", pack, config, null);
    expect(status(wrong.report.checks, "Folder")).toBe("fail");
    const tight = { ...config, limits: { packBytes: 1000, fileBytes: 400, files: 2 } };
    const big = await staticChecks("community.warm-pulse", pack, tight, null);
    const size = big.report.checks.find((c) => c.check === "Size limits");
    expect(size?.status).toBe("fail");
    expect(size?.detail).toMatch(/over 0\.4 KB per file/);
    expect(size?.detail).toMatch(/3 files, over 2$/);
  });

  it("applies the version rules against the published index", async () => {
    const pack = await files("warm-pulse");
    const published = (
      await publishCatalogue({ sources: [{ files: pack, builtin: false }], store: true })
    ).index;
    const same = await staticChecks("community.warm-pulse", pack, config, published);
    expect(same.report.unchanged).toBe(true);
    expect(status(same.report.checks, "Version")).toBe("pass");

    const changed = { ...pack };
    changed["effects/warm-pulse/warm-pulse.frag"] = new TextEncoder().encode(
      new TextDecoder().decode(pack["effects/warm-pulse/warm-pulse.frag"]) + "\n// tweak\n",
    );
    const quiet = await staticChecks("community.warm-pulse", changed, config, published);
    const line = quiet.report.checks.find((c) => c.check === "Version");
    expect(line?.status).toBe("fail");
    expect(line?.detail).toBe(
      "community.warm-pulse@1.0.0 is already published and a published version never changes. Give the pack a new version (for example 1.0.1).",
    );

    const manifest = JSON.parse(new TextDecoder().decode(pack["pack.json"])) as object;
    const older = {
      ...pack,
      "pack.json": new TextEncoder().encode(JSON.stringify({ ...manifest, version: "0.9.0" })),
    };
    const back = await staticChecks("community.warm-pulse", older, config, published);
    expect(back.report.checks.find((c) => c.check === "Version")?.detail).toBe(
      "0.9.0 must be newer than the published 1.0.0",
    );
    const newer = {
      ...changed,
      "pack.json": new TextEncoder().encode(JSON.stringify({ ...manifest, version: "1.1.0" })),
    };
    const ok = await staticChecks("community.warm-pulse", newer, config, published);
    expect(ok.report.checks.find((c) => c.check === "Version")?.detail).toBe(
      "1.1.0, after the published 1.0.0",
    );
  });
});

describe("pull request checks", () => {
  it("checks only the packs a branch changed, and writes the report and comment", async () => {
    const root = registryRepo();
    cpSync(join(TEST_PACKS, "warm-pulse"), join(root, "packs/community.warm-pulse"), {
      recursive: true,
    });
    gitIn(root, "add", "-A");
    gitIn(root, "commit", "-qm", "warm pulse");
    gitIn(root, "checkout", "-qb", "add-grain");
    cpSync(join(TEST_PACKS, "remote-grain"), join(root, "packs/community.remote-grain"), {
      recursive: true,
    });
    gitIn(root, "add", "-A");
    gitIn(root, "commit", "-qm", "remote grain");
    expect(changedPacks(root, "main")).toEqual({
      changed: ["community.remote-grain"],
      removed: [],
    });
    const out = join(dir, "out");
    const report = await checkRegistry({
      root,
      base: "main",
      published: "none",
      out,
      browser: false,
    });
    expect(report.ok).toBe(false);
    expect(report.packs.map((p) => p.folder)).toEqual(["community.remote-grain"]);
    expect(JSON.parse(readFileSync(join(out, "report.json"), "utf8"))).toEqual(report);
    const comment = commentMarkdown(report);
    expect(comment).toContain("### community.remote-grain@1.0.0: FAILED");
    expect(comment).toContain("| No external URLs | **FAIL** | packs never reach the network");
    expect(comment).toContain("| Rendering | skipped | earlier checks failed |");
  });
});

describe("preview links in the comment", () => {
  const report: RegistryReport = {
    ok: true,
    removed: [],
    gpu: null,
    packs: [
      {
        folder: "me.glow",
        id: "me.glow",
        version: "1.0.0",
        ok: true,
        checks: [],
        issues: [],
        items: [
          {
            key: "me.glow/soft@1.0.0",
            name: "Soft glow",
            kind: "effect",
            webp: "me.glow@1.0.0/soft.webp",
            webm: "me.glow@1.0.0/soft.webm",
          },
        ],
      },
    ],
  };
  const run = "https://github.com/me/packs/actions/runs/42";
  const actions = {
    GITHUB_ACTIONS: "true",
    GITHUB_RUN_ID: "42",
    GITHUB_REPOSITORY: "me/packs",
    GITHUB_SERVER_URL: "https://github.com",
  };

  it("points to the run's artifact in GitHub Actions, never to files inside the run", () => {
    const links = previewLinksFor(undefined, actions);
    expect(links).toEqual({ run, artifact: "pack-checks" });
    const comment = commentMarkdown(report, links);
    expect(comment).toContain(
      `Previews are in the \`pack-checks\` artifact of [this check run](${run}#artifacts)`,
    );
    expect(comment).toContain(
      "- Soft glow (effect): `previews/me.glow@1.0.0/soft.webp`, `previews/me.glow@1.0.0/soft.webm`",
    );
    expect(comment).not.toContain(`${run}/`);
  });

  it("reads a run's address given as --preview-base as that run's artifact", () => {
    expect(previewLinksFor(`${run}/`, {}, "checks")).toEqual({ run, artifact: "checks" });
    expect(previewLinksFor(undefined, { ...actions, GITHUB_SERVER_URL: undefined })).toEqual({
      run,
      artifact: "pack-checks",
    });
  });

  it("links each file on a preview host, and names local paths outside Actions", () => {
    const host = previewLinksFor("https://previews.example/pr-1", {});
    expect(host).toEqual({ files: "https://previews.example/pr-1" });
    expect(commentMarkdown(report, host)).toContain(
      "- Soft glow (effect): [still](https://previews.example/pr-1/me.glow@1.0.0/soft.webp), [animated](https://previews.example/pr-1/me.glow@1.0.0/soft.webm)",
    );
    expect(previewLinksFor(undefined, { GITHUB_RUN_ID: "42" })).toBeUndefined();
    expect(commentMarkdown(report, previewLinksFor(undefined, {}))).toContain(
      "- Soft glow (effect): [still](me.glow@1.0.0/soft.webp), [animated](me.glow@1.0.0/soft.webm)",
    );
  });
});

describe("publish", () => {
  /** A registry with the warm pulse pack, and an empty CDN folder. */
  function setUp(): { root: string; cdn: string } {
    const root = registryRepo();
    cpSync(join(TEST_PACKS, "warm-pulse"), join(root, "packs/community.warm-pulse"), {
      recursive: true,
    });
    const cdn = join(dir, "cdn");
    mkdirSync(cdn);
    return { root, cdn };
  }

  const index = (cdn: string) =>
    JSON.parse(readFileSync(join(cdn, "index.json"), "utf8")) as PackCatalogue;

  it("publishes new versions, signed, and adds nothing the second time", async () => {
    const { root, cdn } = setUp();
    const TEST = await generateSigningKeys();
    const settings = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")) as object;
    writeFileSync(
      join(root, "registry.json"),
      JSON.stringify({ ...settings, publicKeys: [TEST.publicKey] }),
    );
    const first = await publishRegistry({
      root,
      cdn,
      signingKey: TEST.privateKey,
      previews: false,
      date: "2026-12-04",
    });
    expect(first.problems).toEqual([]);
    expect(first.added).toEqual(["community.warm-pulse@1.0.0"]);
    expect(first.written).toEqual([
      "community.warm-pulse@1.0.0.zip",
      "search.json",
      "index.json",
      "index.json.sig",
    ]);
    const read = await readStoreIndex(
      readFileSync(join(cdn, "index.json")),
      readFileSync(join(cdn, "index.json.sig")),
      [TEST.publicKey],
    );
    expect(read.ok && read.index.packs[0]).toMatchObject({
      id: "community.warm-pulse",
      published: "2026-12-04",
      license: "MIT",
    });
    const again = await publishRegistry({
      root,
      cdn,
      signingKey: TEST.privateKey,
      previews: false,
    });
    expect(again.added).toEqual([]);
    expect(again.unchanged).toEqual(["community.warm-pulse@1.0.0"]);
    expect(again.written).not.toContain("community.warm-pulse@1.0.0.zip");
  });

  it("refuses to publish without the key, with another key, or over a changed version", async () => {
    const { root, cdn } = setUp();
    const TEST = await generateSigningKeys();
    const settings = JSON.parse(readFileSync(join(root, "registry.json"), "utf8")) as object;
    writeFileSync(
      join(root, "registry.json"),
      JSON.stringify({ ...settings, publicKeys: [TEST.publicKey] }),
    );
    expect((await publishRegistry({ root, cdn, previews: false })).problems).toEqual([
      "the registry lists public keys, so the index must be signed: no signing key was given",
    ]);
    const other = await generateSigningKeys();
    expect(
      (await publishRegistry({ root, cdn, signingKey: other.privateKey, previews: false }))
        .problems,
    ).toEqual(["the signing key is not one of the registry's public keys (registry.json)"]);
    await publishRegistry({ root, cdn, signingKey: TEST.privateKey, previews: false });
    const before = readFileSync(join(cdn, "index.json"));
    const frag = join(root, "packs/community.warm-pulse/effects/warm-pulse/warm-pulse.frag");
    writeFileSync(frag, readFileSync(frag, "utf8") + "\n// a quiet fix\n");
    const changed = await publishRegistry({
      root,
      cdn,
      signingKey: TEST.privateKey,
      previews: false,
    });
    expect(changed.ok).toBe(false);
    expect(changed.problems[0]).toMatch(
      /^community\.warm-pulse@1\.0\.0 is already published and a version never changes/,
    );
    expect(readFileSync(join(cdn, "index.json"))).toEqual(before); // nothing written
    // A tampered published index is refused, not built upon.
    writeFileSync(join(cdn, "index.json"), before.toString().replace("Warm pulse", "Warm pulsE"));
    const tampered = await publishRegistry({
      root,
      cdn,
      signingKey: TEST.privateKey,
      previews: false,
    });
    expect(tampered.problems).toEqual([
      "the published index was refused, nothing was published: the signature does not match the index (it was changed after signing)",
    ]);
  });

  it("yanks a version: listed and downloadable, not offered", async () => {
    const { root, cdn } = setUp();
    await publishRegistry({ root, cdn, previews: false });
    const manifest = join(root, "packs/community.warm-pulse/pack.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"1.0.0"', '"1.1.0"'));
    await publishRegistry({ root, cdn, previews: false });
    expect(index(cdn).items.map((i) => i.version)).toEqual(["1.1.0"]);
    writeFileSync(
      join(root, "yanked.json"),
      JSON.stringify([
        { id: "community.warm-pulse", version: "1.1.0", reason: "flashes", date: "2026-12-04" },
      ]),
    );
    const out = await publishRegistry({ root, cdn, previews: false });
    expect(out.problems).toEqual([]);
    const yanked = index(cdn).packs.find((p) => p.version === "1.1.0");
    expect(yanked).toMatchObject({
      yanked: true,
      yankedReason: "flashes (yanked 2026-12-04)",
      archive: "community.warm-pulse@1.1.0.zip",
    });
    expect(index(cdn).items.map((i) => i.version)).toEqual(["1.0.0"]);
  });
});
