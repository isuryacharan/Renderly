import { describe, expect, it } from "vitest";
import type { ExportSnapshot } from "../export/snapshot";
import { ByteNames, contentOf } from "./identity";

const file = { name: "a.mp4" } as File;
const snapshot = (lut: number[], hash = "sha256-one") =>
  ({
    files: [file],
    luts: { l1: { size: 2, data: new Float32Array(lut) } },
    stickers: {},
    images: {},
    backgroundImages: {},
    fonts: [{ key: { family: "Geist" }, files: [{ bytes: new Uint8Array(lut) }] }],
    effects: { "p/glow@1.0.0": { hash } },
    textItems: {},
  }) as unknown as ExportSnapshot;

/** Names once every hash asked for is known. */
async function settled(snap: ExportSnapshot) {
  let ready = 0;
  const bytes = new ByteNames(() => ready++);
  contentOf(snap, bytes, () => "media");
  while (ready < 2) await new Promise((resolve) => setTimeout(resolve, 1));
  return contentOf(snap, bytes, () => "media");
}

describe("what pictures are made of", () => {
  it("has no name while the bytes are being hashed", () => {
    const { content } = contentOf(snapshot([1, 2]), new ByteNames(() => {}), () => null);
    expect(content.lut("l1")).toBeNull();
    expect(content.fonts()).toBeNull();
    expect(content.media(0)).toBeNull();
  });

  it("is named by its bytes, not by its id", async () => {
    const one = await settled(snapshot([1, 2]));
    const again = await settled(snapshot([1, 2]));
    const other = await settled(snapshot([1, 3]));
    expect(one.content.lut("l1")).toMatch(/^2:/);
    expect(again.content.lut("l1")).toBe(one.content.lut("l1"));
    expect(again.stamp).toBe(one.stamp);
    expect(other.content.lut("l1")).not.toBe(one.content.lut("l1"));
    expect(other.content.fonts()).not.toBe(one.content.fonts());
    expect(other.stamp).not.toBe(one.stamp);
    expect(one.content.media(0)).toBe("media");
  });

  it("knows a pack item only by the copy a project pins", async () => {
    const { content } = await settled(snapshot([1, 2]));
    expect(content.effect("p/glow@1.0.0", "sha256-one")).toBe("sha256-one");
    expect(content.effect("p/glow@1.0.0", "sha256-two")).toBeNull();
    expect(content.effect("p/blur@1.0.0", "")).toBeNull();
  });
});
