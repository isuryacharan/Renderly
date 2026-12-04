// Publishing a pack index (S3.7, docs/decisions/0010-registry.md): the one way an index is made.
// The registry's publish job (`renderly-pack publish`) and the app's own catalogue
// (apps/editor/packs/plugin.ts, for `builtin.*` and the example packs) both call
// `publishCatalogue`, so an index, its archives, its search index and its signature are always
// made the same way.
//
// Publishing adds, it never changes: given the index already published, every `id@version` in
// it is kept as it is (its archive is already on the CDN), a source whose files differ from a
// published version is refused (a version is immutable: fixes are new versions, AGENTS rule 7),
// and only new versions produce archives. `packs` lists every version ever published; `items`
// lists the items of each pack's newest version that is not yanked, the one the store offers.
//
// The search index (`search.json`) is small and static: each offered item's words (name,
// description, category, tags, pack name, author), lowercased, so a store without a server can
// search by prefix.
//
// No DOM, no network, no file system here: inputs are file maps, outputs are paths and bytes.

import {
  buildCatalogue,
  CATALOGUE_FORMAT,
  CATALOGUE_VERSION,
  type CatalogueItem,
  type CataloguePack,
  type CatalogueSource,
  filesFromArchive,
  type PackCatalogue,
} from "./catalogue";
import { matchesPin } from "./resolve";
import { signIndex, SIGNATURE_FILE } from "./signature";
import { compareVersions, parseVersion } from "./version";

export const INDEX_FILE = "index.json";
export const SEARCH_FILE = "search.json";
export const SEARCH_FORMAT = "renderly-pack-search";
export const SEARCH_FORMAT_VERSION = 1;

/** A yanked version, as the registry's `yanked.json` lists it. */
export interface YankEntry {
  id: string;
  version: string;
  reason: string;
  /** YYYY-MM-DD. */
  date: string;
}

export interface SearchIndex {
  format: typeof SEARCH_FORMAT;
  formatVersion: typeof SEARCH_FORMAT_VERSION;
  /** Every offered item and its words, in index order. */
  items: { key: string; words: string[] }[];
}

export interface PublishInput {
  sources: readonly CatalogueSource[];
  /**
   * Fill the store fields (author, licence, credit line, description; S3.8) and stamp new
   * versions with `published`: a store index. The app's own catalogue leaves them out.
   */
  store?: boolean;
  /** The publish date of new versions (YYYY-MM-DD); today by default. */
  date?: string;
  /** The index already published (null or absent for the first publish, or the app's own). */
  previous?: PackCatalogue | null;
  yanked?: readonly YankEntry[];
  /** An item's still and preview, as for `buildCatalogue`. */
  media?: (pack: string, version: string, item: string) => { thumbnail?: string; preview?: string };
  /** Signs the index (`signIndex`) when given: the private key, PKCS #8 base64. */
  signingKey?: string;
  /**
   * A published archive, for an older version offered again after a newer one was yanked (its
   * items are read back from it). Checked against the version's content hash.
   */
  archiveOf?: (pack: CataloguePack) => Promise<Uint8Array | null>;
}

export interface PublishOutput {
  index: PackCatalogue;
  search: SearchIndex;
  /**
   * The files to write, by path relative to the index: `index.json`, `search.json`, the
   * signature when signed, and the archives of new versions only.
   */
  files: Map<string, Uint8Array>;
  /** `id@version` of the versions this publish adds. */
  added: string[];
  /** Sources that are already published with the same files (nothing to do). */
  unchanged: string[];
  /** Why sources were refused (invalid, or a published version with other files). */
  problems: string[];
}

const encoder = new TextEncoder();
const versionKey = (p: { id: string; version: string }) => `${p.id}@${p.version}`;

function newer(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  return va && vb ? compareVersions(va, vb) : a < b ? -1 : a > b ? 1 : 0;
}

/** Lowercased words of a text (letters and digits of any script), each once. */
export function searchWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
}

export function buildSearchIndex(index: PackCatalogue): SearchIndex {
  const packs = new Map(index.packs.map((p) => [versionKey(p), p]));
  return {
    format: SEARCH_FORMAT,
    formatVersion: SEARCH_FORMAT_VERSION,
    items: index.items.map((item) => {
      const pack = packs.get(versionKey({ id: item.pack, version: item.version }));
      const text = [
        item.name,
        item.description ?? "",
        item.category ?? "",
        ...(item.tags ?? []),
        item.kind,
        pack?.name ?? "",
        pack?.author?.name ?? "",
      ].join(" ");
      return { key: item.key, words: searchWords(text) };
    }),
  };
}

export function parseSearchIndex(json: unknown): SearchIndex | null {
  if (typeof json !== "object" || json === null) return null;
  const s = json as Partial<SearchIndex>;
  if (s.format !== SEARCH_FORMAT || s.formatVersion !== SEARCH_FORMAT_VERSION) return null;
  if (!Array.isArray(s.items)) return null;
  const ok = s.items.every(
    (i) =>
      typeof i?.key === "string" &&
      Array.isArray(i.words) &&
      i.words.every((w) => typeof w === "string"),
  );
  return ok ? (s as SearchIndex) : null;
}

/** Keys of the items matching every word of `query` (each a prefix of one of their words). */
export function searchItems(search: SearchIndex, query: string): string[] {
  const wanted = searchWords(query);
  if (wanted.length === 0) return search.items.map((i) => i.key);
  return search.items
    .filter((item) => wanted.every((w) => item.words.some((word) => word.startsWith(w))))
    .map((i) => i.key);
}

async function itemsFromArchive(
  pack: CataloguePack,
  input: PublishInput,
): Promise<CatalogueItem[] | null> {
  const archive = await input.archiveOf?.(pack).catch(() => null);
  if (!archive) return null;
  const files = await filesFromArchive(archive).catch(() => null);
  if (!files || !(await matchesPin(pack, files))) return null;
  const built = await buildCatalogue([{ files, builtin: pack.builtin }], input.media, {
    fields: input.store === true,
  });
  return built.index.items;
}

/** Pack versions in a stable order: id, then version (oldest first). */
const byIdThenVersion = (a: CataloguePack, b: CataloguePack) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : newer(a.version, b.version);

/**
 * Builds what a publish writes: the merged index (previous versions kept, new ones added, yanks
 * applied), the search index, the signature and the new archives.
 */
export async function publishCatalogue(input: PublishInput): Promise<PublishOutput> {
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const built = await buildCatalogue(input.sources, input.media, {
    fields: input.store === true,
    ...(input.store ? { extra: () => ({ published: date }) } : {}),
  });
  const problems = [...built.problems];
  const previous = input.previous ?? null;
  const published = new Map((previous?.packs ?? []).map((p) => [versionKey(p), p]));
  const added: string[] = [];
  const unchanged: string[] = [];
  const files = new Map<string, Uint8Array>();
  /** Every version in the new index, and where its items come from. */
  const packs = new Map<string, CataloguePack>();
  const itemsOf = new Map<string, CatalogueItem[]>();
  for (const pack of previous?.packs ?? []) packs.set(versionKey(pack), pack);
  for (const item of previous?.items ?? []) {
    const key = versionKey({ id: item.pack, version: item.version });
    itemsOf.set(key, [...(itemsOf.get(key) ?? []), item]);
  }
  for (const pack of built.index.packs) {
    const key = versionKey(pack);
    const before = published.get(key);
    const items = built.index.items.filter((i) => i.pack === pack.id && i.version === pack.version);
    if (before) {
      if (before.hash !== pack.hash) {
        problems.push(
          `${key} is already published and a version never changes: its files differ from the published copy (${before.hash}). Give the pack a new version.`,
        );
        continue;
      }
      unchanged.push(key);
      // The published entry stays as it was; its items are refreshed from the source (stills
      // and previews may have been added since).
      itemsOf.set(key, items);
      continue;
    }
    const archive = built.archives.get(pack.archive);
    if (!archive) throw new Error(`no archive for ${key}`);
    packs.set(key, pack);
    itemsOf.set(key, items);
    files.set(pack.archive, archive);
    added.push(key);
  }
  // Yanks come from the registry's list every time (removing an entry un-yanks the version).
  const yanks = new Map((input.yanked ?? []).map((y) => [versionKey(y), y]));
  for (const [key, pack] of packs) {
    const rest = { ...pack };
    delete rest.yanked;
    delete rest.yankedReason;
    const yank = yanks.get(key);
    packs.set(
      key,
      yank ? { ...rest, yanked: true, yankedReason: `${yank.reason} (yanked ${yank.date})` } : rest,
    );
  }
  for (const key of yanks.keys())
    if (!packs.has(key)) problems.push(`yanked.json names ${key}, which is not published`);

  // Order: with no previous index, the sources' order (the app's own catalogue keeps its order);
  // otherwise by id then version, so the published index changes only where packs changed.
  const ordered = previous ? [...packs.values()].sort(byIdThenVersion) : [...packs.values()];
  // The version each pack offers: its newest that is not yanked.
  const offered = new Map<string, CataloguePack>();
  for (const pack of ordered) {
    if (pack.yanked) continue;
    const best = offered.get(pack.id);
    if (!best || newer(pack.version, best.version) > 0) offered.set(pack.id, pack);
  }
  const items: CatalogueItem[] = [];
  for (const pack of ordered) {
    if (offered.get(pack.id) !== pack) continue;
    let list = itemsOf.get(versionKey(pack));
    // An older version offered again (the newer one was yanked): the index lists only offered
    // items, so its items are read back from its published archive.
    if (!list) {
      list = (await itemsFromArchive(pack, input)) ?? undefined;
      if (!list) problems.push(`the items of ${versionKey(pack)} could not be read back`);
    }
    items.push(...(list ?? []));
  }
  const index: PackCatalogue = {
    format: CATALOGUE_FORMAT,
    formatVersion: CATALOGUE_VERSION,
    packs: ordered,
    items,
  };
  const search = buildSearchIndex(index);
  const indexBytes = encoder.encode(JSON.stringify(index));
  files.set(INDEX_FILE, indexBytes);
  files.set(SEARCH_FILE, encoder.encode(JSON.stringify(search)));
  if (input.signingKey) files.set(SIGNATURE_FILE, await signIndex(indexBytes, input.signingKey));
  return { index, search, files, added, unchanged, problems };
}
