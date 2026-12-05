// The open project's fonts (S4.2). Faces are read from the project's fonts/ folder first, then
// this browser's font cache, then the font source (Google or the mirror), and a copy found
// further down is written into the folder (by the writer tab only), so the project carries its
// fonts and renders the same offline. Adding a catalogue style fetches the scripts asked for
// (or the cache's copy), writes the files, then records them with `font.add`; a local file is
// unpacked to sfnt and added the same way. `library` is the text engine's `FontProvider`.

import {
  createId,
  type FontCategory,
  type ProjectFont,
  type ProjectFontFile,
  type ProjectStore,
} from "@renderly/core";
import {
  defaultSubsets,
  familyStyle,
  fetchFace,
  fontHash,
  FontLibrary,
  networkShelf,
  readFontInfo,
  requestName,
  sfntExtension,
  toSfnt,
  type FetchedFile,
  type FontCatalogue,
  type FontKey,
  type FontProvider,
  type LoadedFontFile,
} from "@renderly/fonts";
import {
  browserFontCache,
  projectFontShelf,
  saveFontFile,
  type Dir,
  type FontCache,
} from "@renderly/storage";
import { fontCatalogue, loadedCatalogue } from "./catalogue";
import { fontSettings } from "./settings";

export type FontResult = { ok: true; id: string } | { ok: false; reason: string };

export interface AddFaceOptions {
  /** Subsets (scripts) to add; by default the family's own script and Latin. */
  subsets?: readonly string[];
  /** Only the files covering some character of this text (a large script is cut into many). */
  text?: string;
  /**
   * More edits that go with the font (a text taking it, S4.3): dispatched in the same undo step
   * as `font.add` (or alone when the project has the face already). A reason makes it all fail.
   */
  then?: (id: string) => string | null;
}

const isCategory = (c: string): c is FontCategory =>
  ["Display", "Handwriting", "Monospace", "Sans Serif", "Serif"].includes(c);

export class ProjectFonts {
  readonly library: FontLibrary;
  private cache: Promise<FontCache | null> = browserFontCache().catch(() => null);
  private readonly registered = new Map<string, Promise<string | null>>();

  constructor(
    private readonly dir: Dir,
    private readonly store: ProjectStore,
    private readonly writable: () => boolean,
  ) {
    const project = projectFontShelf(dir, writable);
    const network = networkShelf(() => fontSettings.source(), loadedCatalogue);
    let cacheShelf: FontCache | null = null;
    void this.cache.then((c) => (cacheShelf = c));
    this.library = new FontLibrary({
      faces: () => this.store.project.fonts,
      shelves: () => [project, ...(cacheShelf ? [cacheShelf] : []), network],
      catalogue: loadedCatalogue,
      fetchFamily: (family, style) =>
        fetchFace(fontSettings.source(), family, style, { subsets: defaultSubsets(family) }),
    });
    // The catalogue names a face's main script and the stand-ins; load it with the project.
    void fontCatalogue().catch(() => undefined);
  }

  /** The text engine's provider: sfnt bytes for a key, a stand-in's when the font is missing. */
  get provider(): FontProvider {
    return this.library;
  }

  /** Waits for the font cache to open, so the first loads try it. */
  async ready(): Promise<void> {
    await this.cache;
    await fontCatalogue().catch(() => undefined);
  }

  /** The project face serving a key, if any. */
  face(key: FontKey): ProjectFont | undefined {
    return this.library.match(key);
  }

  /**
   * Adds a style of a catalogue family, or the scripts it lacks to a face the project has.
   * Fetches what the cache does not have from the chosen source.
   */
  async addCatalogueFace(
    familyName: string,
    style: { weight: number; italic: boolean },
    options: AddFaceOptions = {},
  ): Promise<FontResult> {
    if (!this.writable()) return { ok: false, reason: "This project is open read-only here" };
    let catalogue: FontCatalogue;
    try {
      catalogue = await fontCatalogue();
    } catch (error) {
      return { ok: false, reason: message(error) };
    }
    const family = catalogue.find(familyName);
    if (!family) return { ok: false, reason: `${familyName} is not in the font catalogue` };
    const chosen = familyStyle(family, style.weight, style.italic);
    const variable = family.axes.length > 0;
    const wght = family.axes.find((a) => a.tag === "wght");
    const weight = variable ? Math.round(wght?.default ?? 400) : chosen.weight;
    const existing = this.store.project.fonts.find(
      (f) =>
        f.family.toLowerCase() === family.family.toLowerCase() &&
        f.italic === chosen.italic &&
        f.weight === weight,
    );
    const wanted = (options.subsets ?? defaultSubsets(family)).filter(
      (s) => !existing?.files.some((f) => f.subset === s || f.subset.startsWith(`${s}-`)),
    );
    if (existing && wanted.length === 0) {
      const problem = options.then?.(existing.id) ?? null;
      return problem ? { ok: false, reason: problem } : { ok: true, id: existing.id };
    }
    let fetched: FetchedFile[];
    try {
      fetched = await this.obtain(catalogue, family.family, chosen, wanted, options.text);
    } catch (error) {
      return { ok: false, reason: message(error) };
    }
    const id = existing?.id ?? createId();
    const files: ProjectFontFile[] = [];
    for (const file of fetched) {
      const name = `${id}.${file.subset}.${sfntExtension(file.bytes)}`;
      const path = await saveFontFile(this.dir, name, file.bytes);
      files.push({
        subset: file.subset,
        ...(file.unicodeRange ? { unicodeRange: file.unicodeRange } : {}),
        file: path,
        hash: file.hash,
      });
    }
    const record = () =>
      existing
        ? this.store.dispatch({ type: "font.addFiles", payload: { id, files } })
        : this.store.dispatch({
            type: "font.add",
            payload: {
              id,
              family: family.family,
              source: "google",
              weight,
              italic: chosen.italic,
              ...(variable
                ? { axes: Object.fromEntries(family.axes.map((a) => [a.tag, [a.min, a.max]])) }
                : {}),
              ...(isCategory(family.category) ? { category: family.category } : {}),
              files,
            },
          });
    const done: { result?: ReturnType<typeof record>; problem?: string | null } = {};
    // One undo step: the face and what uses it.
    this.store.transaction(`Add font ${family.family}`, () => {
      const recorded = record();
      done.result = recorded;
      if (!recorded.ok || !options.then) return recorded.ok;
      done.problem = options.then(id);
      return done.problem === null;
    });
    if (done.problem) return { ok: false, reason: done.problem };
    const result = done.result;
    if (!result) return { ok: false, reason: "The font could not be added" };
    if (!result.ok) return { ok: false, reason: result.error.message };
    fontSettings.used(family.family);
    return { ok: true, id };
  }

  /** Fetched files for a style's subsets: the cache's copies when it has them all, else the source's. */
  private async obtain(
    catalogue: FontCatalogue,
    familyName: string,
    style: { weight: number; italic: boolean },
    subsets: readonly string[],
    text: string | undefined,
  ): Promise<FetchedFile[]> {
    const family = catalogue.find(familyName);
    if (!family) throw new Error(`${familyName} is not in the font catalogue`);
    const cache = await this.cache;
    const name = requestName(family, style);
    const kept = text === undefined ? await cache?.request(name) : null;
    if (kept && cache) {
      const files = kept.files.filter((f) =>
        subsets.some((s) => f.subset === s || f.subset.startsWith(`${s}-`)),
      );
      const covered = subsets.every((s) =>
        files.some((f) => f.subset === s || f.subset.startsWith(`${s}-`)),
      );
      if (covered) {
        const read = await Promise.all(
          files.map(async (f) => {
            const bytes = await cache.bytes(f.hash, f.ext);
            return bytes && (await fontHash(bytes)) === f.hash
              ? { subset: f.subset, unicodeRange: f.unicodeRange, bytes, hash: f.hash }
              : null;
          }),
        );
        if (read.every((f) => f !== null)) return read;
      }
    }
    const fetched = await fetchFace(fontSettings.source(), family, style, { subsets, text });
    if (cache) {
      for (const file of fetched)
        await cache.keep(file.hash, sfntExtension(file.bytes), file.bytes).catch(() => undefined);
      const before = (await cache.request(name))?.files ?? [];
      const merged = [
        ...before.filter((b) => !fetched.some((f) => f.subset === b.subset)),
        ...fetched.map((f) => ({
          subset: f.subset,
          unicodeRange: f.unicodeRange,
          hash: f.hash,
          ext: sfntExtension(f.bytes),
        })),
      ];
      await cache.keepRequest(name, { files: merged }).catch(() => undefined);
    }
    return fetched;
  }

  /** Adds a font file from the computer (TrueType, OpenType, WOFF or WOFF2) to the project. */
  async addLocalFile(file: File): Promise<FontResult> {
    if (!this.writable()) return { ok: false, reason: "This project is open read-only here" };
    let sfnt: Uint8Array;
    try {
      // A font is small and read whole; media files never are (AGENTS rule 3).
      sfnt = await toSfnt(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      return { ok: false, reason: `${file.name}: ${message(error)}` };
    }
    const info = readFontInfo(sfnt);
    const family = info.family || file.name.replace(/\.[^.]+$/, "");
    const id = createId();
    const path = await saveFontFile(this.dir, `${id}.all.${sfntExtension(sfnt)}`, sfnt);
    const result = this.store.dispatch({
      type: "font.add",
      payload: {
        id,
        family,
        source: "local",
        weight: Math.round(info.axes.find((a) => a.tag === "wght")?.default ?? info.weight),
        italic: info.italic,
        ...(info.axes.length > 0
          ? { axes: Object.fromEntries(info.axes.map((a) => [a.tag, [a.min, a.max]])) }
          : {}),
        files: [{ subset: "all", file: path, hash: await fontHash(sfnt) }],
      },
    });
    if (!result.ok) return { ok: false, reason: `${file.name}: ${result.error.message}` };
    return { ok: true, id };
  }

  /** Removes faces (their files stay until the clean-up, so undo brings them back). */
  remove(ids: readonly string[]): FontResult {
    const result = this.store.dispatch({ type: "font.remove", payload: { ids: [...ids] } });
    return result.ok ? { ok: true, id: ids[0] ?? "" } : { ok: false, reason: result.error.message };
  }

  /** Every file of a face that loads, from the first shelf with it. */
  files(face: ProjectFont): Promise<LoadedFontFile[]> {
    return this.library.faceFiles(face);
  }

  /**
   * Registers a face's files with the page's fonts (one FontFace per file, with its unicode
   * range) under a name of its own, for drawing with the canvas; null when none loads.
   */
  cssFamily(face: ProjectFont): Promise<string | null> {
    let registering = this.registered.get(face.id);
    if (!registering) {
      registering = (async () => {
        const loaded = await this.files(face);
        if (loaded.length === 0) return null;
        const name = `renderly-font-${face.id}`;
        const wght = face.axes?.["wght"];
        for (const file of loaded) {
          const font = new FontFace(name, file.bytes as Uint8Array<ArrayBuffer>, {
            weight: wght ? `${wght[0]} ${wght[1]}` : String(face.weight),
            style: face.italic ? "italic" : "normal",
            ...(file.file.unicodeRange ? { unicodeRange: file.file.unicodeRange } : {}),
          });
          document.fonts.add(await font.load());
        }
        return name;
      })();
      this.registered.set(face.id, registering);
      registering.catch(() => this.registered.delete(face.id));
    }
    return registering;
  }

  subscribe(listener: () => void): () => void {
    return this.library.subscribe(listener);
  }

  dispose(): void {
    this.registered.clear();
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
