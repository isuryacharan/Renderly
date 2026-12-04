// The pack catalogue (owner's request of 2026-11-30): what the app ships instead of the packs
// themselves. A small index lists every pack it can offer (id, version, content hash, archive)
// and every item in them (kind, name, category, tags, and for transitions what "add" needs), with
// a still and an animated preview where there is one. A pack's files are one zip archive each,
// fetched only when the pack is first used and then kept in the browser's pack cache; a copy
// whose files do not hash to the index's hash is refused, like any pinned copy (resolve.ts).
//
// `buildCatalogue` runs at build time (the editor's Vite plugin) and in tests; the rest runs in
// the app. No DOM, no network here.

import { z } from "zod";
import { packContentHash, sha256Of } from "./hash";
import { ITEM_TYPES, type ItemType } from "./manifest";
import type { PackFiles, PackPin } from "./resolve";
import { fileMapSource } from "./source";
import { validatePack } from "./validate";
import { zipSource } from "./zip";
import { writeZip } from "./zip-write";

export const CATALOGUE_FORMAT = "renderly-pack-index";
export const CATALOGUE_VERSION = 1;

const easing = z.union([z.string(), z.tuple([z.number(), z.number(), z.number(), z.number()])]);

const catalogueItem = z.object({
  /** `pack/item@version`, as uses name it. */
  key: z.string(),
  kind: z.enum(ITEM_TYPES),
  pack: z.string(),
  item: z.string(),
  version: z.string(),
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  /** Transitions: what adding one to a cut needs, so it can be added before its pack is here. */
  transition: z.object({ defaultDuration: z.number(), overlap: z.boolean(), easing }).optional(),
  /** A still of the item (URL relative to the index). */
  thumbnail: z.string().optional(),
  /** A short looping video of the item (URL relative to the index), fetched on hover only. */
  preview: z.string().optional(),
});

const cataloguePack = z.object({
  id: z.string(),
  version: z.string(),
  /** The content hash a copy must have (`packContentHash`). */
  hash: z.string(),
  name: z.string(),
  /** The app's own pack (`builtin.*`): never pinned by projects. */
  builtin: z.boolean(),
  /** The zip archive of the pack's files (URL relative to the index). */
  archive: z.string(),
  /** The archive's size in bytes. */
  size: z.number(),
  // Added for the registry (S3.7); optional, so indexes written before still read.
  /** The archive's own SHA-256 ("sha256-", base64), checked before it is opened. */
  sha256: z.string().optional(),
  /** SPDX licence and author's name, from pack.json (the store shows them). */
  license: z.string().optional(),
  author: z.string().optional(),
  /**
   * Set when the version was yanked (for safety or licensing): it stays downloadable for the
   * projects that pin it, but is not offered, and the app warns those projects.
   */
  yanked: z.object({ reason: z.string(), date: z.string() }).optional(),
});

const catalogueSchema = z.object({
  format: z.literal(CATALOGUE_FORMAT),
  formatVersion: z.literal(CATALOGUE_VERSION),
  packs: z.array(cataloguePack),
  items: z.array(catalogueItem),
});

export type CatalogueItem = z.output<typeof catalogueItem>;
export type CataloguePack = z.output<typeof cataloguePack>;
export type PackCatalogue = z.output<typeof catalogueSchema>;

/** Reads an index; null when it is not one (a broken or foreign file is never half-used). */
export function parseCatalogue(json: unknown): PackCatalogue | null {
  const parsed = catalogueSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export const catalogueItemKey = (pack: string, item: string, version: string) =>
  `${pack}/${item}@${version}`;

/** The archive's file name for a pack: `<id>@<version>.zip`. */
export const archiveName = (id: string, version: string) => `${id}@${version}.zip`;

export interface CatalogueSource {
  files: PackFiles;
  /** The app's own pack (`builtin.*` ids allowed). */
  builtin: boolean;
}

export interface CatalogueOptions {
  /**
   * Where a pack's archive goes, relative to the index. Default `archiveName` (`<id>@<version>.zip`,
   * the app's own catalogue); the registry's CDN uses `packs/<id>/<version>.zip`.
   */
  archivePath?: (id: string, version: string) => string;
}

export interface CatalogueBuild {
  index: PackCatalogue;
  /** Archives by their path relative to the index (`archivePath`; `archiveName` by default). */
  archives: Map<string, Uint8Array>;
  /** Packs that did not validate, with their problems (left out of the index). */
  problems: string[];
}

/**
 * Builds the index and the archives from packs' files. `media` names an item's still and
 * animated preview when it has them (URLs relative to the index). Items are listed in pack order,
 * then in each pack's item order.
 */
export async function buildCatalogue(
  sources: readonly CatalogueSource[],
  media: (
    pack: string,
    version: string,
    item: string,
  ) => {
    thumbnail?: string;
    preview?: string;
  } = () => ({}),
  options: CatalogueOptions = {},
): Promise<CatalogueBuild> {
  const archivePath = options.archivePath ?? archiveName;
  const index: PackCatalogue = {
    format: CATALOGUE_FORMAT,
    formatVersion: CATALOGUE_VERSION,
    packs: [],
    items: [],
  };
  const archives = new Map<string, Uint8Array>();
  const problems: string[] = [];
  for (const { files, builtin } of sources) {
    const result = await validatePack(fileMapSource(files), { allowBuiltin: builtin });
    if (!result.ok) {
      const errors = result.issues.filter((i) => i.severity === "error");
      problems.push(...errors.map((i) => `${i.file} ${i.path}: ${i.message}`));
      continue;
    }
    const { manifest, items } = result.pack;
    if (index.packs.some((p) => p.id === manifest.id && p.version === manifest.version)) {
      problems.push(`${manifest.id}@${manifest.version} is listed twice`);
      continue;
    }
    const ordered = Object.fromEntries(
      Object.keys(files)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((path) => [path, files[path] as Uint8Array]),
    );
    const archive = await writeZip(ordered);
    const name = archivePath(manifest.id, manifest.version);
    archives.set(name, archive);
    index.packs.push({
      id: manifest.id,
      version: manifest.version,
      hash: await packContentHash(fileMapSource(files)),
      name: manifest.name,
      builtin,
      archive: name,
      size: archive.byteLength,
      sha256: await sha256Of(archive),
      license: manifest.license,
      author: manifest.author.name,
    });
    for (const loaded of items) {
      const def = loaded.def;
      index.items.push({
        key: catalogueItemKey(manifest.id, def.id, manifest.version),
        kind: loaded.type,
        pack: manifest.id,
        item: def.id,
        version: manifest.version,
        name: def.name,
        ...(def.description ? { description: def.description } : {}),
        ...(def.category ? { category: def.category } : {}),
        ...(def.tags ? { tags: [...def.tags] } : {}),
        ...(loaded.type === "transition"
          ? {
              transition: {
                defaultDuration: loaded.def.defaultDuration,
                overlap: loaded.def.overlap,
                easing: loaded.def.easing,
              },
            }
          : {}),
        ...media(manifest.id, manifest.version, def.id),
      });
    }
  }
  return { index, archives, problems };
}

/** The pin a catalogue pack's copies must match. */
export const cataloguePin = (pack: CataloguePack): PackPin => ({
  id: pack.id,
  version: pack.version,
  hash: pack.hash,
});

/** Every file of a pack archive, by path (refuses what the zip reader refuses). */
export async function filesFromArchive(archive: Uint8Array): Promise<PackFiles> {
  const source = await zipSource(archive);
  const out: Record<string, Uint8Array> = {};
  for (const path of (await source.files()).keys()) out[path] = await source.read(path);
  return out;
}

/** Items of a kind ("effect", "transition", "filter"). */
export const itemsOfKind = (catalogue: PackCatalogue, kind: ItemType) =>
  catalogue.items.filter((i) => i.kind === kind);
