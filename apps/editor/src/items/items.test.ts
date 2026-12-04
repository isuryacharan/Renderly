import { ADJUST_POSITIVE, ADJUST_SIGNED, type Clip } from "@renderly/core";
import { ADJUST_POSITIVE_FIELDS, ADJUST_SIGNED_FIELDS } from "@renderly/packs";
import { describe, expect, it } from "vitest";
import { ItemLibrary, presetCategory } from "./library";
import { adjustmentFromClip, animationFromClip, curveFromClip, slug } from "./personal-pack";

const S = 705_600_000;

const clip = (components: unknown[]): Clip =>
  ({
    id: "c".padEnd(16, "0"),
    start: 0,
    duration: 2 * S,
    in: 0,
    speed: 1,
    enabled: true,
    components,
  }) as Clip;

describe("presets from a clip (Save as pack item)", () => {
  it("adjustment presets have the project's colour fields", () => {
    expect([...ADJUST_SIGNED_FIELDS]).toEqual([...ADJUST_SIGNED]);
    expect([...ADJUST_POSITIVE_FIELDS]).toEqual([...ADJUST_POSITIVE]);
  });

  it("makes an animation relative to the clip's own values, over its length", () => {
    const def = animationFromClip(
      clip([
        {
          type: "transform",
          opacity: 0.5,
          scale: [0.5, 0.5],
          position: [0.1, 0],
          rotation: 10,
          keys: {
            opacity: [
              { t: 0, v: 0, ease: "linear" },
              { t: S, v: 0.5, ease: "linear" },
            ],
            scale: [
              { t: 0, v: [1, 1], ease: "bezier", out: [S / 3, 0] },
              { t: 2 * S, v: [0.5, 0.5], ease: "linear", in: [-S / 3, 0] },
            ],
          },
        },
      ]),
      "Mine",
    );
    expect(def?.kind).toBe("combo");
    expect(def?.keys.opacity).toEqual([
      { t: 0, v: 0, ease: "linear" },
      { t: 0.5, v: 1 },
    ]);
    expect(def?.keys.scale?.[0]).toEqual({ t: 0, v: [2, 2], ease: [1 / 6, 0, 5 / 6, 1] });
  });

  it("refuses clips with nothing to save", () => {
    expect(animationFromClip(clip([{ type: "transform" }]), "x")).toBeNull();
    expect(curveFromClip(clip([]), "x")).toBeNull();
    expect(adjustmentFromClip(clip([{ type: "adjust", saturation: 0 }]), "x")).toBeNull();
    expect(adjustmentFromClip(clip([{ type: "adjust", saturation: -1 }]), "x")?.values).toEqual({
      saturation: -1,
    });
  });

  it("names items as lowercase words joined by dashes", () => {
    expect(slug("Warm Sunset!")).toBe("warm-sunset");
    expect(slug("  ")).toBe("preset");
  });
});

describe("item library", () => {
  const none = {
    items: () => [],
    item: () => undefined,
    load: async () => ({ ok: false as const, reasons: [] }),
    pack: () => undefined,
    url: (p: string) => p,
  };

  it("lists a pack's presets by kind and its stickers with their picture", async () => {
    const library = new ItemLibrary(none as never);
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0,
      4, 0, 0, 0, 4, 8, 6, 0, 0, 0, 0, 0, 0, 0,
    ]);
    await library.install({
      "pack.json": JSON.stringify({
        format: "renderly-pack",
        formatVersion: 1,
        id: "someone.bits",
        version: "1.0.0",
        name: "Bits",
        author: { name: "Someone" },
        license: "MIT",
        items: [
          { type: "animation", path: "a.json" },
          { type: "curve", path: "c.json" },
          { type: "sticker", path: "s.json" },
        ],
      }),
      "a.json": JSON.stringify({
        id: "rise",
        name: "Rise",
        kind: "in",
        keys: {
          opacity: [
            { t: 0, v: 0 },
            { t: 1, v: 1 },
          ],
        },
      }),
      "c.json": JSON.stringify({
        id: "soft",
        name: "Soft",
        kind: "easing",
        bezier: [0.4, 0, 0.2, 1],
      }),
      "s.json": JSON.stringify({ id: "dot", name: "Dot", kind: "image", file: "dot.png" }),
      "dot.png": png,
    });
    expect(library.presets().map((p) => p.key)).toEqual([
      "someone.bits/rise@1.0.0",
      "someone.bits/soft@1.0.0",
    ]);
    expect(library.curves("easing").map((c) => c.def.name)).toEqual(["Soft"]);
    const [sticker] = library.stickers();
    expect(sticker?.data).toMatchObject({
      key: "someone.bits/dot@1.0.0",
      kind: "image",
      mime: "image/png",
    });
    expect(sticker?.hash).toMatch(/^sha256-/);
    expect(library.entries("presets").map((e) => e.category)).toEqual(["animation-in", "easing"]);
    expect(presetCategory({ kind: "adjustment" })).toBe("adjustment");
  });
});
