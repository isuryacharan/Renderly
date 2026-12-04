// The pack store's side of the catalogue (S3.8, spec §8.1). A store publishes the same index the
// app serves for its own packs (`renderly-pack-index`, catalogue.ts), with the optional store
// fields filled (author, licence, credit line, categories, tags, publish date, `yanked`), one
// immutable archive per pack version, and the items' stills and previews. Several versions of a
// pack are several entries with the same id.
//
// This file has what the app and the web store share: grouping entries into packs with their
// versions, search, updates, credits, and the store as a pack shelf. No DOM; the network is
// whatever `fetch` the caller hands in.
//
// Trust: the index is the store's word on which archive hashes to accept, so it is signed
// (S3.7, signature.ts): `verifyIndex` checks the registry's Ed25519 signature over its exact
// bytes against the public keys the app trusts, and refuses an unsigned or badly signed index
// whenever a key is configured. Archives are then checked twice: their own SHA-256 before they
// are opened (`sha256` in the index), and their files against the content hash (`resolvePack`).

import {
  filesFromArchive,
  parseCatalogue,
  type CatalogueItem,
  type CataloguePack,
  type PackCatalogue,
} from "./catalogue";
import type { ItemType, PackManifest } from "./manifest";
import { sha256Of } from "./hash";
import type { PackPin, PackShelf } from "./resolve";
import { verifyIndexSignature } from "./signature";
import { compareVersions, parseVersion } from "./version";

/** The index's file name in a store. */
export const STORE_INDEX = "index.json";
/** The index's detached signature, next to it (signature.ts, `SIGNATURE_FILE`). */
export const STORE_SIGNATURE = "index.json.sig";

export type IndexCheck = { ok: true } | { ok: false; reason: string };

/**
 * The registry's signature check (S3.7): `bytes` are the index exactly as served, `signature`
 * the bytes of `index.json.sig` (null when the store has none), `trustedKeys` the Ed25519 public
 * keys (base64) the app trusts. With a key configured, an unsigned index, a signature by another
 * key and an index changed after signing are all refused. With none configured (a build made
 * without one, as before the registry had a key) every index passes and the archive hashes are
 * the only check. Never throws.
 */
export async function verifyIndex(
  bytes: Uint8Array,
  signature: Uint8Array | null,
  trustedKeys: readonly string[] = [],
): Promise<IndexCheck> {
  if (trustedKeys.length === 0) return { ok: true };
  const check = await verifyIndexSignature(bytes, signature, trustedKeys);
  return check.ok ? { ok: true } : { ok: false, reason: check.reason };
}

/** Reads a store index from its bytes, after `verifyIndex`; why not when it cannot be used. */
export async function readStoreIndex(
  bytes: Uint8Array,
  signature: Uint8Array | null = null,
  trustedKeys: readonly string[] = [],
): Promise<{ ok: true; index: PackCatalogue } | { ok: false; reason: string }> {
  const check = await verifyIndex(bytes, signature, trustedKeys);
  if (!check.ok) return check;
  return parseStoreIndex(bytes);
}

/**
 * Reads an index without checking a signature: only for a copy this browser kept after it
 * passed `verifyIndex` (the store offline).
 */
export function parseStoreIndex(
  bytes: Uint8Array,
): { ok: true; index: PackCatalogue } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { ok: false, reason: "it is not JSON" };
  }
  const index = parseCatalogue(json);
  return index ? { ok: true, index } : { ok: false, reason: "it is not a pack index" };
}

/** A pack as the store shows it: every version the index lists, and the one offered. */
export interface StorePack {
  id: string;
  /** The version offered for install: the newest not yanked (else the newest, marked yanked). */
  latest: CataloguePack;
  /** Every version, newest first (yanked ones included, flagged). */
  versions: CataloguePack[];
  /** The items of the offered version. */
  items: CatalogueItem[];
  /** The kinds of item it has, in item order. */
  kinds: ItemType[];
}

const newestFirst = (a: CataloguePack, b: CataloguePack) => {
  const va = parseVersion(a.version);
  const vb = parseVersion(b.version);
  return va && vb ? compareVersions(vb, va) : 0;
};

/** The index's packs grouped by id, in the order the index first lists them; `builtin.*` left out. */
export function storePacks(index: PackCatalogue): StorePack[] {
  const byId = new Map<string, CataloguePack[]>();
  for (const pack of index.packs) {
    if (pack.builtin) continue;
    byId.set(pack.id, [...(byId.get(pack.id) ?? []), pack]);
  }
  return [...byId].map(([id, list]) => {
    const versions = [...list].sort(newestFirst);
    const latest = versions.find((v) => !v.yanked) ?? (versions[0] as CataloguePack);
    const items = index.items.filter((i) => i.pack === id && i.version === latest.version);
    return { id, latest, versions, items, kinds: [...new Set(items.map((i) => i.kind))] };
  });
}

export interface StoreQuery {
  /** Words that must each start a word of the name, description, author, a tag or category. */
  query?: string;
  /** Only packs with an item of this kind. */
  kind?: ItemType | null;
  /** Only packs with an item in this category. */
  category?: string | null;
}

/** The categories of a pack's offered version. */
export const packCategories = (pack: StorePack) =>
  [
    ...new Set([
      ...(pack.latest.categories ?? []),
      ...pack.items.flatMap((i) => (i.category ? [i.category] : [])),
    ]),
  ].sort();

/** Search and filters, in the store's order. */
export function searchStore(packs: readonly StorePack[], q: StoreQuery): StorePack[] {
  const words = (q.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return packs.filter((pack) => {
    if (q.kind && !pack.kinds.includes(q.kind)) return false;
    if (q.category && !packCategories(pack).includes(q.category)) return false;
    if (words.length === 0) return true;
    const text = [
      pack.latest.name,
      pack.latest.description ?? "",
      pack.latest.author?.name ?? "",
      pack.id,
      ...packCategories(pack),
      ...(pack.latest.tags ?? []),
      ...pack.items.flatMap((i) => [i.name, ...(i.tags ?? [])]),
    ]
      .join(" ")
      .toLowerCase();
    const starts = text.split(/[\s.\-/]+/);
    return words.every((w) => starts.some((s) => s.startsWith(w)));
  });
}

/** The newest version of a pack past `version` that is not yanked: an update, if there is one. */
export function updateFor(index: PackCatalogue, pin: PackPin): CataloguePack | undefined {
  const current = parseVersion(pin.version);
  if (!current) return undefined;
  let best: CataloguePack | undefined;
  for (const pack of index.packs) {
    if (pack.id !== pin.id || pack.yanked || pack.builtin) continue;
    const v = parseVersion(pack.version);
    if (!v || compareVersions(v, current) <= 0) continue;
    if (!best || newestFirst(pack, best) < 0) best = pack;
  }
  return best;
}

/** Whether the index lists exactly this copy (same id, version and content hash). */
export const indexLists = (index: PackCatalogue | null, pin: PackPin) =>
  index?.packs.some((p) => p.id === pin.id && p.version === pin.version && p.hash === pin.hash) ??
  false;

/** A pack version the index lists, if it does. */
export const indexPack = (index: PackCatalogue | null, id: string, version: string) =>
  index?.packs.find((p) => p.id === id && p.version === version);

// --- credits ---

/** What a pack (and items in it that carry their own) asks to be credited with. */
export interface Credit {
  pack: string;
  version: string;
  name: string;
  author: string;
  license: string;
  /** The pack's credit line, when it has one. */
  attribution?: string;
  /** Items with a credit line or licence of their own. */
  items: { name: string; license?: string; attribution?: string }[];
}

/** Licences that require credit (spec §8.3): CC-BY-4.0. A credit line anywhere also counts. */
export const LICENCES_NEEDING_CREDIT = ["CC-BY-4.0"];

export function needsCredit(credit: Credit): boolean {
  const asks = (license?: string, attribution?: string) =>
    Boolean(attribution) || (license !== undefined && LICENCES_NEEDING_CREDIT.includes(license));
  return (
    asks(credit.license, credit.attribution) ||
    credit.items.some((i) => asks(i.license, i.attribution))
  );
}

/** A credit from a pack's manifest and its items' definitions (a pack whose files are here). */
export function creditFromManifest(
  manifest: PackManifest,
  items: readonly {
    def: { name: string; license?: string | undefined; attribution?: string | undefined };
  }[],
): Credit {
  return {
    pack: manifest.id,
    version: manifest.version,
    name: manifest.name,
    author: manifest.author.name,
    license: manifest.license,
    ...(manifest.attribution ? { attribution: manifest.attribution } : {}),
    items: items
      .filter((i) => i.def.license || i.def.attribution)
      .map((i) => ({
        name: i.def.name,
        ...(i.def.license ? { license: i.def.license } : {}),
        ...(i.def.attribution ? { attribution: i.def.attribution } : {}),
      })),
  };
}

/** A credit from the index alone (a pack the project uses whose files are not loaded here). */
export function creditFromIndex(index: PackCatalogue, pack: CataloguePack): Credit {
  return {
    pack: pack.id,
    version: pack.version,
    name: pack.name,
    author: pack.author?.name ?? "",
    license: pack.license ?? "",
    ...(pack.attribution ? { attribution: pack.attribution } : {}),
    items: index.items
      .filter((i) => i.pack === pack.id && i.version === pack.version)
      .filter((i) => i.license || i.attribution)
      .map((i) => ({
        name: i.name,
        ...(i.license ? { license: i.license } : {}),
        ...(i.attribution ? { attribution: i.attribution } : {}),
      })),
  };
}

/** Credits as plain text, one block per pack, for the end credits or a description. */
export function creditsText(credits: readonly Credit[]): string {
  return credits
    .map((c) => {
      const lines = [
        c.attribution ?? `"${c.name}" by ${c.author}`,
        `${c.name} ${c.version} (${c.pack}), licensed under ${c.license}.`,
        ...c.items.map(
          (i) =>
            `${i.name}: ${i.attribution ?? `licensed under ${i.license ?? c.license}`}${i.attribution && i.license ? ` (${i.license})` : ""}`,
        ),
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}

// --- the store as a pack shelf ---

/**
 * The store as a shelf for `resolvePack`: a pinned pack's archive, when the index lists that very
 * copy. `index` is the store's index as last read (or kept); `url` resolves a path in it. The
 * caller checks the files' hash (every shelf's copies are checked by `resolvePack`).
 */
export function storeShelf(options: {
  index: () => Promise<PackCatalogue | null>;
  url: (path: string) => string;
  fetch: typeof fetch;
  /** Set when no store is configured: every request says so. */
  unavailable?: string;
}): PackShelf {
  if (options.unavailable)
    return { name: "store", unavailable: options.unavailable, read: async () => null };
  return {
    name: "store",
    async read(pin) {
      const index = await options.index();
      const pack = indexPack(index, pin.id, pin.version);
      if (!pack || pack.hash !== pin.hash) return null;
      const response = await options.fetch(options.url(pack.archive));
      if (!response.ok) throw new Error(`the store answered ${response.status}`);
      const archive = new Uint8Array(await response.arrayBuffer());
      // The archive's own hash first, so a changed archive is never even unzipped.
      if (pack.sha256 && (await sha256Of(archive)) !== pack.sha256)
        throw new Error(
          `the archive of ${pin.id}@${pin.version} does not match its content hash in the index`,
        );
      return filesFromArchive(archive);
    },
  };
}
