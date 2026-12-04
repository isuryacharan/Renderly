// The pack registry's flow, end to end on this machine (S3.7): a test pack goes from a pull
// request to the CDN with no manual step but the review. Used by the "pack registry" scenario of
// `pnpm test:timeline`, and runnable on its own:
//
//   node scripts/registry-flow.mjs [--port 5451] [--work <dir>]
//
// 1. A copy of registry/ becomes a git repository; a signing key is made for this run (a TEST
//    key, thrown away with the folder) and its public half goes into registry.json, as the owner
//    will do with the real key.
// 2. The first publish puts the app's own packs (`builtin.*`) on the CDN through the same
//    pipeline (their previews copied from packs/previews/items).
// 3. A branch adds two broken packs: the checks reject both (one breaks determinism, one names
//    an external URL) with their reasons in the bot's comment.
// 4. A branch adds the test pack community.warm-pulse: every check passes, the comment is
//    written, previews are rendered.
// 5. "Review": the branch is merged into main. The publish job runs (signing with the key): the
//    CDN folder gets the archive, previews, index, search index and signature.
// Every step runs the real `renderly-pack` command line, as the registry's workflows do.

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(REPO, "packages/cli/bin/renderly-pack.mjs");
const TEST_PACKS = join(REPO, "packages/cli/test-packs");

/** Runs `renderly-pack` and resolves with its exit code and output (it never throws). */
function cli(args, { env = {}, log = () => {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: REPO,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => {
      err += d;
      for (const line of String(d).split("\n")) if (line.trim()) log(`  ${line.trim()}`);
    });
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function git(root, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Registry test", "-c", "user.email=test@example.invalid", ...args],
    { cwd: root, encoding: "utf8", stdio: "pipe" },
  );
}

/**
 * Runs the whole flow. Returns the CDN folder, the TEST public key, the check reports and the
 * comments; throws with the command's output when a step does not do what it should.
 */
export async function runRegistryFlow({
  work = mkdtempSync(join(tmpdir(), "renderly-registry-flow-")),
  port = 5451,
  browser = "msedge",
  log = () => {},
} = {}) {
  const root = join(work, "registry");
  const cdn = join(work, "cdn");
  mkdirSync(cdn, { recursive: true });
  const fail = (step, result) => {
    throw new Error(`${step} failed (exit ${result.code}):\n${result.out}\n${result.err}`);
  };
  const common = ["--browser", browser, "--port", String(port)];

  // 1. The registry repository, and a key made for this run.
  log("registry: a git copy of registry/, and a TEST signing key");
  cpSync(join(REPO, "registry"), root, { recursive: true });
  const keygen = await cli(["keygen", "--out", join(work, "TEST-keys")]);
  if (keygen.code !== 0) fail("keygen", keygen);
  const publicKey = readFileSync(join(work, "TEST-keys/index-signing.public.txt"), "utf8").trim();
  const privateKey = readFileSync(join(work, "TEST-keys/index-signing.private.txt"), "utf8").trim();
  const settings = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
  writeFileSync(
    join(root, "registry.json"),
    `${JSON.stringify({ ...settings, publicKeys: [publicKey] }, null, 2)}\n`,
  );
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "The registry, with its public key");
  const signing = { RENDERLY_INDEX_SIGNING_KEY: privateKey };

  // 2. The app's own packs, through the same pipeline.
  log("registry: first publish, the app's own packs");
  const first = await cli(
    [
      "publish",
      root,
      "--cdn",
      cdn,
      "--builtin-packs",
      join(REPO, "packs/builtin"),
      "--previews-from",
      join(REPO, "packs/previews/items"),
      ...common,
    ],
    { env: signing, log },
  );
  if (first.code !== 0) fail("the first publish", first);

  // 3. A pull request with two broken packs: rejected.
  log("registry: a pull request with a non-deterministic pack and one with URLs");
  git(root, "checkout", "-qb", "broken-packs");
  cpSync(join(TEST_PACKS, "ghost-trails"), join(root, "packs/community.ghost-trails"), {
    recursive: true,
  });
  cpSync(join(TEST_PACKS, "remote-grain"), join(root, "packs/community.remote-grain"), {
    recursive: true,
  });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Add two packs");
  const brokenOut = join(work, "checks-broken");
  const broken = await cli(
    ["check", root, "--base", "main", "--published", cdn, "--out", brokenOut, ...common],
    { log },
  );
  if (broken.code !== 1) fail("the checks of the broken packs (expected to fail)", broken);
  const brokenReport = JSON.parse(readFileSync(join(brokenOut, "report.json"), "utf8"));
  const brokenComment = readFileSync(join(brokenOut, "comment.md"), "utf8");
  git(root, "checkout", "-q", "main");

  // 4. A pull request with the test pack: every check passes.
  log("registry: a pull request adding community.warm-pulse");
  git(root, "checkout", "-qb", "add-warm-pulse");
  cpSync(join(TEST_PACKS, "warm-pulse"), join(root, "packs/community.warm-pulse"), {
    recursive: true,
  });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Add Warm pulse");
  const checkOut = join(work, "checks");
  const checked = await cli(
    [
      "check",
      root,
      "--base",
      "main",
      "--published",
      cdn,
      "--out",
      checkOut,
      "--preview-base",
      "https://example.invalid/pr-previews",
      ...common,
    ],
    { log },
  );
  if (checked.code !== 0) fail("the checks of community.warm-pulse", checked);
  const report = JSON.parse(readFileSync(join(checkOut, "report.json"), "utf8"));
  const comment = readFileSync(join(checkOut, "comment.md"), "utf8");

  // 5. Review and merge, then the publish job.
  log("registry: merged; the publish job runs");
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "--no-ff", "-m", "Merge add-warm-pulse", "add-warm-pulse");
  const published = await cli(["publish", root, "--cdn", cdn, ...common], { env: signing, log });
  if (published.code !== 0) fail("the publish job", published);
  const expected = [
    "index.json",
    "index.json.sig",
    "search.json",
    "community.warm-pulse@1.0.0.zip",
    "previews/community.warm-pulse@1.0.0/warm-pulse.webm",
    "previews/community.warm-pulse@1.0.0/warm-pulse.webp",
  ];
  const missing = expected.filter((f) => !existsSync(join(cdn, f)));
  if (missing.length) throw new Error(`the CDN folder lacks ${missing.join(", ")}`);
  /** Yanks a version as a maintainer would (yanked.json, merged), and publishes again. */
  const yank = async (id, version, reason) => {
    writeFileSync(
      join(root, "yanked.json"),
      `${JSON.stringify([{ id, version, reason, date: "2026-12-04" }], null, 2)}\n`,
    );
    git(root, "commit", "-qam", `Yank ${id}@${version}`);
    const result = await cli(["publish", root, "--cdn", cdn, ...common], { env: signing, log });
    if (result.code !== 0) fail("the publish after a yank", result);
  };
  return {
    yank,
    work,
    cdn,
    publicKey,
    report,
    comment,
    brokenReport,
    brokenComment,
    publishOutput: published.out,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const work = arg("work", undefined);
  const result = await runRegistryFlow({
    ...(work ? { work } : {}),
    port: Number(arg("port", "5451")),
    browser: arg("browser", "msedge"),
    log: (line) => console.log(line),
  });
  console.log(result.publishOutput);
  console.log(`CDN folder: ${result.cdn}`);
  console.log(result.comment);
}
