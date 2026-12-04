// The pack catalogue: the index the app ships, and the archives its packs are fetched as.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCatalogue,
  CATALOGUE_FORMAT,
  filesFromArchive,
  parseCatalogue,
  type CatalogueSource,
} from "./catalogue";
import { hashOf, matchesPin, packBytes } from "./resolve";
import { zipSource } from "./zip";
import { writeZip } from "./zip-write";

const REPO = join(__dirname, "../../..");

function folder(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).replace(/\\/g, "/")] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return out;
}

const sources = (): CatalogueSource[] => [
  { files: folder(join(REPO, "packs/builtin/effects")), builtin: true },
  { files: folder(join(REPO, "packs/builtin/transitions")), builtin: true },
  { files: folder(join(REPO, "docs/packs/examples/retro-vhs")), builtin: false },
  { files: folder(join(REPO, "docs/packs/examples/soft-wipe")), builtin: false },
  { files: folder(join(REPO, "docs/packs/examples/teal-orange")), builtin: false },
];

describe("writeZip", () => {
  it("round-trips through the reader, deflated and stored", async () => {
    const text = new TextEncoder().encode("void main() { o_color = vec4(1.0); }\n".repeat(40));
    const noise = new Uint8Array(300).map((_, i) => (i * 2654435761) >>> 24);
    const zip = await writeZip({
      "pack.json": text,
      "a/b/noise.bin": noise,
      "empty.txt": new Uint8Array(),
    });
    const source = await zipSource(zip);
    expect([...(await source.files()).entries()]).toEqual([
      ["pack.json", text.byteLength],
      ["a/b/noise.bin", 300],
      ["empty.txt", 0],
    ]);
    expect(await source.read("pack.json")).toEqual(text);
    expect(await source.read("a/b/noise.bin")).toEqual(noise);
    expect(zip.byteLength).toBeLessThan(text.byteLength); // the text was deflated
  });

  it("gives the same bytes for the same files", async () => {
    const files = { "x.txt": new TextEncoder().encode("same") };
    expect(await writeZip(files)).toEqual(await writeZip(files));
  });
});

describe("buildCatalogue", () => {
  it("lists every pack and item the app ships, with hashes and archives", async () => {
    const { index, archives, problems } = await buildCatalogue(sources());
    expect(problems).toEqual([]);
    expect(index.format).toBe(CATALOGUE_FORMAT);
    expect(index.packs.map((p) => `${p.id}@${p.version}`)).toEqual([
      "builtin.effects@1.0.0",
      "builtin.transitions@1.0.0",
      "example.retro-vhs@1.0.0",
      "example.soft-wipe@1.0.0",
      "example.teal-orange@1.0.0",
    ]);
    expect(index.items.filter((i) => i.pack === "builtin.effects")).toHaveLength(15);
    expect(index.items.filter((i) => i.pack === "builtin.transitions")).toHaveLength(12);
    const crossfade = index.items.find((i) => i.key === "builtin.transitions/crossfade@1.0.0");
    expect(crossfade?.kind).toBe("transition");
    expect(crossfade?.transition?.overlap).toBe(true);
    expect(crossfade?.transition?.defaultDuration).toBeGreaterThan(0);
    expect(index.items.find((i) => i.pack === "example.teal-orange")?.kind).toBe("filter");
    for (const [i, source] of sources().entries()) {
      const pack = index.packs[i];
      if (!pack) throw new Error("missing pack");
      expect(pack.hash).toBe(await hashOf(source.files));
      const archive = archives.get(pack.archive);
      if (!archive) throw new Error("missing archive");
      expect(pack.size).toBe(archive.byteLength);
      // The archive holds exactly the pack: the same files hash to the pin.
      const files = await filesFromArchive(archive);
      expect(Object.keys(files).sort()).toEqual(Object.keys(source.files).sort());
      expect(await matchesPin(pack, files)).toBe(true);
    }
  });

  it("is the same every time it is built", async () => {
    const a = await buildCatalogue(sources());
    const b = await buildCatalogue(sources());
    expect(JSON.stringify(a.index)).toBe(JSON.stringify(b.index));
    for (const [name, bytes] of a.archives) expect(b.archives.get(name)).toEqual(bytes);
  });

  it("is much smaller than the packs it lists", async () => {
    const { index } = await buildCatalogue(sources());
    const packs = sources().reduce(
      (sum, s) => sum + Object.values(s.files).reduce((n, f) => n + f.byteLength, 0),
      0,
    );
    // (1/7: the registry added each archive's hash, licence and author, S3.7.)
    expect(JSON.stringify(index).length).toBeLessThan(packs / 7);
  });

  it("adds the stills and previews it is given", async () => {
    const { index } = await buildCatalogue(sources().slice(0, 1), (pack, version, item) =>
      item === "vignette" ? { thumbnail: `t/${pack}@${version}/${item}.webp` } : {},
    );
    const vignette = index.items.find((i) => i.item === "vignette");
    expect(vignette?.thumbnail).toBe("t/builtin.effects@1.0.0/vignette.webp");
    expect(vignette?.preview).toBeUndefined();
    expect(index.items.filter((i) => i.thumbnail)).toHaveLength(1);
  });

  it("leaves out a pack that does not validate, saying why, and a pack listed twice", async () => {
    const broken = packBytes({ "pack.json": "{}" });
    const vhs = sources()[2] as CatalogueSource;
    const { index, problems } = await buildCatalogue([{ files: broken, builtin: false }, vhs, vhs]);
    expect(index.packs.map((p) => p.id)).toEqual(["example.retro-vhs"]);
    expect(problems.length).toBeGreaterThan(1);
    expect(problems.at(-1)).toMatch(/listed twice/);
  });

  it("refuses a builtin pack that is not marked as the app's own", async () => {
    const effects = sources()[0] as CatalogueSource;
    const { index } = await buildCatalogue([{ files: effects.files, builtin: false }]);
    expect(index.packs).toEqual([]);
  });
});

describe("parseCatalogue", () => {
  it("reads what buildCatalogue writes, through JSON", async () => {
    const { index } = await buildCatalogue(sources());
    expect(parseCatalogue(JSON.parse(JSON.stringify(index)))).toEqual(index);
  });

  it("refuses anything else", () => {
    expect(parseCatalogue(null)).toBeNull();
    expect(
      parseCatalogue({ format: CATALOGUE_FORMAT, formatVersion: 2, packs: [], items: [] }),
    ).toBeNull();
    expect(
      parseCatalogue({ format: CATALOGUE_FORMAT, formatVersion: 1, packs: [{ id: 1 }], items: [] }),
    ).toBeNull();
  });
});
