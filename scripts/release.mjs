// Versioned releases (R.6, docs/decisions/0030-releases-and-updates.md). Run by the release
// workflow (.github/workflows/release.yml) and by hand for a dry run:
//
//   node scripts/release.mjs changelog <version> [--since <ref>]
//       Prints a draft CHANGELOG section from the merged pull requests since the last release tag.
//   node scripts/release.mjs cut <version> [--dry-run] [--out <dir>] [--store <dir>] [--base /app/]
//       [--dist <dir>]
//       Checks (version form, package.json, the CHANGELOG section, no such release yet, newer than
//       the last), builds the editor stamped with the version, packs it as renderly-<version>.zip
//       with SHA256SUMS and release.json, then tags, creates the GitHub release with the build
//       attached, and publishes it to the host.
//   node scripts/release.mjs rollback <version> [--dry-run] [--out <dir>] [--store <dir>]
//       Re-publishes an earlier release's build exactly: downloads its archive, checks it against
//       its SHA256SUMS and that it is a whole build, marks that release the latest and publishes it.
//
// --dry-run runs every check, the build and the packing, and every read (git tag, gh release
// download), and prints the commands that would change anything (git tag and push, gh release
// create or edit, the deploy hook) instead of running them.
// --store <dir> keeps releases in a local folder instead of GitHub (for dry runs and tests): a
// release is <dir>/v<version>/, and publishing writes the build to <dir>/live/ with live.json.
// --dist <dir> packs an existing build instead of building (tests).
// Publishing to the host: when RENDERLY_DEPLOY_HOOK is set (a secret), the build's release asset
// address, version and SHA-256 are POSTed to it; the host fetches and serves that archive.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { register } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// --- versions ---

const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** A release version (SemVer without build metadata), or null. */
export function parseVersion(text) {
  const m = VERSION.exec(text);
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
}

/** SemVer precedence: negative when a < b. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (const k of ["major", "minor", "patch"]) if (x[k] !== y[k]) return x[k] - y[k];
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return +p - +q;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// --- changelog ---

/**
 * A draft CHANGELOG section from first-parent commits ({ subject, body }), newest first: each
 * merged pull request by its title and number; without any, the plain commit subjects.
 */
export function draftChangelog(commits, version, date) {
  const lines = [];
  for (const { subject, body } of commits) {
    const pr = /^Merge pull request #(\d+) from \S+/.exec(subject);
    if (!pr) continue;
    const title =
      body
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? subject;
    lines.push(`- ${title} (#${pr[1]})`);
  }
  if (lines.length === 0)
    for (const { subject } of commits)
      if (!subject.startsWith("Merge ")) lines.push(`- ${subject}`);
  return `## [${version}] - ${date}\n\n### Changes\n\n${lines.join("\n") || "- (nothing yet)"}\n`;
}

/** The notes of `version` in a CHANGELOG (Keep a Changelog headings), or null. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  const body = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  return body ? `${body}\n` : null;
}

// --- packing ---

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function filesOf(dir, prefix = "", out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesOf(path, `${prefix}${name}/`, out);
    else out[`${prefix}${name}`] = new Uint8Array(readFileSync(path));
  }
  return out;
}

/** The files a whole build must hold. */
export const BUILD_FILES = ["index.html", "sw.js", "manifest.webmanifest", "_headers"];

async function packs() {
  register("../packages/cli/bin/ts-hooks.mjs", import.meta.url);
  return await import("../packages/packs/src/index.ts");
}

/** Packs a build folder as renderly-<version>.zip (one top folder), deterministic. */
export async function packBuild(dist, version) {
  const files = filesOf(dist);
  const missing = BUILD_FILES.filter((f) => !files[f]);
  if (missing.length > 0) throw new Error(`${dist} is not a whole build: no ${missing.join(", ")}`);
  const top = `renderly-${version}/`;
  const { writeZip } = await packs();
  const zip = await writeZip(
    Object.fromEntries(Object.entries(files).map(([p, d]) => [top + p, d])),
  );
  return { zip, files: Object.keys(files).length };
}

/** Unpacks and checks an archive: the files of a whole build, else throws. */
export async function unpackBuild(zip) {
  const { zipSource } = await packs();
  const source = await zipSource(zip);
  const out = {};
  const paths = [...(await source.files()).keys()];
  const tops = new Set(paths.map((p) => p.split("/")[0]));
  if (tops.size !== 1 || !/^renderly-[^/]+$/.test([...tops][0]))
    throw new Error(
      "the archive is not a release build: it must hold one renderly-<version> folder",
    );
  for (const path of paths) out[path.slice(path.indexOf("/") + 1)] = await source.read(path);
  const missing = BUILD_FILES.filter((f) => !out[f]);
  if (missing.length > 0)
    throw new Error(`the archive is not a whole build: no ${missing.join(", ")}`);
  return out;
}

export function checksumFile(entries) {
  return entries.map(([name, hash]) => `${hash}  ${name}\n`).join("");
}

export function readChecksums(text) {
  const out = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

// --- the outside world ---

/**
 * Runs commands. Reads always run; writes run unless dry, in which case they are logged as
 * "would run". Returns stdout.
 */
export function runner({ dry, cwd, log, env = process.env }) {
  const exec = (cmd, args, options = {}) => {
    // On Windows pnpm is a .cmd file, which only runs through the shell: the arguments are then
    // quoted here (they are versions, paths and flags, never free text).
    const shell = process.platform === "win32" && cmd === "pnpm";
    const quoted = (a) => (/^[\w./:=@\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
    const result = spawnSync(
      shell ? [cmd, ...args.map(quoted)].join(" ") : cmd,
      shell ? [] : args,
      {
        cwd,
        env: { ...env, ...options.env },
        encoding: "utf8",
        shell,
        stdio: ["ignore", "pipe", options.quiet ? "pipe" : "inherit"],
      },
    );
    if (result.status !== 0)
      throw new Error(`${cmd} ${args.join(" ")} failed (${result.status}): ${result.stderr ?? ""}`);
    return result.stdout ?? "";
  };
  return {
    read: (cmd, args, options) => exec(cmd, args, { quiet: true, ...options }),
    write(cmd, args, options) {
      const shown = [cmd, ...args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a))].join(" ");
      if (dry) {
        log(`would run: ${shown}`);
        return "";
      }
      log(`running: ${shown}`);
      return exec(cmd, args, options);
    },
    async post(url, body) {
      if (dry) {
        log(`would POST to the deploy hook: ${JSON.stringify(body)}`);
        return;
      }
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`the deploy hook answered ${response.status}`);
      log(`deploy hook: ${response.status}`);
    },
  };
}

/** Releases kept on GitHub (tags and releases) or in a local folder. */
function releasesOf({ store, root, run }) {
  if (store)
    return {
      list: () =>
        existsSync(store)
          ? readdirSync(store)
              .filter((d) => d.startsWith("v") && parseVersion(d.slice(1)))
              .map((d) => d.slice(1))
          : [],
      assetUrl: (version) => `file://${join(store, `v${version}`, `renderly-${version}.zip`)}`,
      publish(version, out) {
        const dir = join(store, `v${version}`);
        mkdirSync(dir, { recursive: true });
        for (const f of readdirSync(out)) cpSync(join(out, f), join(dir, f));
      },
      fetch(version, out) {
        const dir = join(store, `v${version}`);
        if (!existsSync(dir)) throw new Error(`there is no release ${version} in ${store}`);
        mkdirSync(out, { recursive: true });
        for (const f of readdirSync(dir)) cpSync(join(dir, f), join(out, f));
      },
      markLatest() {},
    };
  return {
    list: () =>
      run
        .read("git", ["tag", "--list", "v*"], { cwd: root })
        .split(/\r?\n/)
        .map((t) => t.trim().slice(1))
        .filter((v) => parseVersion(v)),
    assetUrl: (version) => {
      const repo = process.env.GITHUB_REPOSITORY ?? "OWNER/REPO";
      return `https://github.com/${repo}/releases/download/v${version}/renderly-${version}.zip`;
    },
    publish(version, out, notes) {
      const commit = run.read("git", ["rev-parse", "HEAD"], { cwd: root }).trim();
      run.write("git", ["tag", "-a", `v${version}`, "-m", `Renderly ${version}`, commit]);
      run.write("git", ["push", "origin", `v${version}`]);
      run.write("gh", [
        "release",
        "create",
        `v${version}`,
        join(out, `renderly-${version}.zip`),
        join(out, "SHA256SUMS"),
        join(out, "release.json"),
        "--title",
        `Renderly ${version}`,
        "--notes-file",
        notes,
        "--verify-tag",
        ...(parseVersion(version).pre.length > 0 ? ["--prerelease"] : []),
      ]);
    },
    fetch(version, out) {
      mkdirSync(out, { recursive: true });
      // A read: downloading changes nothing, so it runs in a dry run too.
      run.read("gh", [
        "release",
        "download",
        `v${version}`,
        "--dir",
        out,
        "--clobber",
        "--pattern",
        `renderly-${version}.zip`,
        "--pattern",
        "SHA256SUMS",
        "--pattern",
        "release.json",
      ]);
    },
    markLatest(version) {
      run.write("gh", ["release", "edit", `v${version}`, "--latest"]);
    },
  };
}

/** Puts a checked build live: the deploy hook, and in a local store its live/ folder. */
async function goLive({ version, hash, store, releases, run, log, files }) {
  if (store) {
    const live = join(store, "live");
    rmSync(live, { recursive: true, force: true });
    for (const [path, data] of Object.entries(files)) {
      const target = join(live, ...path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    writeFileSync(
      join(store, "live.json"),
      `${JSON.stringify({ version, sha256: hash }, null, 2)}\n`,
    );
    log(`live in ${relative(REPO, live) || live}: ${version}`);
  }
  const hook = process.env.RENDERLY_DEPLOY_HOOK;
  if (hook) await run.post(hook, { version, sha256: hash, asset: releases.assetUrl(version) });
  else if (!store) log("no RENDERLY_DEPLOY_HOOK is set: the host would not be told");
}

// --- commands ---

export async function cut(options) {
  const { version, root = REPO, dry = false, log = console.log } = options;
  const out = resolve(options.out ?? join(root, "release-out"));
  const store = options.store ? resolve(options.store) : null;
  const run = options.run ?? runner({ dry, cwd: root, log });
  if (!parseVersion(version))
    throw new Error(`"${version}" is not a release version (MAJOR.MINOR.PATCH, optionally -pre)`);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (pkg.version !== version)
    throw new Error(
      `package.json says ${pkg.version}: set it to ${version} first, in a reviewed change`,
    );
  const changelog = existsSync(join(root, "CHANGELOG.md"))
    ? readFileSync(join(root, "CHANGELOG.md"), "utf8")
    : "";
  const notes = changelogSection(changelog, version);
  if (!notes)
    throw new Error(
      `CHANGELOG.md has no section for ${version}: draft one with "node scripts/release.mjs changelog ${version}"`,
    );
  const releases = releasesOf({ store, root, run });
  const existing = releases.list();
  if (existing.includes(version)) throw new Error(`release ${version} already exists`);
  const newest = existing.sort(compareVersions).at(-1);
  if (newest && compareVersions(version, newest) <= 0)
    throw new Error(`${version} is not newer than the last release, ${newest}`);
  log(
    `release ${version}${newest ? ` (after ${newest})` : " (the first)"}${dry ? ", dry run" : ""}`,
  );

  let dist = options.dist ? resolve(options.dist) : null;
  if (!dist) {
    dist = join(out, "build");
    const base = options.base ?? "/app/";
    log(`building the editor for ${base}`);
    run.read(
      "pnpm",
      [
        "--filter",
        "@renderly/editor",
        "exec",
        "vite",
        "build",
        `--base=${base}`,
        "--outDir",
        dist,
        "--emptyOutDir",
      ],
      { env: { VITE_RENDERLY_VERSION: version } },
    );
  }
  const { zip, files } = await packBuild(dist, version);
  rmSync(join(out, `renderly-${version}.zip`), { force: true });
  mkdirSync(out, { recursive: true });
  const name = `renderly-${version}.zip`;
  const hash = sha256(zip);
  writeFileSync(join(out, name), zip);
  writeFileSync(join(out, "SHA256SUMS"), checksumFile([[name, hash]]));
  let commit = "unknown";
  try {
    commit = run.read("git", ["rev-parse", "HEAD"], { cwd: root }).trim();
  } catch {
    // not a git checkout
  }
  writeFileSync(
    join(out, "release.json"),
    `${JSON.stringify({ version, commit, sha256: hash, files }, null, 2)}\n`,
  );
  const notesFile = join(out, "notes.md");
  writeFileSync(notesFile, notes);
  log(`packed ${files} files: ${name} (${zip.byteLength} bytes), sha256 ${hash}`);
  releases.publish(version, out, notesFile);
  await goLive({ version, hash, store, releases, run, log, files: await unpackBuild(zip) });
  return { version, hash, out };
}

export async function rollback(options) {
  const { version, root = REPO, dry = false, log = console.log } = options;
  const out = resolve(options.out ?? join(root, "release-out", `rollback-${version}`));
  const store = options.store ? resolve(options.store) : null;
  const run = options.run ?? runner({ dry, cwd: root, log });
  if (!parseVersion(version)) throw new Error(`"${version}" is not a release version`);
  const releases = releasesOf({ store, root, run });
  if (!releases.list().includes(version)) throw new Error(`there is no release ${version}`);
  log(`rolling back to ${version}${dry ? ", dry run" : ""}`);
  rmSync(out, { recursive: true, force: true });
  releases.fetch(version, out);
  const name = `renderly-${version}.zip`;
  const zip = new Uint8Array(readFileSync(join(out, name)));
  const expected = readChecksums(readFileSync(join(out, "SHA256SUMS"), "utf8")).get(name);
  const hash = sha256(zip);
  if (!expected || expected !== hash)
    throw new Error(
      `${name} does not match its SHA256SUMS (${hash} against ${expected ?? "none"})`,
    );
  const files = await unpackBuild(zip);
  log(`checked ${name}: sha256 ${hash}, ${Object.keys(files).length} files`);
  releases.markLatest(version);
  await goLive({ version, hash, store, releases, run, log, files });
  return { version, hash };
}

export function commitsSince(since, root = REPO) {
  const range = since ? [`${since}..HEAD`] : ["HEAD"];
  const result = spawnSync("git", ["log", "--first-parent", "--format=%s%x1f%b%x1e", ...range], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [subject, body = ""] = r.split("\x1f");
      return { subject: subject.trim(), body };
    });
}

function lastTag(root = REPO) {
  const result = spawnSync("git", ["tag", "--list", "v*"], { cwd: root, encoding: "utf8" });
  const versions = result.stdout
    .split(/\r?\n/)
    .map((t) => t.trim().slice(1))
    .filter((v) => parseVersion(v))
    .sort(compareVersions);
  return versions.length ? `v${versions.at(-1)}` : null;
}

async function main(argv) {
  const [command, version] = argv;
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i > 0 ? argv[i + 1] : undefined;
  };
  const dry = argv.includes("--dry-run");
  const common = {
    version,
    dry,
    out: flag("out"),
    store: flag("store"),
    base: flag("base"),
    dist: flag("dist"),
  };
  switch (command) {
    case "changelog": {
      if (!version || !parseVersion(version))
        throw new Error("give the version: changelog <version>");
      const since = flag("since") ?? lastTag();
      process.stdout.write(
        draftChangelog(commitsSince(since), version, new Date().toISOString().slice(0, 10)),
      );
      return;
    }
    case "cut":
      await cut(common);
      return;
    case "rollback":
      await rollback(common);
      return;
    default:
      throw new Error(
        "usage: node scripts/release.mjs changelog|cut|rollback <version> [--dry-run] [--store <dir>] [--out <dir>]",
      );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
