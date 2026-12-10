// The pack catalogue (owner's request of 2026-11-30): what the app ships instead of the packs
// themselves. A small index lists every pack it can offer (id, version, content hash, archive)
// and every item in them (kind, name, category, tags, and for transitions what "add" needs), with
// a still and an animated preview where there is one. A pack's files are one zip archive each,
// fetched only when the pack is first used and then kept in the browser's pack cache; a copy
// whose files do not hash to the index's hash is refused, like any pinned copy (resolve.ts).
//
// `buildCatalogue` runs at build time (the editor's Vite plugin) and in tests; the rest runs in
// the app. No DOM, no network here.

import { z } from "./zod";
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
  /**
   * The item's own kind where it has one (S3.10): an animation preset's in, out or combo, a curve
   * preset's speed or easing, a sticker's image, animated or lottie, a text animation's in, out
   * or loop (S4.5).
   */
  variant: z.string().optional(),
  /** A still of the item (URL relative to the index). */
  thumbnail: z.string().optional(),
  /** A short looping video of the item (URL relative to the index), fetched on hover only. */
  preview: z.string().optional(),
  /** The item's own licence and credit line, when it overrides its pack's (store field, S3.8). */
  license: z.string().optional(),
  attribution: z.string().optional(),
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
  // Store fields (S3.8): optional, so an index without them (the app's own, an older one) still
  // reads. A store index fills them from each pack's `pack.json`; the registry (S3.7) adds the
  // rest.
  description: z.string().optional(),
  author: z.object({ name: z.string(), url: z.string().optional() }).optional(),
  /** SPDX licence of the pack (`pack.json`). */
  license: z.string().optional(),
  /** The credit line the licence asks for (CC-BY-4.0). */
  attribution: z.string().optional(),
  homepage: z.string().optional(),
  /** Categories and tags for the pack as a whole (the registry may set them; items have theirs). */
  categories: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  /** When this version was published (ISO 8601 date), set by the registry. */
  published: z.string().optional(),
  /**
   * Withdrawn for safety or licensing reasons (spec §8.1): never offered for install or update;
   * projects that pin it still open (their copy is in their folder) and are warned.
   */
  yanked: z.boolean().optional(),
  yankedReason: z.string().optional(),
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

export interface CatalogueBuild {
  index: PackCatalogue;
  /** Archives by file name (`archiveName`). */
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
  store: {
    /**
     * Fill the store fields (author, licence, credit line, description) from each pack's manifest
     * and items: a store's index has them; the app's own index stays small without them.
     */
    fields?: boolean;
    /** More fields for a pack's entry (a publish date, a yanked flag). */
    extra?: (id: string, version: string) => Partial<CataloguePack>;
  } = {},
): Promise<CatalogueBuild> {
  const extra = store.extra ?? (() => ({}));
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
    const name = archiveName(manifest.id, manifest.version);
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
      ...(!store.fields || builtin
        ? {}
        : {
            ...(manifest.description ? { description: manifest.description } : {}),
            author: { ...manifest.author },
            license: manifest.license,
            ...(manifest.attribution ? { attribution: manifest.attribution } : {}),
            ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
          }),
      ...extra(manifest.id, manifest.version),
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
        ...(store.fields && def.license ? { license: def.license } : {}),
        ...(store.fields && def.attribution ? { attribution: def.attribution } : {}),
        ...(loaded.type === "animation" ||
        loaded.type === "curve" ||
        loaded.type === "sticker" ||
        loaded.type === "textAnimation"
          ? { variant: loaded.def.kind }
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
