// `renderly-pack preview <folder>`: renders each item of a pack as the library shows it (a looping
// WebM and a still WebP, the same settings and footage as the app's own previews) with the real
// compositor in a headless installed browser, into `<out>/<id>@<version>/<item>.webm|.webp`.
// The pack is validated first; the files are written outside the pack, so its hash is unchanged.

import { mkdir, writeFile } from "node:fs/promises";
import { type PackIssue, validatePack, type ValidateOptions } from "@renderly/packs";
import { folderSource } from "./fs-source";
import { openPreviews, previewPaths, type PreviewOptions } from "./previews";

export interface PreviewResult {
  ok: boolean;
  issues: PackIssue[];
  /** Per item: where its files went and their sizes, or why it failed. */
  items: { key: string; webm?: string; webp?: string; bytes?: number; errors: string[] }[];
}

export async function previewPack(
  folder: string,
  outDir: string,
  options: PreviewOptions & ValidateOptions = {},
): Promise<PreviewResult> {
  const source = await folderSource(folder);
  const result = await validatePack(source, options);
  if (!result.ok) return { ok: false, issues: result.issues, items: [] };
  const files: Record<string, Uint8Array> = {};
  for (const path of (await source.files()).keys()) files[path] = await source.read(path);
  const session = await openPreviews(options);
  const items: PreviewResult["items"] = [];
  try {
    const keys = await session.add(files, options.allowBuiltin === true);
    for (const key of keys) {
      const rendered = await session.render(key);
      if (rendered.errors.length > 0) {
        items.push({ key, errors: rendered.errors });
        continue;
      }
      const paths = previewPaths(outDir, key);
      await mkdir(paths.dir, { recursive: true });
      await writeFile(paths.webm, rendered.webm);
      await writeFile(paths.webp, rendered.webp);
      items.push({
        key,
        webm: paths.webm,
        webp: paths.webp,
        bytes: rendered.webm.byteLength + rendered.webp.byteLength,
        errors: [],
      });
    }
    const pageErrors = session.pageErrors();
    if (pageErrors.length > 0) items.push({ key: "(page)", errors: pageErrors });
  } finally {
    await session.close();
  }
  return { ok: items.every((i) => i.errors.length === 0), issues: result.issues, items };
}
