// `renderly-pack new <type> <folder>`: copies a template into a new folder and gives the pack its
// own id and name. Templates are plain folders, one per item type, in packages/cli/templates/;
// each is a complete pack that validates as it is. The types are whatever folders are there, so
// adding a template for a new item type needs no code here: only `pack.json`'s `id` and `name`
// are rewritten, the rest is copied byte for byte (dot-files skipped, as the loaders skip them).

import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSkipped, PACK_ID_PATTERN } from "@renderly/packs";

export const TEMPLATES = fileURLToPath(new URL("../templates/", import.meta.url));

/** The item types there are templates for, in name order. */
export async function templateTypes(templates = TEMPLATES): Promise<string[]> {
  const entries = await readdir(templates, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && !isSkipped(e.name))
    .map((e) => e.name)
    .sort();
}

/** A pack id from a folder name: `local.<words-joined-by-dashes>`. */
export function idFromFolder(folder: string): string {
  const slug = basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `local.${slug || "my-pack"}`;
}

/** A display name from a folder name: "my-glow" → "My glow". */
export function nameFromFolder(folder: string): string {
  const words = basename(folder)
    .replace(/[-_.]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (!words) return "My pack";
  return (words[0] as string).toUpperCase() + words.slice(1);
}

export interface NewOptions {
  id?: string;
  name?: string;
  templates?: string;
}

export type NewResult =
  { ok: true; id: string; name: string; files: string[] } | { ok: false; message: string };

async function copyTree(from: string, to: string, prefix: string, out: string[]): Promise<void> {
  await mkdir(to, { recursive: true });
  const entries = await readdir(from, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (isSkipped(entry.name)) continue;
    if (entry.isDirectory())
      await copyTree(join(from, entry.name), join(to, entry.name), `${prefix}${entry.name}/`, out);
    else if (entry.isFile()) {
      await copyFile(join(from, entry.name), join(to, entry.name));
      out.push(prefix + entry.name);
    }
  }
}

export async function newPack(
  type: string,
  folder: string,
  options: NewOptions = {},
): Promise<NewResult> {
  const templates = options.templates ?? TEMPLATES;
  const types = await templateTypes(templates);
  if (!types.includes(type))
    return { ok: false, message: `no template for "${type}"; there are: ${types.join(", ")}` };
  const id = options.id ?? idFromFolder(folder);
  if (!PACK_ID_PATTERN.test(id) || id.length > 64 || id.startsWith("builtin."))
    return {
      ok: false,
      message: `"${id}" is not a pack id: use reverse-dotted lowercase words, such as "yourname.glow" (builtin. is reserved)`,
    };
  const name = (options.name ?? nameFromFolder(folder)).trim();
  if (name.length === 0 || name.length > 60)
    return { ok: false, message: "the name must be 1 to 60 characters" };
  const existing = await stat(folder).catch(() => null);
  if (existing && (!existing.isDirectory() || (await readdir(folder)).length > 0))
    return { ok: false, message: `${folder} already exists and is not an empty folder` };
  const files: string[] = [];
  await copyTree(join(templates, type), folder, "", files);
  const manifestPath = join(folder, "pack.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  manifest.id = id;
  manifest.name = name;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, id, name, files };
}
