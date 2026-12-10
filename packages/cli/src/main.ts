// renderly-pack: the command line. `run` takes the arguments and returns the exit code, writing
// through `io`, so tests run it in-process; bin/renderly-pack.mjs runs it for real.
//
// Exit codes: 0 done (warnings allowed), 1 the pack has errors or a step failed, 2 bad usage.

import { isAbsolute, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { generateSigningKeys } from "@renderly/packs";
import { buildPack } from "./build";
import { checkRegistry, commentMarkdown, previewLinksFor, publishRegistry } from "./registry";
import { newPack, templateTypes } from "./new";
import { previewPack } from "./preview";
import { formatIssue, formatReport, validateTarget, type ValidateReport } from "./validate";

export interface Io {
  /** Where relative paths start from. */
  cwd: string;
  out(line: string): void;
  err(line: string): void;
}

/**
 * The directory the person ran the command in. `pnpm pack:cli` runs scripts from the repository
 * root but records the caller's directory in INIT_CWD.
 */
function callerDirectory(): string {
  const viaScript = process.env.npm_lifecycle_event === "pack:cli" && process.env.INIT_CWD;
  return viaScript || process.cwd();
}

const defaultIo = (): Io => ({
  cwd: callerDirectory(),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});

export const HELP = `renderly-pack: tools for Renderly pack authors

Usage:
  renderly-pack new <type> <folder> [--id <pack id>] [--name <name>]
      Creates a pack from a template. Types: the folders in packages/cli/templates.
  renderly-pack validate <folder|zip>... [--json] [--builtin]
      Checks packs with the app's own validator. --json prints a machine-readable report.
  renderly-pack preview <folder> [--out <dir>] [--browser msedge|chrome] [--port <n>]
      Renders each item's library preview (WebM and WebP) headlessly. Default --out: previews
  renderly-pack build <folder> [--out <dir>] [--builtin]
      Validates, then writes <id>@<version>.zip and <id>@<version>.json. Default --out: dist
  renderly-pack check <registry> [--base <git ref>] [--published <dir|url|none>] [--out <dir>]
      [--frame-time auto|skip|only] [--no-browser] [--preview-base <url>] [--preview-artifact <name>]
      [--browser ...] [--port <n>] [--builtin]
      The registry's pull-request checks on the packs changed since --base (all without it).
      Writes report.json, comment.md and previews/ into --out (default registry-check).
      In GitHub Actions the comment points to the run's --preview-artifact (default pack-checks);
      --preview-base links each preview on a host serving the previews folder instead.
      --builtin accepts the app's reserved builtin. ids, to check the app's own packs laid out as
      a registry; never use it for a registry's pull requests.
  renderly-pack publish <registry> --cdn <dir> [--builtin-packs <dir,...>] [--previews-from <dir,...>]
      [--no-previews] [--date YYYY-MM-DD] [--browser ...] [--port <n>]
      Publishes every new version into the CDN folder (archives, previews, index, search index,
      signature). The signing key comes from RENDERLY_INDEX_SIGNING_KEY (PKCS #8, base64).
  renderly-pack keygen --out <dir>
      Makes an Ed25519 key pair for signing the index (docs/decisions/0010-registry.md).
  renderly-pack help

Guide: docs/packs/authoring.md. Format: docs/packs/format.md.`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUED = new Set([
  "id",
  "name",
  "out",
  "browser",
  "port",
  "base",
  "published",
  "frame-time",
  "preview-base",
  "preview-artifact",
  "cdn",
  "builtin-packs",
  "previews-from",
  "date",
]);
const SWITCHES = new Set(["json", "builtin", "no-browser", "no-previews"]);

function parse(args: readonly string[]): Parsed | string {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name = "", inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (SWITCHES.has(name)) flags.set(name, true);
    else if (VALUED.has(name)) {
      const value = inline ?? args[++i];
      if (value === undefined) return `--${name} needs a value`;
      flags.set(name, value);
    } else return `unknown option --${name}`;
  }
  return { positional, flags };
}

export async function run(args: readonly string[], io: Io = defaultIo()): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    io.out(HELP);
    return command ? 0 : 2;
  }
  const parsed = parse(rest);
  if (typeof parsed === "string") {
    io.err(`renderly-pack ${command}: ${parsed}`);
    return 2;
  }
  const { positional, flags } = parsed;
  const text = (name: string) => {
    const value = flags.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const at = (path: string) => (isAbsolute(path) ? path : resolve(io.cwd, path));
  const validateOptions = flags.has("builtin") ? { allowBuiltin: true } : {};
  const usage = (line: string) => {
    io.err(`renderly-pack ${command}: ${line}\n\n${HELP}`);
    return 2;
  };

  switch (command) {
    case "new": {
      const [type, folder] = positional;
      if (!type || !folder || positional.length > 2) {
        const types = await templateTypes();
        return usage(`give an item type (${types.join(", ")}) and a folder`);
      }
      const id = text("id");
      const name = text("name");
      const made = await newPack(type, at(folder), {
        ...(id !== undefined ? { id } : {}),
        ...(name !== undefined ? { name } : {}),
      });
      if (!made.ok) {
        io.err(`renderly-pack new: ${made.message}`);
        return 1;
      }
      const { report } = await validateTarget(folder, at(folder));
      for (const issue of report.issues) io.err(formatIssue(issue));
      io.out(`Created ${made.id} ("${made.name}") in ${folder}: ${made.files.join(", ")}`);
      io.out("Next: edit the files, then `renderly-pack validate` the folder and open it in the");
      io.out("editor's Pack Studio. Guide: docs/packs/authoring.md");
      return report.ok ? 0 : 1;
    }
    case "validate": {
      if (positional.length === 0) return usage("give one or more pack folders or .zip files");
      const reports: ValidateReport[] = [];
      for (const target of positional)
        reports.push((await validateTarget(target, at(target), validateOptions)).report);
      const ok = reports.every((r) => r.ok);
      if (flags.has("json")) io.out(JSON.stringify({ ok, results: reports }, null, 2));
      else for (const report of reports) for (const line of formatReport(report)) io.out(line);
      return ok ? 0 : 1;
    }
    case "build": {
      const [folder] = positional;
      if (!folder || positional.length > 1) return usage("give one pack folder");
      const built = await buildPack(at(folder), at(text("out") ?? "dist"), validateOptions);
      for (const issue of built.issues) io.err(formatIssue(issue));
      if (!built.ok) {
        io.err(`${folder}: not valid, nothing was written`);
        return 1;
      }
      io.out(`${built.archivePath} (${built.info.archive.size} bytes)`);
      io.out(`${built.infoPath}`);
      io.out(`content hash ${built.info.hash}`);
      return 0;
    }
    case "preview": {
      const [folder] = positional;
      if (!folder || positional.length > 1) return usage("give one pack folder");
      const port = text("port") ?? process.env.PORT;
      if (port !== undefined && !/^\d+$/.test(port)) return usage("--port must be a number");
      const browser = text("browser");
      const result = await previewPack(at(folder), at(text("out") ?? "previews"), {
        ...validateOptions,
        ...(browser !== undefined ? { channel: browser } : {}),
        ...(port !== undefined ? { port: Number(port) } : {}),
        log: (line) => io.err(line),
      });
      for (const issue of result.issues) io.err(formatIssue(issue));
      if (result.items.length === 0 && !result.ok) {
        io.err(`${folder}: not valid, nothing was rendered`);
        return 1;
      }
      for (const item of result.items) {
        if (item.errors.length > 0) io.err(`FAIL ${item.key}: ${item.errors.join("; ")}`);
        else io.out(`${item.key}: ${item.webm}, ${item.webp} (${item.bytes} bytes)`);
      }
      return result.ok ? 0 : 1;
    }
    case "check": {
      const [root] = positional;
      if (!root || positional.length > 1) return usage("give the registry folder");
      const frameTime = text("frame-time") ?? "auto";
      if (!["auto", "skip", "only"].includes(frameTime))
        return usage("--frame-time must be auto, skip or only");
      const port = text("port") ?? process.env.PORT;
      const browser = text("browser");
      const base = text("base");
      const published = text("published");
      const out = at(text("out") ?? "registry-check");
      const report = await checkRegistry({
        root: at(root),
        out,
        frameTime: frameTime as "auto" | "skip" | "only",
        browser: !flags.has("no-browser"),
        builtin: flags.has("builtin"),
        ...(base !== undefined ? { base } : {}),
        ...(published !== undefined
          ? { published: /^https?:|^none$/.test(published) ? published : at(published) }
          : {}),
        ...(browser !== undefined ? { channel: browser } : {}),
        ...(port !== undefined ? { port: Number(port) } : {}),
        log: (line) => io.err(line),
      });
      const comment = commentMarkdown(
        report,
        previewLinksFor(text("preview-base"), process.env, text("preview-artifact")),
      );
      await writeFile(resolve(out, "comment.md"), comment);
      for (const pack of report.packs) {
        io.out(
          `${pack.ok ? "PASS" : "FAIL"} ${pack.id ? `${pack.id}@${pack.version}` : pack.folder}`,
        );
        for (const c of pack.checks) io.out(`  ${c.status.padEnd(7)} ${c.check}: ${c.detail}`);
      }
      if (report.packs.length === 0) io.out("no pack changed");
      io.out(`report: ${resolve(out, "report.json")}; comment: ${resolve(out, "comment.md")}`);
      return report.ok ? 0 : 1;
    }
    case "publish": {
      const [root] = positional;
      const cdn = text("cdn");
      if (!root || positional.length > 1 || !cdn)
        return usage("give the registry folder and --cdn");
      const list = (name: string) =>
        (text(name) ?? "")
          .split(",")
          .filter(Boolean)
          .map((d) => at(d));
      const key = process.env.RENDERLY_INDEX_SIGNING_KEY?.trim();
      const port = text("port") ?? process.env.PORT;
      const browser = text("browser");
      const date = text("date");
      const summary = await publishRegistry({
        root: at(root),
        cdn: at(cdn),
        builtin: list("builtin-packs"),
        previewsFrom: list("previews-from"),
        previews: !flags.has("no-previews"),
        ...(key ? { signingKey: key } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(browser !== undefined ? { channel: browser } : {}),
        ...(port !== undefined ? { port: Number(port) } : {}),
        log: (line) => io.err(line),
      });
      for (const problem of summary.problems) io.err(`refused: ${problem}`);
      if (!summary.ok) {
        io.err("nothing was published");
        return 1;
      }
      io.out(`published: ${summary.added.join(", ") || "nothing new"}`);
      io.out(`unchanged: ${summary.unchanged.length}`);
      for (const file of summary.written) io.out(`  ${file}`);
      if (!key) io.out("the index is not signed (no RENDERLY_INDEX_SIGNING_KEY)");
      return 0;
    }
    case "keygen": {
      const out = text("out");
      if (!out || positional.length > 0) return usage("give --out <dir>");
      const keys = await generateSigningKeys();
      const dir = at(out);
      await mkdir(dir, { recursive: true });
      await writeFile(
        resolve(dir, "index-signing.public.txt"),
        `${keys.publicKey}
`,
      );
      await writeFile(
        resolve(dir, "index-signing.private.txt"),
        `${keys.privateKey}
`,
        {
          mode: 0o600,
        },
      );
      io.out(`public key (registry.json and the app's settings): ${keys.publicKey}`);
      io.out(`private key written to ${resolve(dir, "index-signing.private.txt")}`);
      io.out(
        "Keep the private key secret: store it as the publish job's secret, then delete the file.",
      );
      return 0;
    }
    default:
      return usage(`unknown command "${command}"`);
  }
}
