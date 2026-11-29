import {
  newProject,
  ProjectStore,
  type Project,
  type ProjectLut,
  type Sequence,
} from "@renderly/core";
import { parseCube, type LutData } from "@renderly/engine";
import { describe, expect, it } from "vitest";
import { applyLut, filterKey, isLutKey, matchingLut, projectLutKey, type LutShelf } from "./apply";
import { FilterLibrary } from "./filters";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

/** A 2-point table that swaps red and blue. */
const SWAP = [
  'TITLE "Swap"',
  "LUT_3D_SIZE 2",
  ...[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))),
].join("\n");

/** Two picture clips on V1. */
function project(luts: ProjectLut[] = []): Project {
  const base = newProject("LUTs");
  const clip = (name: string, start: number) => ({
    id: id(`c${name}`),
    media: id("mv"),
    start: start * SEC,
    duration: 2 * SEC,
    in: 0,
    speed: 1,
    enabled: true,
    components: [],
  });
  return {
    ...base,
    luts,
    media: [
      {
        id: id("mv"),
        name: "v.mp4",
        link: "handle",
        path: "v.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc", rotation: 0 },
      },
    ],
    sequences: [
      {
        ...(base.sequences[0] as Sequence),
        tracks: [{ id: id("tv"), kind: "video", clips: [clip("a", 0), clip("b", 2)] }],
      } as unknown as Sequence,
    ],
  } as Project;
}

/** The project's luts/ folder in memory. */
function shelf(): LutShelf & { files: Map<string, string> } {
  const loaded = new Map<string, LutData>();
  const files = new Map<string, string>();
  let n = 0;
  return {
    files,
    get: (lut) => loaded.get(lut),
    all: () => loaded,
    write: (text, fallbackName) => {
      const parsed = parseCube(text);
      if (!parsed.ok) return Promise.resolve({ ok: false, reason: parsed.reason });
      const lutId = id(`k${n++}`);
      const file = `luts/${lutId}.cube`;
      files.set(file, text);
      loaded.set(lutId, parsed.lut);
      return Promise.resolve({
        ok: true,
        lut: { id: lutId, name: parsed.title ?? fallbackName, size: parsed.lut.size, file },
      });
    },
  };
}

async function filters(): Promise<FilterLibrary> {
  const library = new FilterLibrary(() => Promise.resolve(null));
  await library.install({
    "pack.json": JSON.stringify({
      format: "renderly-pack",
      formatVersion: 1,
      id: "test.swap",
      version: "1.0.0",
      name: "Swap",
      author: { name: "Tests" },
      license: "CC0-1.0",
      items: [{ type: "filter", path: "filters/swap/filter.json" }],
    }),
    "filters/swap/filter.json": JSON.stringify({
      id: "swap",
      name: "Swap red and blue",
      category: "looks",
      lut: "swap.cube",
      intensity: 0.6,
    }),
    "filters/swap/swap.cube": SWAP,
  });
  return library;
}

const lutOf = (store: ProjectStore, clip: string) =>
  (store.project.sequences[0]?.tracks[0]?.clips.find((c) => c.id === clip)?.components ?? []).find(
    (c) => (c as { type: string }).type === "lut",
  ) as { lut: string; intensity: number } | undefined;

describe("the LUTs tab", () => {
  it("keeps a pack's filter items with their table and .cube text", async () => {
    const library = await filters();
    const entry = library.get("test.swap/swap@1.0.0");
    expect(entry?.item.intensity).toBe(0.6);
    expect(entry?.lut.size).toBe(2);
    expect(entry?.text).toBe(SWAP);
  });

  it("keeps a PNG filter as the .cube text of its table", async () => {
    // A 2-point strip (4 × 2): the decoder is the browser's in the app.
    const rgba = new Uint8ClampedArray(4 * 2 * 4).fill(255);
    const library = new FilterLibrary(() => Promise.resolve({ width: 4, height: 2, rgba }));
    await library.install({
      "pack.json": JSON.stringify({
        format: "renderly-pack",
        formatVersion: 1,
        id: "test.white",
        version: "1.0.0",
        name: "White",
        author: { name: "Tests" },
        license: "MIT",
        items: [{ type: "filter", path: "filter.json" }],
      }),
      "filter.json": JSON.stringify({
        id: "white",
        name: "White",
        lut: "white.png",
        lutLayout: "strip",
      }),
      // A real PNG header the validator reads the size from (IHDR 4 × 2).
      "white.png": pngHeader(4, 2),
    });
    const entry = library.get("test.white/white@1.0.0");
    expect(entry?.lut.size).toBe(2);
    expect([...(entry?.lut.data ?? [])].every((v) => v === 1)).toBe(true);
    expect(entry?.text.startsWith('TITLE "White"\nLUT_3D_SIZE 2\n')).toBe(true);
  });

  it("applies a project LUT to the selected clips in one undo step", async () => {
    const store = new ProjectStore(
      project([{ id: id("kp"), name: "Mine", size: 2, file: "luts/kp00000000000000.cube" }]),
    );
    const library = await filters();
    const result = await applyLut(store, shelf(), library, projectLutKey(id("kp")), [
      id("ca"),
      id("cb"),
    ]);
    expect(result).toEqual({ ok: true, lut: id("kp") });
    expect(lutOf(store, id("ca"))).toMatchObject({ lut: id("kp"), intensity: 1 });
    expect(lutOf(store, id("cb"))?.lut).toBe(id("kp"));
    store.undo();
    expect(lutOf(store, id("ca"))).toBeUndefined();
  });

  it("writes a filter into the project and applies it at its intensity, in one undo step", async () => {
    const store = new ProjectStore(project());
    const luts = shelf();
    const library = await filters();
    const result = await applyLut(store, luts, library, filterKey("test.swap/swap@1.0.0"), [
      id("ca"),
    ]);
    if (!result.ok) throw new Error(result.message);
    expect(store.project.luts).toEqual([
      { id: result.lut, name: "Swap red and blue", size: 2, file: `luts/${result.lut}.cube` },
    ]);
    expect(luts.files.get(`luts/${result.lut}.cube`)).toBe(SWAP);
    expect(lutOf(store, id("ca"))).toMatchObject({ lut: result.lut, intensity: 0.6 });
    // Applied again elsewhere: the project's copy is reused, not added twice.
    const again = await applyLut(store, luts, library, filterKey("test.swap/swap@1.0.0"), [
      id("cb"),
    ]);
    expect(again).toEqual({ ok: true, lut: result.lut });
    expect(store.project.luts).toHaveLength(1);
    expect(matchingLut(store.project.luts, luts, library.get("test.swap/swap@1.0.0")!.lut)).toBe(
      result.lut,
    );
    store.undo();
    store.undo();
    expect(store.project.luts).toEqual([]);
    expect(lutOf(store, id("ca"))).toBeUndefined();
  });

  it("refuses no clips, an unknown key and a LUT no longer in the project", async () => {
    const store = new ProjectStore(project());
    const library = await filters();
    const revision = store.project.revision;
    expect((await applyLut(store, shelf(), library, projectLutKey(id("kx")), [])).ok).toBe(false);
    expect((await applyLut(store, shelf(), library, projectLutKey(id("kx")), [id("ca")])).ok).toBe(
      false,
    );
    expect(
      (await applyLut(store, shelf(), library, filterKey("no.such/x@1.0.0"), [id("ca")])).ok,
    ).toBe(false);
    expect(store.project.revision).toBe(revision);
  });

  it("tells LUT keys from effect keys", () => {
    expect(isLutKey(projectLutKey("x"))).toBe(true);
    expect(isLutKey(filterKey("a.b/c@1.0.0"))).toBe(true);
    expect(isLutKey("builtin.effects/vignette@1.0.0")).toBe(false);
  });
});

/** The first bytes of a PNG: signature and an IHDR chunk with the size (enough for the check). */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}
