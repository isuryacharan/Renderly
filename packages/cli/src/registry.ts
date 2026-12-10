// The pack registry's tooling (S3.7, docs/decisions/0010-registry.md): `renderly-pack check`
// (the pull-request checks) and `renderly-pack publish` (the job that runs on merge). The registry
// repository holds only pack sources, settings and documents (registry/ in this repository is
// laid out as that repository will be); every check lives here, next to the validator the app
// runs, so the registry, the CLI and the app cannot drift apart.
//
// check: for each pack folder that changed since the base branch (all of them without a base):
//   schema (the app's validator), folder name = pack id, licence on the allow-list, size limits,
//   no external URLs anywhere in the pack, version rules against the published index (a published
//   `id@version` never changes; a new version must be newer), then in a headless browser with the
//   real renderer: shaders compile, determinism, transition endpoints, frame time (real GPU only),
//   and previews. Writes report.json, comment.md (the bot's comment) and the previews.
// publish: builds every new version into the CDN folder: content-hashed archives, previews,
//   index.json, search.json and the signature (`publishCatalogue`, the one way an index is made).
//   Never removes or rewrites anything already published.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ALLOWED_LICENCES,
  type CatalogueSource,
  compareVersions,
  type PackCatalogue,
  type PackIssue,
  parseVersion,
  type Version,
  publicKeyOf,
  publishCatalogue,
  readStoreIndex,
  SIGNATURE_FILE,
  validatePack,
  type YankEntry,
  fileMapSource,
  hashOf,
} from "@renderly/packs";
import { folderSource } from "./fs-source";
import {
  openPreviews,
  PREVIEWED_KINDS,
  previewPaths,
  type ItemCheck,
  type PreviewSession,
} from "./previews";

export const REGISTRY_FORMAT = "renderly-registry";

export interface RegistryConfig {
  format: typeof REGISTRY_FORMAT;
  formatVersion: 1;
  /** Where the published index is (ends in "/"). Hosting is not decided yet (open question 2). */
  cdnBaseUrl: string;
  /** Ed25519 public keys (base64) the published index must be signed by. Empty until the owner makes the key. */
  publicKeys: string[];
  limits: { packBytes: number; fileBytes: number; files: number };
  /** Milliseconds an item may add to a 1920×1080 frame on the reference GPU. */
  frameTimeBudgetMs: number;
}

export const DEFAULT_LIMITS = {
  packBytes: 8 * 1024 * 1024,
  fileBytes: 4 * 1024 * 1024,
  files: 256,
};

export async function readRegistryConfig(root: string): Promise<RegistryConfig> {
  const json = JSON.parse(await readFile(join(root, "registry.json"), "utf8")) as RegistryConfig;
  if (json.format !== REGISTRY_FORMAT) throw new Error(`${root}/registry.json is not a registry`);
  return {
    ...json,
    publicKeys: json.publicKeys ?? [],
    limits: { ...DEFAULT_LIMITS, ...json.limits },
    frameTimeBudgetMs: json.frameTimeBudgetMs ?? 4,
  };
}

export async function readYanked(root: string): Promise<YankEntry[]> {
  const text = await readFile(join(root, "yanked.json"), "utf8").catch(() => "[]");
  return JSON.parse(text) as YankEntry[];
}

const sorted = (list: string[]) => [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The pack folders in `packs/` (folder names). */
export async function packFolders(root: string): Promise<string[]> {
  const entries = await readdir(join(root, "packs"), { withFileTypes: true }).catch(() => []);
  return sorted(
    entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name),
  );
}

/**
 * Pack folders changed between `base` and HEAD (git, in `root`): those still present, and those
 * removed (removing a source never unpublishes anything).
 */
export function changedPacks(root: string, base: string): { changed: string[]; removed: string[] } {
  const out = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`, "--", "packs/"], {
    cwd: root,
    encoding: "utf8",
  });
  const folders = new Set<string>();
  for (const line of out.split("\n")) {
    const m = /^packs\/([^/]+)\//.exec(line.trim());
    if (m?.[1]) folders.add(m[1]);
  }
  return { changed: sorted([...folders]), removed: [] };
}

async function readFiles(folder: string): Promise<Record<string, Uint8Array>> {
  const source = await folderSource(folder);
  const files: Record<string, Uint8Array> = {};
  for (const path of (await source.files()).keys()) files[path] = await source.read(path);
  return files;
}

/** The published index from a file path or URL, checked against the registry's keys. */
export async function readPublishedIndex(
  where: string,
  keys: readonly string[],
): Promise<{ ok: true; index: PackCatalogue | null } | { ok: false; reason: string }> {
  const remote = /^https?:\/\//.test(where);
  const get = async (name: string): Promise<Uint8Array | null> => {
    if (remote) {
      const response = await fetch(new URL(name, where.endsWith("/") ? where : `${where}/`));
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    }
    return readFile(join(where, name)).then(
      (b) => new Uint8Array(b),
      () => null,
    );
  };
  const bytes = await get("index.json");
  if (!bytes) return { ok: true, index: null }; // nothing published yet
  const read = await readStoreIndex(bytes, await get(SIGNATURE_FILE), keys);
  return read.ok ? { ok: true, index: read.index } : { ok: false, reason: read.reason };
}

// ---- checks ----

export type Status = "pass" | "fail" | "skipped";

export interface CheckLine {
  check: string;
  status: Status;
  detail: string;
}

export interface PackReport {
  folder: string;
  id?: string;
  version?: string;
  /** Already published with these very files: nothing to check or publish. */
  unchanged?: boolean;
  ok: boolean;
  checks: CheckLine[];
  issues: PackIssue[];
  /** Items and their previews (paths relative to the previews folder). */
  items: { key: string; name: string; kind: string; webm?: string; webp?: string }[];
}

export interface RegistryReport {
  ok: boolean;
  packs: PackReport[];
  /** Pack folders removed in this change (they stay published). */
  removed: string[];
  /** The GPU the frame times were measured on, or null. */
  gpu: string | null;
}

const URL_PATTERN =
  // eslint-disable-next-line no-control-regex -- a URL ends at a control byte (binary files are scanned)
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()`\x00-\x1f]+|(?<![\w/])\/\/(?:www\.)?[a-z0-9-]+\.[a-z]{2,}[^\s"'<>()`\x00-\x1f]*/gi;
// pack.json's homepage, author.url and attribution are links for people (the store shows them),
// never fetched by the app, so they are the only places a URL may be.

/** Every external URL in a pack's files, with file and line. */
export function findUrls(files: Readonly<Record<string, Uint8Array>>): string[] {
  const found: string[] = [];
  for (const [path, data] of Object.entries(files)) {
    // Text is read as Latin-1 so binary files are scanned too (a URL in a PNG text chunk counts).
    let text = new TextDecoder("latin1").decode(data);
    if (path === "pack.json") {
      try {
        const manifest = JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>;
        const { homepage: _h, attribution: _a, ...rest } = manifest;
        void _h;
        void _a;
        const author = rest["author"];
        if (author && typeof author === "object") {
          const { url: _u, ...person } = author as Record<string, unknown>;
          void _u;
          rest["author"] = person;
        }
        text = JSON.stringify(rest, null, 1);
      } catch {
        // not JSON: the validator says so; scan it as it is
      }
    }
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(URL_PATTERN))
        found.push(`${path}${path === "pack.json" ? "" : `:${i + 1}`}: ${m[0]}`);
    });
  }
  return found;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mb = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1024 / 1024).toFixed(2)} MB`;

/**
 * The checks that need no browser. `builtin` accepts the app's reserved `builtin.` ids, for
 * checking the app's own packs (R.5); a registry run never sets it, so a community pack with a
 * `builtin.` id is still refused.
 */
export async function staticChecks(
  folder: string,
  files: Readonly<Record<string, Uint8Array>>,
  config: RegistryConfig,
  published: PackCatalogue | null,
  builtin = false,
): Promise<{ report: PackReport; valid: boolean }> {
  const report: PackReport = { folder, ok: false, checks: [], issues: [], items: [] };
  const line = (check: string, status: Status, detail: string) =>
    report.checks.push({ check, status, detail });

  const result = await validatePack(fileMapSource(files), builtin ? { allowBuiltin: true } : {});
  report.issues = result.issues;
  const errors = result.issues.filter((i) => i.severity === "error");
  line(
    "Schema",
    errors.length === 0 ? "pass" : "fail",
    errors.length === 0
      ? "valid (the app's own validator)"
      : errors
          .map((i) => `${i.file}${i.line ? `:${i.line}` : ""} ${i.path} ${i.message}`)
          .join("; "),
  );

  const sizes = Object.entries(files).map(([path, d]) => ({ path, size: d.byteLength }));
  const total = sizes.reduce((n, f) => n + f.size, 0);
  const big = sizes.filter((f) => f.size > config.limits.fileBytes);
  const sizeProblems = [
    ...(total > config.limits.packBytes
      ? [`the pack is ${mb(total)}, over ${mb(config.limits.packBytes)}`]
      : []),
    ...big.map((f) => `${f.path} is ${mb(f.size)}, over ${mb(config.limits.fileBytes)} per file`),
    ...(sizes.length > config.limits.files
      ? [`${sizes.length} files, over ${config.limits.files}`]
      : []),
  ];
  line(
    "Size limits",
    sizeProblems.length === 0 ? "pass" : "fail",
    sizeProblems.length === 0
      ? `${mb(total)} in ${plural(sizes.length, "file")}`
      : sizeProblems.join("; "),
  );

  const urls = findUrls(files);
  line(
    "No external URLs",
    urls.length === 0 ? "pass" : "fail",
    urls.length === 0
      ? "none (pack.json's homepage, author.url and attribution are links for people and allowed)"
      : `packs never reach the network; remove: ${urls.join("; ")}`,
  );

  if (!result.ok) {
    line("Licence", "skipped", "the pack is not valid");
    line("Version", "skipped", "the pack is not valid");
    report.ok = false;
    return { report, valid: false };
  }
  const { manifest, items } = result.pack;
  report.id = manifest.id;
  report.version = manifest.version;
  report.items = items.map((i) => ({
    key: `${manifest.id}/${i.def.id}@${manifest.version}`,
    name: i.def.name,
    kind: i.type,
  }));

  const folderOk = folder === manifest.id;
  line(
    "Folder",
    folderOk ? "pass" : "fail",
    folderOk
      ? `packs/${folder}/`
      : `the folder must be named after the pack id: packs/${manifest.id}/, not packs/${folder}/`,
  );

  const licences = [
    manifest.license,
    ...items.flatMap((i) => ("license" in i.def && i.def.license ? [i.def.license] : [])),
  ];
  const refused = licences.filter((l) => !(ALLOWED_LICENCES as readonly string[]).includes(l));
  line(
    "Licence",
    refused.length === 0 ? "pass" : "fail",
    refused.length === 0
      ? `${[...new Set(licences)].join(", ")} (on the allow-list)`
      : `not on the allow-list (${ALLOWED_LICENCES.join(", ")}): ${refused.join(", ")}`,
  );

  // Version rules against what is published.
  const hash = await hashOf(files);
  const versions = (published?.packs ?? []).filter((p) => p.id === manifest.id);
  const same = versions.find((p) => p.version === manifest.version);
  const current = parseVersion(manifest.version);
  let newest: { text: string; v: Version } | null = null;
  for (const p of versions) {
    const v = parseVersion(p.version);
    if (v && (!newest || compareVersions(v, newest.v) > 0)) newest = { text: p.version, v };
  }
  if (same && same.hash === hash) {
    report.unchanged = true;
    line(
      "Version",
      "pass",
      `${manifest.version} is already published with these files: nothing to publish`,
    );
  } else if (same)
    line(
      "Version",
      "fail",
      `${manifest.id}@${manifest.version} is already published and a published version never changes. Give the pack a new version (for example ${bump(manifest.version)}).`,
    );
  else if (newest && current && compareVersions(current, newest.v) <= 0)
    line("Version", "fail", `${manifest.version} must be newer than the published ${newest.text}`);
  else
    line(
      "Version",
      "pass",
      newest
        ? `${manifest.version}, after the published ${newest.text}`
        : `${manifest.version}, a new pack`,
    );

  report.ok = report.checks.every((c) => c.status !== "fail");
  return { report, valid: true };
}

function bump(version: string): string {
  const v = parseVersion(version);
  return v ? `${v[0]}.${v[1]}.${v[2] + 1}` : version;
}

export interface CheckOptions {
  /** The registry folder (the repository root). */
  root: string;
  /** Check only packs changed since this git ref (the pull request's base). */
  base?: string;
  /** The published index: a folder or URL; default the registry's cdnBaseUrl. "none": nothing published yet. */
  published?: string;
  /** Where report.json, comment.md and previews/ go. */
  out: string;
  /** "auto": time on a GPU, else "skipped: no GPU"; "skip": leave it to the GPU job; "only": only frame time. */
  frameTime?: "auto" | "skip" | "only";
  /**
   * Check the app's own packs (`renderly-pack check --builtin`): their reserved `builtin.` ids are
   * accepted. Never for a registry's pull requests.
   */
  builtin?: boolean;
  /** Run no browser at all (the browser checks report "skipped"). */
  browser?: boolean;
  channel?: string;
  port?: number;
  log?: (line: string) => void;
}

/** The pull-request checks; the report is also written to `out`. */
export async function checkRegistry(options: CheckOptions): Promise<RegistryReport> {
  const log = options.log ?? (() => {});
  const config = await readRegistryConfig(options.root);
  const frameTime = options.frameTime ?? "auto";
  const where = options.published ?? config.cdnBaseUrl;
  const published =
    where === "none"
      ? { ok: true as const, index: null }
      : await readPublishedIndex(where, config.publicKeys);
  const all = await packFolders(options.root);
  const { changed } = options.base ? changedPacks(options.root, options.base) : { changed: all };
  const present = changed.filter((f) => all.includes(f));
  const removed = changed.filter((f) => !all.includes(f));
  const report: RegistryReport = { ok: true, packs: [], removed, gpu: null };
  if (!published.ok) {
    report.ok = false;
    report.packs.push({
      folder: "(published index)",
      ok: false,
      checks: [
        { check: "Published index", status: "fail", detail: `refused: ${published.reason}` },
      ],
      issues: [],
      items: [],
    });
    await writeReport(options.out, report);
    return report;
  }

  const prepared: { report: PackReport; files: Record<string, Uint8Array>; browse: boolean }[] = [];
  for (const folder of present) {
    log(`checking packs/${folder}`);
    const files = await readFiles(join(options.root, "packs", folder));
    const { report: pack, valid } = await staticChecks(
      folder,
      files,
      config,
      published.index,
      options.builtin === true,
    );
    prepared.push({ report: pack, files, browse: valid && pack.ok && !pack.unchanged });
    report.packs.push(pack);
  }

  const needBrowser = prepared.some((p) => p.browse);
  let session: PreviewSession | null = null;
  try {
    if (needBrowser && options.browser !== false)
      session = await openPreviews({
        ...(options.channel ? { channel: options.channel } : {}),
        ...(options.port ? { port: options.port } : {}),
        log,
      });
    for (const p of prepared) {
      if (!p.browse) {
        if (!p.report.unchanged && p.report.id)
          p.report.checks.push({
            check: "Rendering",
            status: "skipped",
            detail: "earlier checks failed",
          });
        continue;
      }
      if (!session) {
        p.report.checks.push({
          check: "Rendering",
          status: "skipped",
          detail: "run without a browser",
        });
        continue;
      }
      await browserChecks(
        session,
        p.report,
        p.files,
        config,
        frameTime,
        options.out,
        report,
        options.builtin === true,
      );
      p.report.ok = p.report.checks.every((c) => c.status !== "fail");
    }
  } finally {
    await session?.close();
  }
  report.ok = report.packs.every((p) => p.ok);
  await writeReport(options.out, report);
  return report;
}

async function browserChecks(
  session: PreviewSession,
  pack: PackReport,
  files: Record<string, Uint8Array>,
  config: RegistryConfig,
  frameTime: "auto" | "skip" | "only",
  out: string,
  report: RegistryReport,
  builtin = false,
): Promise<void> {
  const keys = await session.add(files, builtin);
  const results: ItemCheck[] = [];
  for (const key of keys) results.push(await session.check(key, frameTime !== "skip"));
  const add = (check: string, status: Status, detail: string) =>
    pack.checks.push({ check, status, detail });
  const per = (pick: (r: ItemCheck) => string | null) =>
    results.map(pick).filter((x): x is string => x !== null);

  const shaderItems = results.filter((r) => r.kind !== "filter");
  if (frameTime !== "only") {
    const broken = per((r) => (r.errors.length ? `${r.key}: ${r.errors.join("; ")}` : null));
    add(
      "Shaders compile",
      broken.length ? "fail" : shaderItems.length ? "pass" : "skipped",
      broken.length
        ? broken.join("; ")
        : shaderItems.length
          ? plural(shaderItems.length, "item")
          : "no shader items",
    );
    const unstable = per((r) =>
      r.determinism && !r.determinism.identical
        ? `${r.key}: frame ${r.determinism.frame} rendered on its own differs from the same frame after playing from 0 (${r.determinism.differing} bytes, up to ${r.determinism.largest} steps). Effects must be a pure function of time: no state carried between frames (a discarded pixel keeps the previous frame's)`
        : null,
    );
    add(
      "Determinism",
      unstable.length ? "fail" : "pass",
      unstable.length
        ? unstable.join("; ")
        : "frame N cold equals frame N after playing from 0, byte for byte",
    );
    const transitions = results.filter((r) => r.endpoints);
    if (transitions.length) {
      const off = per((r) =>
        r.endpoints && (r.endpoints.start > 1 || r.endpoints.end > 1)
          ? `${r.key}: progress 0 is ${r.endpoints.start} steps from the outgoing clip, progress 1 is ${r.endpoints.end} from the incoming one (at most 1 allowed)`
          : null,
      );
      add(
        "Transition endpoints",
        off.length ? "fail" : "pass",
        off.length ? off.join("; ") : "0 shows the outgoing clip, 1 the incoming one",
      );
    }
  }

  if (frameTime === "skip") add("Frame time", "skipped", "measured by the GPU job");
  else {
    const timed = results.filter((r) => r.frameTime && "ms" in r.frameTime);
    const skipped = results.find((r) => r.frameTime && "skipped" in r.frameTime);
    if (timed.length === 0)
      add(
        "Frame time",
        "skipped",
        skipped?.frameTime && "skipped" in skipped.frameTime
          ? `skipped: ${skipped.frameTime.skipped}`
          : "nothing to time",
      );
    else {
      const first = timed[0]?.frameTime;
      if (first && "renderer" in first) report.gpu = first.renderer;
      const slow = per((r) =>
        r.frameTime && "ms" in r.frameTime && r.frameTime.ms > config.frameTimeBudgetMs
          ? `${r.key}: ${r.frameTime.ms.toFixed(2)} ms`
          : null,
      );
      const worst = Math.max(
        ...timed.map((r) => (r.frameTime && "ms" in r.frameTime ? r.frameTime.ms : 0)),
      );
      add(
        "Frame time",
        slow.length ? "fail" : "pass",
        slow.length
          ? `over the ${config.frameTimeBudgetMs} ms budget at 1920×1080: ${slow.join("; ")}`
          : `worst ${worst.toFixed(2)} ms at 1920×1080 (budget ${config.frameTimeBudgetMs} ms)`,
      );
    }
  }

  if (frameTime === "only") return;
  const failed: string[] = [];
  const previewed = pack.items.filter((item) => PREVIEWED_KINDS.has(item.kind));
  for (const item of previewed) {
    const rendered = await session.render(item.key);
    if (rendered.errors.length) {
      failed.push(`${item.key}: ${rendered.errors.join("; ")}`);
      continue;
    }
    const paths = previewPaths(join(out, "previews"), item.key);
    await mkdir(paths.dir, { recursive: true });
    await writeFile(paths.webm, rendered.webm);
    await writeFile(paths.webp, rendered.webp);
    const base = `${pack.id}@${pack.version}/${item.key.split("/")[1]?.split("@")[0]}`;
    item.webm = `${base}.webm`;
    item.webp = `${base}.webp`;
  }
  add(
    "Previews",
    failed.length ? "fail" : "pass",
    failed.length
      ? failed.join("; ")
      : previewed.length
        ? `${plural(previewed.length, "preview")} rendered`
        : "no item kind with a rendered preview",
  );
}

async function writeReport(out: string, report: RegistryReport): Promise<void> {
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}

/**
 * Where the comment's readers find the previews: a host serving the `previews` folder (each
 * file linked), or a CI run whose artifact holds the whole `--out` folder (the run's artifact
 * list linked once; GitHub serves no single file of an artifact).
 */
export type PreviewLinks = { files: string } | { run: string; artifact: string };

/** The artifact name the registry's pull-request workflow uploads `--out` under. */
export const PREVIEW_ARTIFACT = "pack-checks";

const RUN_URL = /^(https?:\/\/[^/]+\/[^/]+\/[^/]+\/actions\/runs\/\d+)\/?$/;

/**
 * The preview links for a check: `--preview-base` when given (a GitHub Actions run's address
 * counts as that run's artifact, not a file host), else the run this job is part of when it
 * runs in GitHub Actions, else none (the comment names local paths).
 */
export function previewLinksFor(
  previewBase: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  artifact = PREVIEW_ARTIFACT,
): PreviewLinks | undefined {
  if (previewBase !== undefined) {
    const run = RUN_URL.exec(previewBase)?.[1];
    return run ? { run, artifact } : { files: previewBase };
  }
  const { GITHUB_ACTIONS, GITHUB_RUN_ID, GITHUB_REPOSITORY, GITHUB_SERVER_URL } = env;
  if (GITHUB_ACTIONS !== "true" || !GITHUB_RUN_ID || !GITHUB_REPOSITORY) return undefined;
  const server = (GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  return { run: `${server}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`, artifact };
}

/**
 * The bot's comment on the pull request, as Markdown. Statuses are words (no colour alone).
 * Previews link to a preview host's files, or to the run's artifact list, or are named by
 * their local paths when neither is given (a string is a preview host).
 */
export function commentMarkdown(report: RegistryReport, previews?: string | PreviewLinks): string {
  const where = typeof previews === "string" ? { files: previews } : previews;
  const lines: string[] = ["<!-- renderly-registry-checks -->", "## Pack checks", ""];
  if (report.packs.length === 0) lines.push("No pack folder changed in this pull request.", "");
  lines.push(
    report.ok
      ? "**All checks passed.** A maintainer's review is still needed before merging (see REVIEWERS.md)."
      : "**Some checks failed.** Details below; push a fix and the checks run again.",
    "",
  );
  for (const pack of report.packs) {
    const title = pack.id ? `${pack.id}@${pack.version}` : `packs/${pack.folder}`;
    lines.push(
      `### ${title}: ${pack.ok ? "passed" : "FAILED"}`,
      "",
      "| Check | Result | Details |",
      "|---|---|---|",
    );
    for (const c of pack.checks)
      lines.push(
        `| ${c.check} | ${c.status === "fail" ? "**FAIL**" : c.status} | ${c.detail.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`,
      );
    lines.push("");
    const shown = pack.items.filter((i) => i.webp);
    if (shown.length) {
      if (where && "run" in where) {
        lines.push(
          `Previews are in the \`${where.artifact}\` artifact of [this check run](${where.run}#artifacts) (a zip; download it from the run's page):`,
          "",
        );
        for (const item of shown)
          lines.push(
            `- ${item.name} (${item.kind}): \`previews/${item.webp}\`, \`previews/${item.webm ?? ""}\``,
          );
      } else {
        lines.push("Previews:", "");
        for (const item of shown) {
          const link = (file = "") => (where ? `${where.files.replace(/\/?$/, "/")}${file}` : file);
          lines.push(
            `- ${item.name} (${item.kind}): [still](${link(item.webp)}), [animated](${link(item.webm)})`,
          );
        }
      }
      lines.push("");
    }
  }
  if (report.removed.length)
    lines.push(
      `Removed folders: ${report.removed.map((f) => `packs/${f}/`).join(", ")}. Published versions stay downloadable; to hide one, yank it (yanked.json).`,
      "",
    );
  lines.push(`Frame times measured on: ${report.gpu ?? "no GPU in this job"}.`, "");
  return lines.join("\n");
}

// ---- publish ----

export interface PublishOptions {
  root: string;
  /** The CDN folder: read for what is published, and written with what is new. */
  cdn: string;
  /** The signing key (PKCS #8, base64). Required when the registry lists public keys. */
  signingKey?: string;
  /** Folders of the app's own packs (`builtin.*`), published through the same pipeline. */
  builtin?: string[];
  /** Previews made earlier (`<id>@<version>/<item>.webm|webp`), copied instead of rendered. */
  previewsFrom?: string[];
  /** Render missing previews in a browser (default true). */
  previews?: boolean;
  /** The publish date (YYYY-MM-DD); today by default. */
  date?: string;
  channel?: string;
  port?: number;
  log?: (line: string) => void;
}

export interface PublishSummary {
  ok: boolean;
  added: string[];
  unchanged: string[];
  problems: string[];
  /** Files written into the CDN folder, relative to it. */
  written: string[];
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

async function sourcesIn(dir: string, builtin: boolean): Promise<CatalogueSource[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: CatalogueSource[] = [];
  for (const e of sorted(
    entries.filter((x) => x.isDirectory() && !x.name.startsWith(".")).map((x) => x.name),
  ))
    out.push({ files: await readFiles(join(dir, e)), builtin });
  return out;
}

export async function publishRegistry(options: PublishOptions): Promise<PublishSummary> {
  const log = options.log ?? (() => {});
  const config = await readRegistryConfig(options.root);
  const summary: PublishSummary = {
    ok: false,
    added: [],
    unchanged: [],
    problems: [],
    written: [],
  };
  if (config.publicKeys.length > 0) {
    if (!options.signingKey) {
      summary.problems.push(
        "the registry lists public keys, so the index must be signed: no signing key was given",
      );
      return summary;
    }
    const mine = await publicKeyOf(options.signingKey).catch(() => "");
    if (!config.publicKeys.includes(mine)) {
      summary.problems.push(
        "the signing key is not one of the registry's public keys (registry.json)",
      );
      return summary;
    }
  }
  const previous = await readPublishedIndex(options.cdn, config.publicKeys);
  if (!previous.ok) {
    summary.problems.push(
      `the published index was refused, nothing was published: ${previous.reason}`,
    );
    return summary;
  }
  const sources = [
    ...(await sourcesIn(join(options.root, "packs"), false)),
    ...(await Promise.all((options.builtin ?? []).map((d) => sourcesIn(d, true)))).flat(),
  ];
  const yanked = await readYanked(options.root);
  // A published archive (a yank can offer an older version again, whose items are read back
  // from it): from the CDN folder, else from the CDN itself. Checked against its content hash.
  const archiveOf = async (pack: { archive: string }) => {
    const local = await readFile(join(options.cdn, pack.archive)).catch(() => null);
    if (local) return new Uint8Array(local);
    const response = await fetch(new URL(pack.archive, config.cdnBaseUrl)).catch(() => null);
    return response?.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  };
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const base = { sources, previous: previous.index, yanked, store: true, date, archiveOf };

  // First, which versions are new; then their previews; then the index that lists them.
  const dry = await publishCatalogue(base);
  const newKeys = dry.index.items
    .filter((i) => dry.added.includes(`${i.pack}@${i.version}`) && PREVIEWED_KINDS.has(i.kind))
    .map((i) => i.key);
  let session: PreviewSession | null = null;
  try {
    for (const key of newKeys) {
      const paths = previewPaths(join(options.cdn, "previews"), key);
      if ((await exists(paths.webm)) && (await exists(paths.webp))) continue;
      let copied = false;
      for (const from of options.previewsFrom ?? []) {
        const src = previewPaths(from, key);
        if ((await exists(src.webm)) && (await exists(src.webp))) {
          await mkdir(paths.dir, { recursive: true });
          await copyFile(src.webm, paths.webm);
          await copyFile(src.webp, paths.webp);
          copied = true;
          break;
        }
      }
      if (copied || options.previews === false) continue;
      session ??= await openPreviews({
        ...(options.channel ? { channel: options.channel } : {}),
        ...(options.port ? { port: options.port } : {}),
        log,
      });
      const pack = sources.find((s) => {
        const [id, rest] = key.split("/");
        const version = rest?.split("@")[1];
        const manifest = JSON.parse(new TextDecoder().decode(s.files["pack.json"])) as {
          id: string;
          version: string;
        };
        return manifest.id === id && manifest.version === version;
      });
      if (!pack) continue;
      if (!(await session.keys()).includes(key)) await session.add(pack.files, pack.builtin);
      log(`rendering the preview of ${key}`);
      const rendered = await session.render(key);
      if (rendered.errors.length) {
        summary.problems.push(`${key}: its preview did not render: ${rendered.errors.join("; ")}`);
        continue;
      }
      await mkdir(paths.dir, { recursive: true });
      await writeFile(paths.webm, rendered.webm);
      await writeFile(paths.webp, rendered.webp);
    }
  } finally {
    await session?.close();
  }
  for (const key of newKeys) {
    const paths = previewPaths(join(options.cdn, "previews"), key);
    if (await exists(paths.webm))
      summary.written.push(paths.webm.slice(options.cdn.length + 1).replace(/\\/g, "/"));
    if (await exists(paths.webp))
      summary.written.push(paths.webp.slice(options.cdn.length + 1).replace(/\\/g, "/"));
  }

  const media = (id: string, version: string, item: string) => {
    const out: { thumbnail?: string; preview?: string } = {};
    const p = previewPaths(join(options.cdn, "previews"), `${id}/${item}@${version}`);
    const rel = `previews/${id}@${version}/${item}`;
    if (existsSync(p.webp)) out.thumbnail = `${rel}.webp`;
    if (existsSync(p.webm)) out.preview = `${rel}.webm`;
    return out;
  };
  const result = await publishCatalogue({
    ...base,
    media,
    ...(options.signingKey ? { signingKey: options.signingKey } : {}),
  });
  summary.added = result.added;
  summary.unchanged = result.unchanged;
  summary.problems.push(...result.problems);
  if (summary.problems.length > 0) return summary; // nothing is written when anything is wrong

  // Archives are immutable: one already there with other bytes is a refusal, never an overwrite.
  for (const [path, bytes] of result.files) {
    const target = join(options.cdn, path);
    if (path.endsWith(".zip") && (await exists(target))) {
      const there = new Uint8Array(await readFile(target));
      if (Buffer.compare(Buffer.from(there), Buffer.from(bytes)) !== 0) {
        summary.problems.push(
          `${path} is already on the CDN with other bytes; archives are never rewritten`,
        );
        return summary;
      }
      continue;
    }
  }
  // Archives first, the index (and its signature) last, so a reader never sees an index naming
  // an archive that is not there yet.
  const order = [...result.files.keys()].sort((a, b) => rank(a) - rank(b));
  for (const path of order) {
    const target = join(options.cdn, path);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, result.files.get(path) as Uint8Array);
    summary.written.push(path);
  }
  summary.ok = true;
  return summary;
}

const rank = (path: string) =>
  path.endsWith(".zip") ? 0 : path === "search.json" ? 1 : path === "index.json" ? 2 : 3;
