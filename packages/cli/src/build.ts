// `renderly-pack build`: validates a pack folder, then writes `<id>@<version>.zip` (our own
// `writeZip`: files in path order, a fixed date, so the same files always give the same bytes)
// and `<id>@<version>.json` beside it: the pack's content hash (`packContentHash`, what a project
// pins), the archive's SHA-256 and size, and every file's size and SHA-256. Hashes are written as
// "sha256-" and base64, like the content hash.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  archiveName,
  fileMapSource,
  packContentHash,
  type PackIssue,
  validatePack,
  type ValidateOptions,
  writeZip,
} from "@renderly/packs";
import { folderSource } from "./fs-source";

export const BUILD_FORMAT = "renderly-pack-build";
export const BUILD_FORMAT_VERSION = 1;

export interface BuildInfo {
  format: typeof BUILD_FORMAT;
  formatVersion: typeof BUILD_FORMAT_VERSION;
  id: string;
  version: string;
  /** The pack's content hash, as projects pin it. */
  hash: string;
  archive: { file: string; size: number; sha256: string };
  files: { path: string; size: number; sha256: string }[];
}

export type BuildResult =
  | { ok: true; info: BuildInfo; archivePath: string; infoPath: string; issues: PackIssue[] }
  | { ok: false; issues: PackIssue[] };

export const sha256 = (data: Uint8Array) =>
  `sha256-${createHash("sha256").update(data).digest("base64")}`;

export async function buildPack(
  folder: string,
  outDir: string,
  options: ValidateOptions = {},
): Promise<BuildResult> {
  const source = await folderSource(folder);
  const result = await validatePack(source, options);
  if (!result.ok) return { ok: false, issues: result.issues };
  const { id, version } = result.pack.manifest;
  const paths = [...(await source.files()).keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files: Record<string, Uint8Array> = {};
  for (const path of paths) files[path] = await source.read(path);
  const archive = await writeZip(files);
  const name = archiveName(id, version);
  const info: BuildInfo = {
    format: BUILD_FORMAT,
    formatVersion: BUILD_FORMAT_VERSION,
    id,
    version,
    hash: await packContentHash(fileMapSource(files)),
    archive: { file: name, size: archive.byteLength, sha256: sha256(archive) },
    files: paths.map((path) => {
      const data = files[path] as Uint8Array;
      return { path, size: data.byteLength, sha256: sha256(data) };
    }),
  };
  await mkdir(outDir, { recursive: true });
  const archivePath = join(outDir, name);
  const infoPath = join(outDir, `${id}@${version}.json`);
  await writeFile(archivePath, archive);
  await writeFile(infoPath, `${JSON.stringify(info, null, 2)}\n`);
  return { ok: true, info, archivePath, infoPath, issues: result.issues };
}
