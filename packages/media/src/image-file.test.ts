import { describe, expect, it } from "vitest";
import { frameMicros, imageFormatOf } from "./image-file";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );
const iso = (major: string, ...also: string[]) =>
  bytes([0, 0, 0, 16 + 4 * also.length], "ftyp", major, [0, 0, 0, 0], ...also, "mdat");

describe("image files by their first bytes", () => {
  it("knows each format whatever the file is called", () => {
    expect(imageFormatOf(bytes([0x89], "PNG\r\n"))).toBe("png");
    expect(imageFormatOf(bytes([0xff, 0xd8, 0xff, 0xe1]))).toBe("jpeg");
    expect(imageFormatOf(bytes("GIF89a"))).toBe("gif");
    expect(imageFormatOf(bytes("RIFF", [9, 9, 9, 9], "WEBPVP8X"))).toBe("webp");
    expect(imageFormatOf(iso("avif", "mif1"))).toBe("avif");
    expect(imageFormatOf(iso("avis"))).toBe("avif");
    expect(imageFormatOf(iso("mif1", "avif"))).toBe("avif");
  });

  it("tells phone photos apart from videos and sound", () => {
    expect(imageFormatOf(iso("heic", "mif1"))).toBe("heic");
    expect(imageFormatOf(iso("isom", "avc1"))).toBeNull();
    expect(imageFormatOf(bytes("RIFF", [9, 9, 9, 9], "WAVEfmt "))).toBeNull();
    expect(imageFormatOf(bytes("OggS"))).toBeNull();
    expect(imageFormatOf(new Uint8Array(0))).toBeNull();
  });

  it("gives frames without a length a tenth of a second", () => {
    expect([40_000, 0, null].map((duration) => frameMicros({ duration }))).toEqual([
      40_000, 100_000, 100_000,
    ]);
  });
});
