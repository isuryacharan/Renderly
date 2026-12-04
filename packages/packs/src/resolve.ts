// Where a project's packs come from (S3.5, spec §7.5). A project pins each pack it uses as
// `id@version` plus its content hash; a copy is found on one of a list of shelves, tried in
// order: the project's own `packs/` folder, then this browser's pack cache, then the store. A
// copy whose files do not hash to the pin is refused (never used, never copied), and the next
// shelf is tried, so a project only ever renders with the exact pack it was made with
// (AGENTS rule 7). A pack found further down is copied into the project folder by the caller,
// so the folder opens anywhere.
//
// No storage here: shelves are an interface. `packages/storage` has the folder shelves (OPFS and
// disk), the tests use `memoryShelf`, and the store has no network implementation yet
// (`unavailableStore`: its hosting is an open question).

import { packContentHash } from "./hash";
import { PACK_ID_PATTERN } from "./manifest";
import { fileMapSource } from "./source";
import { VERSION_PATTERN } from "./version";

/** A pinned pack, as the project's `packs` list holds it. */
export interface PackPin {
  id: string;
  version: string;
  /** "sha256-" and base64, from `packContentHash`. */
  hash: string;
}

/** A pack's files, by path from its root. */
export type PackFiles = Readonly<Record<string, Uint8Array>>;

export interface PackShelf {
  /** "project", "cache", "app" or "store": where a copy was found, for messages and checks. */
  readonly name: string;
  /** The files of the copy kept for `pin` (not yet checked against its hash), or null. */
  read(pin: PackPin): Promise<PackFiles | null>;
  /** Keeps a copy (callers check its hash first: `savePack`). Absent on read-only shelves. */
  write?(pin: PackPin, files: PackFiles): Promise<void>;
  /** Removes the copy kept for `pin` (uninstalling from the cache); absent on read-only shelves. */
  remove?(pin: PackPin): Promise<void>;
  /** Every pin with a copy here (the cache lists what is installed). */
  list?(): Promise<PackPin[]>;
  /** Set when nothing can come from this shelf at all, with the reason (the store, for now). */
  readonly unavailable?: string;
}

export const pinKey = (pin: PackPin) => `${pin.id}@${pin.version}#${pin.hash}`;

/** The pack store before it exists (S3.7, S3.8): every request says it is not available. */
export const unavailableStore: PackShelf = {
  name: "store",
  unavailable: "the pack store is not available yet",
  read: async () => null,
};

/** Text files to bytes (the hash and the shelves work on bytes). */
export function packBytes(files: Readonly<Record<string, Uint8Array | string>>): PackFiles {
  const encoder = new TextEncoder();
  const out: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(files))
    out[path] = typeof data === "string" ? encoder.encode(data) : data;
  return out;
}

export const hashOf = (files: PackFiles): Promise<string> => packContentHash(fileMapSource(files));

/** Whether `files` are exactly the pack `pin` names (their content hash is the pinned one). */
export async function matchesPin(pin: PackPin, files: PackFiles): Promise<boolean> {
  return (await hashOf(files)) === pin.hash;
}

export class PackIntegrityError extends Error {}

/** Keeps a copy of a pack on a shelf, after checking its files are the pinned ones. */
export async function savePack(shelf: PackShelf, pin: PackPin, files: PackFiles): Promise<void> {
  if (!shelf.write) throw new Error(`The ${shelf.name} cannot keep packs`);
  if (!(await matchesPin(pin, files)))
    throw new PackIntegrityError(
      `${pin.id}@${pin.version}: the files do not match the content hash ${pin.hash}`,
    );
  await shelf.write(pin, files);
}

export type Resolution =
  | {
      ok: true;
      files: PackFiles;
      /** The shelf the copy came from. */
      from: string;
      /** Why earlier shelves did not give it (missing, refused copies). */
      skipped: string[];
    }
  | { ok: false; reasons: string[] };

const SHELF_WORDS: Record<string, string> = {
  project: "the project folder",
  cache: "this browser's pack cache",
  store: "the pack store",
  app: "the app's own packs",
};
const where = (shelf: PackShelf) => SHELF_WORDS[shelf.name] ?? shelf.name;

/**
 * Finds the copy of a pinned pack on the first shelf that has one whose files hash to the pin.
 * Copies that do not match are refused and named in the reasons; a shelf that fails to read is
 * treated as not having it.
 */
export async function resolvePack(
  pin: PackPin,
  shelves: readonly PackShelf[],
): Promise<Resolution> {
  const reasons: string[] = [];
  for (const shelf of shelves) {
    if (shelf.unavailable) {
      reasons.push(shelf.unavailable);
      continue;
    }
    let files: PackFiles | null;
    try {
      files = await shelf.read(pin);
    } catch (error) {
      reasons.push(
        `${where(shelf)} could not be read (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    if (!files) {
      reasons.push(`it is not in ${where(shelf)}`);
      continue;
    }
    if (!(await matchesPin(pin, files))) {
      reasons.push(`the copy in ${where(shelf)} does not match its content hash`);
      continue;
    }
    return { ok: true, files, from: shelf.name, skipped: reasons };
  }
  return { ok: false, reasons };
}

/** Pins with a copy on a shelf whose files match: a cache listing, checked (bad copies left out). */
export async function verifiedPins(shelf: PackShelf): Promise<PackPin[]> {
  const out: PackPin[] = [];
  for (const pin of (await shelf.list?.()) ?? []) {
    const files = await shelf.read(pin).catch(() => null);
    if (files && (await matchesPin(pin, files))) out.push(pin);
  }
  return out;
}

/** A shelf in memory (tests, and packs known only for this session). */
export function memoryShelf(name: string): PackShelf & { entries: Map<string, PackFiles> } {
  const entries = new Map<string, PackFiles>();
  return {
    name,
    entries,
    read: async (pin) => entries.get(pinKey(pin)) ?? null,
    write: async (pin, files) => void entries.set(pinKey(pin), { ...files }),
    remove: async (pin) => void entries.delete(pinKey(pin)),
    list: async () =>
      [...entries.keys()].map((key) => {
        const m = /^(.+)@(\d+\.\d+\.\d+)#(.+)$/.exec(key);
        return { id: m?.[1] ?? "", version: m?.[2] ?? "", hash: m?.[3] ?? "" };
      }),
  };
}

/**
 * A content hash as a file name: the base64 with "+" and "/" made URL-safe and the padding
 * dropped ("sha256-" kept), and back. Cache folders are named by it, so versions with the same
 * number but different contents (never published, but possible while authoring) sit side by side.
 */
export function hashToName(hash: string): string {
  return hash.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function nameToHash(name: string): string {
  const base = name.slice("sha256-".length).replace(/-/g, "+").replace(/_/g, "/");
  return `sha256-${base}${"=".repeat((4 - (base.length % 4)) % 4)}`;
}

/** Whether a pinned pack can be kept on a folder shelf: a format pack id and version only. */
export const pinFitsFolder = (pin: PackPin) =>
  PACK_ID_PATTERN.test(pin.id) && VERSION_PATTERN.test(pin.version) && HASH.test(pin.hash);
const HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;
