// Loading font files (S4.2). A catalogue font is fetched as a stylesheet of per-script files
// (`fetchFace`); a project's fonts are read from shelves tried in order, the project's fonts/
// folder, then this browser's font cache, then the network (`FontLibrary`), each copy checked
// against the hash the project recorded. A copy found further down is written back up (into the
// project folder and the cache), so a project carries its fonts from then on.

import { familyStyle, type CatalogueFamily, type FontCatalogue } from "./catalogue";
import { fontHash, toSfnt } from "./sfnt";
import {
  faceStylesheetUrl,
  familySlug,
  parseFontFaceCss,
  rangeCovers,
  variantName,
  type FaceStyle,
  type FontSource,
} from "./sources";
import { nearestFace, substitute, type AvailableFace } from "./substitute";
import type { FontKey, FontProvider } from "./types";
import type { ProjectFont, ProjectFontFile } from "@renderly/core";

export type Fetch = (url: string) => Promise<Response>;

/** One file of a fetched face: sfnt bytes and the characters it covers. */
export interface FetchedFile {
  subset: string;
  unicodeRange: string | null;
  bytes: Uint8Array;
  hash: string;
}

export interface FetchFaceOptions {
  /** Subsets (scripts) to fetch; by default the family's own script and Latin. */
  subsets?: readonly string[] | undefined;
  /** Only files covering some character of this text (a large script is cut into many). */
  text?: string | undefined;
  fetch?: Fetch | undefined;
}

/** The subsets fetched when none are asked for: the family's own script, and Latin with it. */
export function defaultSubsets(family: CatalogueFamily): string[] {
  return [
    ...new Set([family.primarySubset, ...(family.subsets.includes("latin") ? ["latin"] : [])]),
  ];
}

const subsetMatches = (rule: string, wanted: string) =>
  rule === wanted || (rule.startsWith(`${wanted}-`) && /^\d+$/.test(rule.slice(wanted.length + 1)));

async function fetchBytes(fetcher: Fetch, url: string): Promise<Uint8Array> {
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Fetches a style of a catalogue family from a source, as sfnt bytes per subset. Throws with a
 * reason when the source cannot be reached or has no files for the subsets.
 */
export async function fetchFace(
  source: FontSource,
  family: CatalogueFamily,
  style: FaceStyle,
  options: FetchFaceOptions = {},
): Promise<FetchedFile[]> {
  const fetcher = options.fetch ?? ((url: string) => fetch(url));
  const url = faceStylesheetUrl(source, family, familyStyle(family, style.weight, style.italic));
  const response = await fetcher(url);
  if (!response.ok)
    throw new Error(`The font source answered ${response.status} for ${family.family}`);
  const rules = parseFontFaceCss(await response.text(), url, family.primarySubset);
  const wanted = options.subsets ?? defaultSubsets(family);
  const chosen = rules.filter(
    (r) =>
      (r.subset === "all" || wanted.some((w) => subsetMatches(r.subset, w))) &&
      (options.text === undefined || rangeCovers(r.unicodeRange, options.text)),
  );
  if (chosen.length === 0)
    throw new Error(`${family.family} has no files for ${wanted.join(", ")}`);
  return Promise.all(
    chosen.map(async (rule) => {
      const bytes = await toSfnt(await fetchBytes(fetcher, rule.url));
      return {
        subset: rule.subset,
        unicodeRange: rule.unicodeRange,
        bytes,
        hash: await fontHash(bytes),
      };
    }),
  );
}

/** The name a cached fetch is kept under: source-independent, so a mirror and Google share it. */
export const requestName = (family: CatalogueFamily, style: FaceStyle) =>
  `${familySlug(family.family)}-${variantName(family, familyStyle(family, style.weight, style.italic))}`;

/** A place font files may be found, by the hash the project recorded. */
export interface FontFileShelf {
  name: string;
  read(file: ProjectFontFile, face: ProjectFont): Promise<Uint8Array | null>;
  /** Keeps a copy found elsewhere; shelves that cannot keep anything have none. */
  write?(file: ProjectFontFile, bytes: Uint8Array): Promise<void>;
}

/**
 * The network as a shelf: refetches a catalogue face's subset from the chosen source. Its copy
 * may differ from the saved one when the family has been updated since.
 */
export function networkShelf(
  source: () => FontSource,
  catalogue: () => FontCatalogue | null,
  fetcher?: Fetch,
): FontFileShelf {
  const fetched = new Map<string, Promise<FetchedFile[]>>();
  return {
    name: "network",
    async read(file, face) {
      if (face.source !== "google") return null;
      const family = catalogue()?.find(face.family);
      if (!family) return null;
      const subset = file.subset;
      const key = `${requestName(family, face)}/${subset}`;
      let files = fetched.get(key);
      if (!files) {
        files = fetchFace(source(), family, face, { subsets: [subset], fetch: fetcher });
        fetched.set(key, files);
        files.catch(() => fetched.delete(key));
      }
      try {
        return (await files).find((f) => f.subset === subset)?.bytes ?? null;
      } catch {
        return null;
      }
    },
  };
}

/** A file loaded for a face, with where it came from. */
export interface LoadedFontFile {
  face: ProjectFont;
  file: ProjectFontFile;
  bytes: Uint8Array;
  /** The shelf it was read from ("project", "cache", "network", …). */
  from: string;
  /** True when its bytes differ from the saved ones (the source updated the family). */
  changed: boolean;
}

export type FontResolution =
  | { status: "ok"; key: FontKey; face: ProjectFont }
  | {
      status: "substituted";
      /** The stand-in: a project face, or a catalogue family fetched from the source. */
      key: FontKey;
      face: ProjectFont | null;
      rule: "family" | "project" | "noto";
      reason: string;
    }
  | { status: "missing"; reason: string };

/** A notice for the editor: a font the project names that could not be loaded, and its stand-in. */
export interface FontNotice {
  faceId: string;
  family: string;
  reason: string;
}

export interface FontLibraryOptions {
  /** The project's faces, read each time (the project changes). */
  faces(): readonly ProjectFont[];
  /** Shelves in the order they are tried; earlier shelves with `write` keep copies found later. */
  shelves(): readonly FontFileShelf[];
  catalogue(): FontCatalogue | null;
  /** Fetches a catalogue family the project does not have, for a Noto stand-in. */
  fetchFamily?(family: CatalogueFamily, style: FaceStyle): Promise<FetchedFile[]>;
}

const faceLabel = (face: { family: string; weight: number; italic: boolean }) =>
  `${face.family} ${face.weight}${face.italic ? " italic" : ""}`;

/**
 * The project's fonts for the text engine (`FontProvider`) and the editor: which face serves a
 * key, its files from the first shelf that has them, and a stand-in when none does.
 */
export class FontLibrary implements FontProvider {
  private readonly files = new Map<string, Promise<LoadedFontFile | null>>();
  private readonly problems = new Map<string, FontNotice>();
  private readonly listeners = new Set<() => void>();
  private readonly stand = new Map<string, Promise<FetchedFile[] | null>>();

  constructor(private readonly options: FontLibraryOptions) {}

  /** The project face serving a key: same family, nearest weight, same slant when there is one. */
  match(key: FontKey): ProjectFont | undefined {
    const family = this.options
      .faces()
      .filter((f) => f.family.toLowerCase() === key.family.trim().toLowerCase());
    return nearestFace(family.map(asAvailable), key.weight, key.italic)?.face;
  }

  /** One file of a face, from the first shelf with a copy (memoised by hash). */
  file(face: ProjectFont, file: ProjectFontFile): Promise<LoadedFontFile | null> {
    let loading = this.files.get(file.hash);
    if (!loading) {
      loading = this.read(face, file);
      this.files.set(file.hash, loading);
    }
    return loading;
  }

  private async read(face: ProjectFont, file: ProjectFontFile): Promise<LoadedFontFile | null> {
    const shelves = this.options.shelves();
    let changed: { bytes: Uint8Array; from: string } | null = null;
    for (let i = 0; i < shelves.length; i++) {
      const shelf = shelves[i];
      if (!shelf) continue;
      const bytes = await shelf.read(file, face).catch(() => null);
      if (!bytes) continue;
      if ((await fontHash(bytes)) !== file.hash) {
        // A different copy: the source's newer version. Better than a stand-in, but only if no
        // shelf has the saved bytes.
        if (shelf.name === "network") changed ??= { bytes, from: shelf.name };
        continue;
      }
      await this.keep(shelves.slice(0, i), file, bytes);
      this.clearProblem(face.id);
      return { face, file, bytes, from: shelf.name, changed: false };
    }
    if (changed) {
      this.clearProblem(face.id);
      return { face, file, bytes: changed.bytes, from: changed.from, changed: true };
    }
    this.files.delete(file.hash);
    this.setProblem({
      faceId: face.id,
      family: face.family,
      reason: `${faceLabel(face)} (${file.subset}) is not in the project folder, the font cache or the font source`,
    });
    return null;
  }

  private async keep(shelves: readonly FontFileShelf[], file: ProjectFontFile, bytes: Uint8Array) {
    for (const shelf of shelves) await shelf.write?.(file, bytes).catch(() => undefined);
  }

  /** Every file of a face that loads. */
  async faceFiles(face: ProjectFont): Promise<LoadedFontFile[]> {
    const loaded = await Promise.all(face.files.map((file) => this.file(face, file)));
    return loaded.filter((f): f is LoadedFontFile => f !== null);
  }

  /** The face's main file: its own script's subset, else Latin, else the first. */
  primaryFile(face: ProjectFont): ProjectFontFile | undefined {
    const primary = this.options.catalogue()?.find(face.family)?.primarySubset;
    return (
      face.files.find((f) => f.subset === primary) ??
      face.files.find((f) => f.subset === "latin") ??
      face.files.find((f) => f.subset === "all") ??
      face.files[0]
    );
  }

  /** Whether every file of a face loads (reads them if not read yet). */
  async available(face: ProjectFont): Promise<boolean> {
    return (await this.faceFiles(face)).length === face.files.length;
  }

  /** Which face, or stand-in, serves a key. */
  async resolve(key: FontKey): Promise<FontResolution> {
    const face = this.match(key);
    if (face && (await this.available(face))) return { status: "ok", key, face };
    const reason = face
      ? (this.problems.get(face.id)?.reason ?? `${faceLabel(face)} could not be loaded`)
      : `${key.family} is not one of the project's fonts`;
    const faces = this.options.faces().filter((f) => f !== face);
    const usable: ProjectFont[] = [];
    for (const f of faces) if (await this.available(f)) usable.push(f);
    const catalogue = this.options.catalogue();
    const missing = {
      family: key.family,
      category: face?.category ?? catalogue?.find(key.family)?.category,
      subset: catalogue?.find(key.family)?.primarySubset,
    };
    const stand = substitute(key, missing, usable.map(asAvailable), catalogue);
    if (stand && stand.rule !== "noto")
      return {
        status: "substituted",
        key: stand.key,
        face: this.match(stand.key) ?? null,
        rule: stand.rule,
        reason,
      };
    // A Noto stand-in only when it can be fetched (offline it cannot): else any face of the
    // project that loads, nearest in weight, so the text still shows in a font the project has.
    if (stand && ((await this.fetchStandIn(stand.key))?.length ?? 0) > 0)
      return { status: "substituted", key: stand.key, face: null, rule: "noto", reason };
    const any = nearestFace(usable.map(asAvailable), key.weight, key.italic);
    if (!any) return { status: "missing", reason };
    const anyKey = { family: any.family, weight: any.weight, italic: any.italic };
    return { status: "substituted", key: anyKey, face: any.face, rule: "project", reason };
  }

  /**
   * Every file serving a key, with the unicode ranges they cover: a catalogue face is split by
   * script, so the text engine puts all of them in its fallback chain. A stand-in's when the
   * key's face cannot be loaded; empty when there is nothing.
   */
  async faces(
    key: FontKey,
  ): Promise<{ subset: string; unicodeRange: string | null; bytes: Uint8Array }[]> {
    const resolution = await this.resolve(key);
    if (resolution.status === "missing") return [];
    if (resolution.face) {
      const loaded = await this.faceFiles(resolution.face);
      return loaded.map((l) => ({
        subset: l.file.subset,
        unicodeRange: l.file.unicodeRange ?? null,
        bytes: l.bytes,
      }));
    }
    const fetched = await this.fetchStandIn(resolution.key);
    return (fetched ?? []).map(({ subset, unicodeRange, bytes }) => ({
      subset,
      unicodeRange,
      bytes,
    }));
  }

  private fetchStandIn(key: FontKey): Promise<FetchedFile[] | null> {
    const family = this.options.catalogue()?.find(key.family);
    const fetchFamily = this.options.fetchFamily;
    if (!family || !fetchFamily) return Promise.resolve(null);
    const name = requestName(family, key);
    let loading = this.stand.get(name);
    if (!loading) {
      loading = fetchFamily(family, key).catch(() => null);
      this.stand.set(name, loading);
    }
    return loading;
  }

  /**
   * `FontProvider`: the sfnt bytes of the face (or stand-in) serving a key: its main file, or the
   * file of the key's `subset` when it names one (null when the face has no such file).
   */
  async load(key: FontKey): Promise<Uint8Array | null> {
    const resolution = await this.resolve(key);
    if (resolution.status === "missing") return null;
    if (key.subset !== undefined) {
      const files = await this.faces(key);
      return files.find((f) => f.subset === key.subset)?.bytes ?? null;
    }
    if (resolution.face) {
      const main = this.primaryFile(resolution.face);
      return main ? ((await this.file(resolution.face, main))?.bytes ?? null) : null;
    }
    const fetched = await this.fetchStandIn(resolution.key);
    const family = this.options.catalogue()?.find(resolution.key.family);
    return (
      fetched?.find((f) => f.subset === family?.primarySubset)?.bytes ?? fetched?.[0]?.bytes ?? null
    );
  }

  /** Fonts the project names that could not be loaded. */
  notices(): FontNotice[] {
    const listed = new Set(this.options.faces().map((f) => f.id));
    return [...this.problems.values()].filter((n) => listed.has(n.faceId));
  }

  /** Forgets failures, so the next load tries every shelf again (after going online, say). */
  retry(): void {
    this.problems.clear();
    this.stand.clear();
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setProblem(notice: FontNotice) {
    // Listeners hear of a change only: one that works out every face's state on a change would
    // otherwise run for ever.
    const known = this.problems.get(notice.faceId);
    if (known?.reason === notice.reason && known.family === notice.family) return;
    this.problems.set(notice.faceId, notice);
    this.changed();
  }

  private clearProblem(faceId: string) {
    if (this.problems.delete(faceId)) this.changed();
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}

function asAvailable(face: ProjectFont): AvailableFace & { face: ProjectFont } {
  return {
    face,
    family: face.family,
    weight: face.weight,
    italic: face.italic,
    axes: face.axes,
    category: face.category,
    subsets: face.files.map((f) => f.subset),
  };
}
