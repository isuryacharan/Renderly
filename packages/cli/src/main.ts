// renderly-pack: the command line. `run` takes the arguments and returns the exit code, writing
// through `io`, so tests run it in-process; bin/renderly-pack.mjs runs it for real.
//
// Exit codes: 0 done (warnings allowed), 1 the pack has errors or a step failed, 2 bad usage.

import { isAbsolute, resolve } from "node:path";
import { buildPack } from "./build";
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
  renderly-pack help

Guide: docs/packs/authoring.md. Format: docs/packs/format.md.`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUED = new Set(["id", "name", "out", "browser", "port"]);
const SWITCHES = new Set(["json", "builtin"]);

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
    default:
      return usage(`unknown command "${command}"`);
  }
}
