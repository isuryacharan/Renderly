// `renderly-pack validate`: the app's own validator (`validatePack` from @renderly/packs) over a
// folder on disk or a zip archive, so the CLI, the app and the registry's CI always agree.

import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  loadPackFromArchive,
  type PackIssue,
  validatePack,
  type ValidateOptions,
  type ValidateResult,
} from "@renderly/packs";
import { folderSource } from "./fs-source";

export interface ValidateReport {
  /** The folder or archive, as given. */
  target: string;
  kind: "folder" | "archive" | "missing";
  /** No errors (warnings allowed). */
  ok: boolean;
  /** The pack, when it validated. */
  pack?: {
    id: string;
    version: string;
    name: string;
    items: { type: string; id: string; path: string }[];
  };
  issues: PackIssue[];
}

/** Validates a folder or a `.zip`, exactly as the app does. */
export async function validateTarget(
  target: string,
  resolved: string,
  options: ValidateOptions = {},
): Promise<{ report: ValidateReport; result: ValidateResult | null }> {
  const info = await stat(resolved).catch(() => null);
  if (!info) {
    const issue: PackIssue = {
      file: target,
      path: "",
      message: "does not exist",
      severity: "error",
    };
    return { report: { target, kind: "missing", ok: false, issues: [issue] }, result: null };
  }
  const result = info.isDirectory()
    ? await validatePack(await folderSource(resolved), options)
    : await loadPackFromArchive(await openAsBlob(resolved), {
        ...options,
        name: basename(resolved),
      });
  const kind = info.isDirectory() ? "folder" : "archive";
  const report: ValidateReport = { target, kind, ok: result.ok, issues: result.issues };
  if (result.ok) {
    const { manifest, items } = result.pack;
    report.pack = {
      id: manifest.id,
      version: manifest.version,
      name: manifest.name,
      items: items.map((item) => ({ type: item.type, id: item.def.id, path: item.path })),
    };
  }
  return { report, result };
}

/** One issue as a line: `error   effects/glow/glow.frag:3 $.passes[0] — message`. */
export function formatIssue(issue: PackIssue): string {
  const where = `${issue.file || "(pack)"}${issue.line !== undefined ? `:${issue.line}` : ""}`;
  const path = issue.path ? ` ${issue.path}` : "";
  return `${issue.severity.padEnd(7)} ${where}${path} — ${issue.message}`;
}

export function formatReport(report: ValidateReport): string[] {
  const errors = report.issues.filter((i) => i.severity === "error").length;
  const warnings = report.issues.length - errors;
  const lines = report.issues.map(formatIssue);
  const counts = `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`;
  if (report.pack) {
    const items = report.pack.items.length;
    lines.push(
      `${report.target}: ${report.pack.id}@${report.pack.version}, ${items} item${items === 1 ? "" : "s"}, valid (${counts})`,
    );
  } else lines.push(`${report.target}: not valid (${counts})`);
  return lines;
}
