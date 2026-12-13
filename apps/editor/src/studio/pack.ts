// Pack Studio's reading of a pack in development (S3.6). Pure apart from hashing, so it is tested
// without a browser.
//
// A pack in development is validated by the same validator as any other (`validatePack` through
// `loadPackFromFiles`), and its effect and transition items become the data the engine runs. Each
// item is given a development version (`1.0.0+studio`): its key (`pack/item@1.0.0+studio`) can
// never be the key of an installed copy, so drawing it never replaces what a project's clips use,
// and it is never pinned, cached or copied into a project.

import {
  effectDataKey,
  effectItemsOf,
  transitionItemsOf,
  type EffectItemData,
} from "@renderly/engine";
import {
  fileMapSource,
  loadPackFromFiles,
  mapEffectValues,
  packContentHash,
  type Param,
  type PackIssue,
} from "@renderly/packs";
import type { EffectParamValue } from "@renderly/core";

/** What marks an item's version as Pack Studio's own. */
export const DEVELOPMENT = "+studio";

export type PackRead =
  | { ok: true; id: string; name: string; items: EffectItemData[]; issues: PackIssue[] }
  | { ok: false; issues: PackIssue[] };

/** Transitions need two pictures and generators none: both show on the sample only. */
export const sampleOnly = (item: EffectItemData | null) =>
  item?.kind === "transition" || item?.kind === "generator";

/** The item as Pack Studio runs it: the same data under a development version. */
export function developmentItem(item: EffectItemData): EffectItemData {
  return item.version.endsWith(DEVELOPMENT)
    ? item
    : { ...item, version: `${item.version}${DEVELOPMENT}` };
}

/**
 * Validates a pack's files and returns its effects, generators and transitions as Pack Studio runs them, or
 * every problem the validator found (the warnings too, when it loads).
 */
export async function readPack(files: Readonly<Record<string, Uint8Array>>): Promise<PackRead> {
  // The app's own packs (`builtin.*`) are developed here too: they are never pinned anyway.
  const result = await loadPackFromFiles(files, { allowBuiltin: true });
  if (!result.ok) return { ok: false, issues: result.issues };
  const hash = await packContentHash(fileMapSource(files));
  const items = [
    ...effectItemsOf(result.pack, hash, files),
    ...transitionItemsOf(result.pack, hash),
  ].map(developmentItem);
  return {
    ok: true,
    id: result.pack.manifest.id,
    name: result.pack.manifest.name,
    items,
    issues: result.issues,
  };
}

/** A problem as one line: `effects/a/a.frag line 3 $.passes[0]: message`. */
export function issueLine(issue: PackIssue): string {
  const where = [issue.file, issue.line ? `line ${issue.line}` : "", issue.path]
    .filter(Boolean)
    .join(" ");
  return `${where}: ${issue.message}`;
}

/**
 * The runtime's message for an item that does not compile ("Name (key) cannot run: file line 3:
 * reason; file line 9: reason") as one problem per line, the item's name left out.
 */
export function compileProblems(message: string): string[] {
  const at = message.indexOf(" cannot run: ");
  const body = at >= 0 ? message.slice(at + " cannot run: ".length) : message;
  return body
    .split("; ")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A cheap fingerprint of a folder's files: what changed when it changes. */
export function folderSignature(
  files: Iterable<{ path: string; size: number; modified: number }>,
): string {
  return [...files]
    .map((f) => `${f.path}:${f.size}:${f.modified}`)
    .sort()
    .join("\n");
}

/**
 * The values kept for an item after a reload, as "Update this clip" maps them: a value that still
 * fits its parameter's new declaration is kept, the rest go back to their defaults (left out).
 */
export function keptValues(
  params: readonly Param[],
  values: Readonly<Record<string, EffectParamValue>>,
): Record<string, EffectParamValue> {
  return mapEffectValues(params, { params: values }).params as Record<string, EffectParamValue>;
}

export { effectDataKey };
