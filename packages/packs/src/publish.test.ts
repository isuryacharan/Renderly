// Publishing: the first publish writes archives, index, search index and signature; publishing
// again adds only new versions; a published version never changes; yanks hide a version without
// removing it; the search index finds items by word prefixes.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { filesFromArchive, type CatalogueSource } from "./catalogue";
import { sha256Of } from "./hash";
import { INDEX_FILE, publishCatalogue, SEARCH_FILE, searchItems, searchWords } from "./publish";
import { matchesPin } from "./resolve";
import { generateSigningKeys, SIGNATURE_FILE } from "./signature";
import { readStoreIndex } from "./store";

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

const vhs = (): CatalogueSource => ({
  files: folder(join(REPO, "docs/packs/examples/retro-vhs")),
  builtin: false,
});
const wipe = (): CatalogueSource => ({
  files: folder(join(REPO, "docs/packs/examples/soft-wipe")),
  builtin: false,
});

/** The same pack at another version (and, optionally, another shader). */
function bumped(source: CatalogueSource, version: string, shaderChange = ""): CatalogueSource {
  const files = { ...source.files };
  const manifest = JSON.parse(new TextDecoder().decode(files["pack.json"])) as {
    version: string;
  };
  files["pack.json"] = new TextEncoder().encode(JSON.stringify({ ...manifest, version }));
  if (shaderChange) {
    const path = "effects/retro-vhs/vhs.frag";
    files[path] = new TextEncoder().encode(
      new TextDecoder().decode(files[path]) + `\n// ${shaderChange}\n`,
    );
  }
  return { files, builtin: source.builtin };
}

const json = (bytes: Uint8Array | undefined) =>
  JSON.parse(new TextDecoder().decode(bytes)) as unknown;

describe("publishCatalogue", () => {
  it("writes the archives, the index, the search index and the signature", async () => {
    const TEST = await generateSigningKeys();
    const out = await publishCatalogue({
      sources: [vhs(), wipe()],
      store: true,
      date: "2026-12-04",
      signingKey: TEST.privateKey,
    });
    expect(out.problems).toEqual([]);
    expect(out.added).toEqual(["example.retro-vhs@1.0.0", "example.soft-wipe@1.0.0"]);
    expect([...out.files.keys()].sort()).toEqual([
      "example.retro-vhs@1.0.0.zip",
      "example.soft-wipe@1.0.0.zip",
      INDEX_FILE,
      SIGNATURE_FILE,
      SEARCH_FILE,
    ]);
    const checked = await readStoreIndex(
      out.files.get(INDEX_FILE) as Uint8Array,
      out.files.get(SIGNATURE_FILE) as Uint8Array,
      [TEST.publicKey],
    );
    expect(checked.ok && checked.index).toEqual(out.index);
    for (const pack of out.index.packs) {
      const archive = out.files.get(pack.archive) as Uint8Array;
      expect(pack.sha256).toBe(await sha256Of(archive));
      expect(await matchesPin(pack, await filesFromArchive(archive))).toBe(true);
      expect(pack.license).toMatch(/^(Apache-2.0|MIT)$/);
      expect(pack.author?.name).toBe("Renderly contributors");
      expect(pack.published).toBe("2026-12-04");
    }
    expect(json(out.files.get(SEARCH_FILE))).toEqual(out.search);
  });

  it("adds only new versions, keeps old ones, and offers the newest", async () => {
    const first = await publishCatalogue({ sources: [vhs()], store: true, date: "2026-12-04" });
    const again = await publishCatalogue({
      sources: [vhs()],
      previous: first.index,
      store: true,
      date: "2026-12-04",
    });
    expect(again.added).toEqual([]);
    expect(again.unchanged).toEqual(["example.retro-vhs@1.0.0"]);
    expect([...again.files.keys()].sort()).toEqual([INDEX_FILE, SEARCH_FILE]);
    expect(again.index).toEqual(first.index);

    // 1.1.0 replaces the source in the registry; 1.0.0 stays published for projects that pin it.
    const next = await publishCatalogue({
      sources: [bumped(vhs(), "1.1.0", "sharper")],
      previous: again.index,
      store: true,
      date: "2026-12-04",
    });
    expect(next.added).toEqual(["example.retro-vhs@1.1.0"]);
    expect([...next.files.keys()]).toContain("example.retro-vhs@1.1.0.zip");
    expect(next.index.packs.map((p) => p.version)).toEqual(["1.0.0", "1.1.0"]);
    expect(next.index.items.map((i) => i.key)).toEqual(["example.retro-vhs/retro-vhs@1.1.0"]);
    expect(next.index.packs[0]).toEqual(first.index.packs[0]);
  });

  it("refuses a published version whose files changed", async () => {
    const first = await publishCatalogue({ sources: [vhs()], store: true, date: "2026-12-04" });
    const changed = bumped(vhs(), "1.0.0", "a quiet fix");
    const out = await publishCatalogue({
      sources: [changed],
      previous: first.index,
      store: true,
      date: "2026-12-04",
    });
    expect(out.problems).toEqual([
      expect.stringMatching(
        /^example\.retro-vhs@1\.0\.0 is already published and a version never changes/,
      ),
    ]);
    expect(out.added).toEqual([]);
    expect(out.index.packs).toEqual(first.index.packs);
    expect([...out.files.keys()].some((p) => p.endsWith(".zip"))).toBe(false);
  });

  it("yanks a version: still listed and downloadable, no longer offered", async () => {
    const first = await publishCatalogue({ sources: [vhs()], store: true, date: "2026-12-04" });
    const both = await publishCatalogue({
      sources: [bumped(vhs(), "1.1.0", "broken")],
      previous: first.index,
      store: true,
      date: "2026-12-04",
    });
    const yank = {
      id: "example.retro-vhs",
      version: "1.1.0",
      reason: "flashes",
      date: "2026-12-04",
    };
    // The CDN, as the publish job sees it: every archive published so far.
    const cdn = new Map([...first.files, ...both.files]);
    const archiveOf = async (pack: { archive: string }) => cdn.get(pack.archive) ?? null;
    const out = await publishCatalogue({
      sources: [bumped(vhs(), "1.1.0", "broken")],
      previous: both.index,
      yanked: [yank],
      store: true,
      date: "2026-12-04",
      archiveOf,
    });
    expect(out.problems).toEqual([]);
    const yanked = out.index.packs.find((p) => p.version === "1.1.0");
    expect(yanked?.yanked).toBe(true);
    expect(yanked?.yankedReason).toBe("flashes (yanked 2026-12-04)");
    expect(yanked?.archive).toBe("example.retro-vhs@1.1.0.zip");
    // The items offered are 1.0.0's again, read back from its published archive.
    expect(out.index.items.map((i) => i.key)).toEqual(["example.retro-vhs/retro-vhs@1.0.0"]);
    // Without the archive that cannot be done, and the publish says so.
    const blind = await publishCatalogue({
      sources: [bumped(vhs(), "1.1.0", "broken")],
      previous: both.index,
      yanked: [yank],
      store: true,
      date: "2026-12-04",
    });
    expect(blind.problems).toEqual(["the items of example.retro-vhs@1.0.0 could not be read back"]);
    // Un-yanked when the entry is removed.
    const back = await publishCatalogue({
      sources: [bumped(vhs(), "1.1.0", "broken")],
      previous: out.index,
      store: true,
      date: "2026-12-04",
    });
    expect(back.index.packs.every((p) => !p.yanked)).toBe(true);
    expect(back.index.items.map((i) => i.version)).toEqual(["1.1.0"]);
    // A yank of something never published is a problem, not a silent no-op.
    const stray = await publishCatalogue({
      sources: [vhs()],
      previous: first.index,
      yanked: [{ ...yank, version: "9.0.0" }],
    });
    expect(stray.problems).toEqual([
      "yanked.json names example.retro-vhs@9.0.0, which is not published",
    ]);
  });

  it("keeps the sources' order and the app's archive names with no previous index", async () => {
    const out = await publishCatalogue({ sources: [wipe(), vhs()] });
    expect(out.index.packs.map((p) => p.archive)).toEqual([
      "example.soft-wipe@1.0.0.zip",
      "example.retro-vhs@1.0.0.zip",
    ]);
  });
});

describe("search index", () => {
  it("finds items by the starts of their words", async () => {
    const out = await publishCatalogue({ sources: [vhs(), wipe()] });
    expect(searchItems(out.search, "vhs")).toEqual(["example.retro-vhs/retro-vhs@1.0.0"]);
    expect(searchItems(out.search, "RETRO tap")).toEqual(["example.retro-vhs/retro-vhs@1.0.0"]);
    expect(searchItems(out.search, "transition")).toEqual(["example.soft-wipe/soft-wipe@1.0.0"]);
    expect(searchItems(out.search, "nothing-like-it")).toEqual([]);
    expect(searchItems(out.search, "")).toHaveLength(2);
    expect(searchWords("Über-Glow 2, über")).toEqual(["über", "glow", "2"]);
  });
});
