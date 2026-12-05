import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { ProjectFont, ProjectFontFile } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { parseCatalogue } from "./catalogue";
import { fetchFace, FontLibrary, networkShelf, type Fetch, type FontFileShelf } from "./loader";
import { fontFormat, fontHash, readFontInfo, sfntExtension, toSfnt } from "./sfnt";
import { notoCandidates, substitute } from "./substitute";

const catalogue = parseCatalogue(
  JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "catalogue", "google-fonts.json"), "utf8"),
  ),
);
const geistDir = join(
  import.meta.dirname,
  "..",
  "..",
  "ui",
  "node_modules",
  "@fontsource-variable",
  "geist",
  "files",
);
/** Two WOFF2 files of a variable font (Geist, OFL-1.1, the interface's own font). */
const woff2 = {
  latin: new Uint8Array(readFileSync(join(geistDir, "geist-latin-wght-normal.woff2"))),
  cyrillic: new Uint8Array(readFileSync(join(geistDir, "geist-cyrillic-wght-normal.woff2"))),
};

/** A WOFF 1.0 file of sfnt bytes, every table zlib-compressed (written from the W3C spec). */
function makeWoff(sfnt: Uint8Array): Uint8Array {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const count = view.getUint16(4);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 12 + i * 16;
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    const data = sfnt.subarray(offset, offset + length);
    const packed = new Uint8Array(deflateSync(data));
    return {
      tag: view.getUint32(at),
      checksum: view.getUint32(at + 4),
      orig: data,
      stored: packed.length < data.length ? packed : data,
    };
  });
  let size = 44 + 20 * count;
  const offsets = tables.map((t) => {
    const at = size;
    size += (t.stored.length + 3) & ~3;
    return at;
  });
  const out = new Uint8Array(size);
  const o = new DataView(out.buffer);
  o.setUint32(0, 0x774f4646);
  o.setUint32(4, view.getUint32(0));
  o.setUint32(8, size);
  o.setUint16(12, count);
  o.setUint32(16, sfnt.length);
  tables.forEach((t, i) => {
    const at = 44 + i * 20;
    o.setUint32(at, t.tag);
    o.setUint32(at + 4, offsets[i]!);
    o.setUint32(at + 8, t.stored.length);
    o.setUint32(at + 12, t.orig.length);
    o.setUint32(at + 16, t.checksum);
    out.set(t.stored, offsets[i]!);
  });
  return out;
}

/** The bytes of each table of sfnt, by tag. */
function tablesOf(sfnt: Uint8Array): Map<string, string> {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const out = new Map<string, string>();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...sfnt.subarray(at, at + 4));
    const offset = view.getUint32(at + 8);
    out.set(
      tag,
      Buffer.from(sfnt.subarray(offset, offset + view.getUint32(at + 12))).toString("hex"),
    );
  }
  return out;
}

describe("font files", () => {
  it("unpack WOFF2 to sfnt and read what the font says about itself", async () => {
    expect(fontFormat(woff2.latin)).toBe("woff2");
    const sfnt = await toSfnt(woff2.latin);
    expect(fontFormat(sfnt)).toBe("ttf");
    expect(sfntExtension(sfnt)).toBe("ttf");
    const info = readFontInfo(sfnt);
    expect(info.family).toBe("Geist");
    expect(info.italic).toBe(false);
    expect(info.axes).toEqual([{ tag: "wght", min: 100, max: 900, default: 400 }]);
    // The same bytes every time: a project's copy can be checked by its hash.
    expect(await fontHash(await toSfnt(woff2.latin))).toBe(await fontHash(sfnt));
    expect(await fontHash(sfnt)).toMatch(/^sha256-[0-9a-f]{64}$/);
  });

  it("unpack WOFF 1.0 to the same tables", async () => {
    const sfnt = await toSfnt(woff2.latin);
    const woff = makeWoff(sfnt);
    expect(fontFormat(woff)).toBe("woff");
    const back = await toSfnt(woff);
    expect(fontFormat(back)).toBe("ttf");
    expect(tablesOf(back)).toEqual(tablesOf(sfnt));
    expect(readFontInfo(back).family).toBe("Geist");
  });

  it("refuse collections and files that are not fonts", async () => {
    await expect(toSfnt(new TextEncoder().encode("ttcf and then some bytes"))).rejects.toThrow(
      /collections/,
    );
    await expect(toSfnt(new TextEncoder().encode("<html>not a font</html>"))).rejects.toThrow(
      /not a font/,
    );
    expect(fontFormat(new Uint8Array(4))).toBeNull();
  });
});

/** A stylesheet server like the catalogue's, over the two Geist files, counting requests. */
function fakeSource(): { fetch: Fetch; requests: string[] } {
  const requests: string[] = [];
  const css = `/* cyrillic */
@font-face { font-family: 'Roboto'; font-style: normal; font-weight: 100 900;
  src: url(https://fonts.example/cyr.woff2) format('woff2'); unicode-range: U+0400-045F; }
/* latin */
@font-face { font-family: 'Roboto'; font-style: normal; font-weight: 100 900;
  src: url(https://fonts.example/lat.woff2) format('woff2'); unicode-range: U+0000-00FF; }`;
  return {
    requests,
    fetch: async (url) => {
      requests.push(url);
      if (url.includes("css")) return new Response(css);
      if (url.endsWith("cyr.woff2")) return new Response(woff2.cyrillic);
      if (url.endsWith("lat.woff2")) return new Response(woff2.latin);
      return new Response("", { status: 404 });
    },
  };
}

describe("fetching a face", () => {
  const roboto = catalogue.find("Roboto")!;

  it("fetches only the scripts asked for, as sfnt with hashes", async () => {
    const source = fakeSource();
    const files = await fetchFace(
      { kind: "google" },
      roboto,
      { weight: 400, italic: false },
      { fetch: source.fetch },
    );
    // By default the family's own script and Latin: here just Latin.
    expect(files.map((f) => f.subset)).toEqual(["latin"]);
    expect(source.requests).toEqual([
      "https://fonts.googleapis.com/css2?family=Roboto:wdth,wght@75..100,100..900",
      "https://fonts.example/lat.woff2",
    ]);
    expect(fontFormat(files[0]!.bytes)).toBe("ttf");
    expect(files[0]!.hash).toBe(await fontHash(files[0]!.bytes));
    expect(files[0]!.unicodeRange).toBe("U+0000-00FF");
    const both = await fetchFace(
      { kind: "mirror", base: "http://localhost:5411/m/" },
      roboto,
      { weight: 700, italic: false },
      {
        fetch: source.fetch,
        subsets: ["latin", "cyrillic"],
      },
    );
    expect(both.map((f) => f.subset)).toEqual(["cyrillic", "latin"]);
    expect(source.requests[2]).toBe("http://localhost:5411/m/roboto/variable.css");
    // With text, only files covering some of it.
    const text = await fetchFace(
      { kind: "google" },
      roboto,
      { weight: 400, italic: false },
      {
        fetch: source.fetch,
        subsets: ["latin", "cyrillic"],
        text: "Привет",
      },
    );
    expect(text.map((f) => f.subset)).toEqual(["cyrillic"]);
  });

  it("says why when the source fails or lacks the script", async () => {
    const down: Fetch = async () => new Response("", { status: 503 });
    await expect(
      fetchFace({ kind: "google" }, roboto, { weight: 400, italic: false }, { fetch: down }),
    ).rejects.toThrow(/answered 503/);
    await expect(
      fetchFace(
        { kind: "google" },
        roboto,
        { weight: 400, italic: false },
        { fetch: fakeSource().fetch, subsets: ["arabic"] },
      ),
    ).rejects.toThrow(/no files for arabic/);
  });
});

/** A shelf in memory, counting reads, with or without room for copies. */
function memoryShelf(name: string, files: Record<string, Uint8Array> = {}, writable = true) {
  const store = new Map(Object.entries(files));
  const reads: string[] = [];
  const shelf: FontFileShelf & { store: Map<string, Uint8Array>; reads: string[] } = {
    name,
    store,
    reads,
    read: async (file: ProjectFontFile) => {
      reads.push(file.file);
      return store.get(file.file) ?? null;
    },
    ...(writable
      ? {
          write: async (file: ProjectFontFile, bytes: Uint8Array) => {
            store.set(file.file, bytes);
          },
        }
      : {}),
  };
  return shelf;
}

async function face(
  family: string,
  files: { subset: string; bytes: Uint8Array }[],
  extra: Partial<ProjectFont> = {},
): Promise<ProjectFont> {
  const id = family
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase()
    .slice(0, 8)
    .padEnd(16, "0")
    .replace(/[ILOU]/g, "0");
  return {
    id,
    family,
    source: "google",
    weight: 400,
    italic: false,
    category: "Sans Serif",
    files: await Promise.all(
      files.map(async (f) => ({
        subset: f.subset,
        file: `fonts/${id}.${f.subset}.ttf`,
        hash: await fontHash(f.bytes),
      })),
    ),
    ...extra,
  };
}

describe("project fonts by shelf", async () => {
  const latin = await toSfnt(woff2.latin);
  const cyrillic = await toSfnt(woff2.cyrillic);

  it("reads the project folder first and goes no further", async () => {
    const roboto = await face("Roboto", [{ subset: "latin", bytes: latin }]);
    const project = memoryShelf("project", { [roboto.files[0]!.file]: latin });
    const cache = memoryShelf("cache");
    const library = new FontLibrary({
      faces: () => [roboto],
      shelves: () => [project, cache],
      catalogue: () => catalogue,
    });
    const bytes = await library.load({ family: "roboto", weight: 400, italic: false });
    expect(bytes).toEqual(latin);
    expect(cache.reads).toEqual([]);
    expect(library.notices()).toEqual([]);
  });

  it("falls back to the cache, then the network, and keeps what it found in the earlier shelves", async () => {
    const roboto = await face("Roboto", [
      { subset: "latin", bytes: latin },
      { subset: "cyrillic", bytes: cyrillic },
    ]);
    const [latinFile, cyrillicFile] = roboto.files as [ProjectFontFile, ProjectFontFile];
    const project = memoryShelf("project");
    const cache = memoryShelf("cache", { [latinFile.file]: latin });
    const source = fakeSource();
    const network = networkShelf(
      () => ({ kind: "google" }),
      () => catalogue,
      source.fetch,
    );
    const library = new FontLibrary({
      faces: () => [roboto],
      shelves: () => [project, cache, network],
      catalogue: () => catalogue,
    });
    const files = await library.faceFiles(roboto);
    expect(files.map((f) => [f.file.subset, f.from, f.changed])).toEqual([
      ["latin", "cache", false],
      ["cyrillic", "network", false],
    ]);
    // Copies written back: the project folder now has both, the cache the network's one.
    expect(project.store.get(latinFile.file)).toEqual(latin);
    expect(project.store.get(cyrillicFile.file)).toEqual(cyrillic);
    expect(cache.store.get(cyrillicFile.file)).toEqual(cyrillic);
    // The network was asked for the cyrillic subset only.
    expect(source.requests.filter((r) => r.endsWith(".woff2"))).toEqual([
      "https://fonts.example/cyr.woff2",
    ]);
    // Memoised: a second load reads no shelf again.
    const reads = project.reads.length;
    await library.load({ family: "Roboto", weight: 400, italic: false });
    expect(project.reads.length).toBe(reads);
  });

  it("passes over a copy whose bytes are not the saved ones", async () => {
    const roboto = await face("Roboto", [{ subset: "latin", bytes: latin }]);
    const file = roboto.files[0]!.file;
    const project = memoryShelf("project", { [file]: cyrillic });
    const cache = memoryShelf("cache", { [file]: latin });
    const library = new FontLibrary({
      faces: () => [roboto],
      shelves: () => [project, cache],
      catalogue: () => catalogue,
    });
    const [loaded] = await library.faceFiles(roboto);
    expect(loaded?.from).toBe("cache");
    expect(project.store.get(file)).toEqual(latin);
  });

  it("takes the source's updated copy when no shelf has the saved one, and says so", async () => {
    const changedFace = await face("Roboto", [{ subset: "latin", bytes: cyrillic }]);
    const network = networkShelf(
      () => ({ kind: "google" }),
      () => catalogue,
      fakeSource().fetch,
    );
    const library = new FontLibrary({
      faces: () => [changedFace],
      shelves: () => [memoryShelf("project"), network],
      catalogue: () => catalogue,
    });
    const [loaded] = await library.faceFiles(changedFace);
    expect(loaded).toMatchObject({ from: "network", changed: true });
    expect(loaded?.bytes).toEqual(latin);
  });

  it("reports a font nothing has, and stands in for it", async () => {
    const lost = await face("Lato", [{ subset: "latin", bytes: latin }], { weight: 700 });
    const kept = await face("Roboto", [{ subset: "latin", bytes: latin }], {
      axes: { wght: [100, 900] },
    });
    const project = memoryShelf("project", { [kept.files[0]!.file]: latin });
    const changes: number[] = [];
    const library = new FontLibrary({
      faces: () => [lost, kept],
      shelves: () => [project],
      catalogue: () => catalogue,
    });
    library.subscribe(() => changes.push(1));
    const resolution = await library.resolve({ family: "Lato", weight: 700, italic: false });
    // Same category (Sans Serif) and script, from the project: Roboto at the weight asked for.
    expect(resolution).toMatchObject({
      status: "substituted",
      rule: "project",
      key: { family: "Roboto", weight: 700, italic: false },
    });
    expect(library.notices()).toEqual([
      expect.objectContaining({
        family: "Lato",
        reason: expect.stringMatching(/not in the project folder/),
      }),
    ]);
    expect(changes.length).toBe(1);
    expect(await library.load({ family: "Lato", weight: 700, italic: false })).toEqual(latin);
    // Asking again changes nothing, so listeners are not told again.
    await library.resolve({ family: "Lato", weight: 700, italic: false });
    expect(changes.length).toBe(1);
    // A family the project does not have at all, with no stand-in fetcher: Noto by name, no bytes.
    const noto = await library.resolve({ family: "Not A Font", weight: 400, italic: false });
    expect(noto).toMatchObject({ status: "substituted", rule: "project" });
    const empty = new FontLibrary({
      faces: () => [],
      shelves: () => [],
      catalogue: () => catalogue,
    });
    // Noto stands in only when it can be fetched: with no fetcher (offline) and no project
    // face, nothing does.
    expect(
      await empty.resolve({ family: "Noto Serif Devanagari X", weight: 400, italic: false }),
    ).toMatchObject({ status: "missing" });
    const online = new FontLibrary({
      faces: () => [],
      shelves: () => [],
      catalogue: () => catalogue,
      fetchFamily: async () => [{ subset: "latin", unicodeRange: null, bytes: latin, hash: "" }],
    });
    expect(
      await online.resolve({ family: "Noto Serif Devanagari X", weight: 400, italic: false }),
    ).toMatchObject({ status: "substituted", rule: "noto", key: { family: "Noto Sans" } });
    expect(await empty.load({ family: "Lato", weight: 400, italic: false })).toBeNull();
    const offline = new FontLibrary({ faces: () => [], shelves: () => [], catalogue: () => null });
    expect(await offline.resolve({ family: "Lato", weight: 400, italic: false })).toMatchObject({
      status: "missing",
    });
  });

  it("offline, stands in with any face of the project rather than an unreachable Noto", async () => {
    const lost = await face("Lato", [{ subset: "latin", bytes: cyrillic }]);
    const serif = await face("Merriweather", [{ subset: "latin", bytes: latin }], {
      category: "Serif",
    });
    const project = memoryShelf("project", { [serif.files[0]!.file]: latin });
    const library = new FontLibrary({
      faces: () => [lost, serif],
      shelves: () => [project],
      catalogue: () => catalogue,
      fetchFamily: async () => {
        throw new Error("offline");
      },
    });
    expect(await library.resolve({ family: "Lato", weight: 400, italic: false })).toMatchObject({
      status: "substituted",
      rule: "project",
      key: { family: "Merriweather" },
    });
    expect(await library.load({ family: "Lato", weight: 400, italic: false })).toEqual(latin);
  });

  it("fetches a Noto stand-in through the family fetcher, once", async () => {
    const asked: string[] = [];
    const library = new FontLibrary({
      faces: () => [],
      shelves: () => [],
      catalogue: () => catalogue,
      fetchFamily: async (family) => {
        asked.push(family.family);
        return [{ subset: "devanagari", unicodeRange: null, bytes: latin, hash: "" }];
      },
    });
    const key = { family: "Hind", weight: 400, italic: false };
    expect(await library.load(key)).toEqual(latin);
    expect(await library.faces(key)).toHaveLength(1);
    expect(asked).toEqual(["Noto Sans Devanagari"]);
  });

  it("serves a face's every file for the text engine's fallback chain", async () => {
    const roboto = await face("Roboto", [
      { subset: "cyrillic", bytes: cyrillic },
      { subset: "latin", bytes: latin },
    ]);
    const project = memoryShelf("project", {
      [roboto.files[0]!.file]: cyrillic,
      [roboto.files[1]!.file]: latin,
    });
    const library = new FontLibrary({
      faces: () => [roboto],
      shelves: () => [project],
      catalogue: () => catalogue,
    });
    const files = await library.faces({ family: "Roboto", weight: 400, italic: false });
    expect(files.map((f) => f.subset)).toEqual(["cyrillic", "latin"]);
    // The main file is the family's own script (Latin for Roboto), not the first listed.
    expect(await library.load({ family: "Roboto", weight: 400, italic: false })).toEqual(latin);
  });
});

describe("substitution", () => {
  it("names the Noto family of the category and script", () => {
    expect(notoCandidates("Serif", "devanagari")).toEqual([
      "Noto Serif Devanagari",
      "Noto Sans Devanagari",
      "Noto Serif",
    ]);
    expect(notoCandidates("Handwriting", "arabic")).toEqual([
      "Noto Sans Arabic",
      "Noto Naskh Arabic",
      "Noto Kufi Arabic",
      "Noto Sans",
    ]);
    expect(notoCandidates("Monospace", "latin")).toEqual(["Noto Sans Mono", "Noto Sans"]);
    expect(notoCandidates(undefined, "japanese")[0]).toBe("Noto Sans JP");
    expect(notoCandidates("Serif", "cyrillic")).toEqual(["Noto Serif", "Noto Sans"]);
  });

  it("prefers the family in another style, then a project face of its kind, then Noto", () => {
    const face = (
      family: string,
      weight: number,
      italic: boolean,
      category = "Sans Serif",
      subsets = ["latin"],
    ) => ({
      family,
      weight,
      italic,
      category,
      subsets,
    });
    const key = { family: "Lato", weight: 700, italic: true };
    expect(
      substitute(
        key,
        { family: "Lato" },
        [face("Lato", 300, true), face("Lato", 900, false), face("Roboto", 700, true)],
        catalogue,
      ),
    ).toEqual({ key: { family: "Lato", weight: 300, italic: true }, rule: "family" });
    expect(
      substitute(
        key,
        { family: "Lato" },
        [face("Merriweather", 700, true, "Serif"), face("Inter", 400, false)],
        catalogue,
      ),
    ).toEqual({
      key: { family: "Inter", weight: 400, italic: false },
      rule: "project",
    });
    // A face of the same kind that does not cover the script does not stand in.
    const arabic = { family: "Cairo", weight: 400, italic: false };
    expect(
      substitute(arabic, { family: "Cairo" }, [face("Inter", 400, false)], catalogue),
    ).toMatchObject({
      rule: "noto",
      key: { family: "Noto Sans Arabic", weight: 400 },
    });
    expect(
      substitute(
        arabic,
        { family: "Cairo" },
        [face("Inter", 400, false, "Sans Serif", ["all"])],
        catalogue,
      )?.rule,
    ).toBe("project");
    // Serif Devanagari to its Noto serif.
    expect(
      substitute(
        { family: "Martel", weight: 800, italic: false },
        { family: "Martel" },
        [],
        catalogue,
      )?.key,
    ).toEqual({
      family: "Noto Serif Devanagari",
      weight: 800,
      italic: false,
    });
    expect(substitute(key, { family: "Lato" }, [], null)).toBeNull();
  });
});
