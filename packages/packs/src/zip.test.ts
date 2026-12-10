import { describe, expect, it } from "vitest";
import { crc32, loadPackFromArchive, ZIP_LIMITS, zipSource } from "./index";
import { writeZip, type ZipEntry } from "./test-fixtures";

const PACK = JSON.stringify({ hello: "world" });

async function reason(entries: ZipEntry[] | Uint8Array): Promise<string> {
  const bytes = entries instanceof Uint8Array ? entries : writeZip(entries);
  try {
    const source = await zipSource(bytes);
    for (const path of (await source.files()).keys()) await source.read(path);
    return "ok";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("zip reader", () => {
  it("computes CRC-32 as zip does", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("reads stored and deflated entries, by whole file and by range", async () => {
    const big = "abcdefghij".repeat(5000);
    const source = await zipSource(
      writeZip([
        { name: "pack.json", data: PACK, method: 0 },
        { name: "a/b.txt", data: big },
        { name: "empty.txt", data: "", method: 8 },
      ]),
    );
    expect([...(await source.files())]).toEqual([
      ["pack.json", PACK.length],
      ["a/b.txt", big.length],
      ["empty.txt", 0],
    ]);
    expect(new TextDecoder().decode(await source.read("a/b.txt"))).toBe(big);
    expect(new TextDecoder().decode(await source.readRange("pack.json", 0, 5))).toBe(
      PACK.slice(0, 5),
    );
    expect(new TextDecoder().decode(await source.readRange("a/b.txt", 3, 7))).toBe("defg");
    expect((await source.read("empty.txt")).byteLength).toBe(0);
  });

  it("uses a single top folder as the pack root, and skips hidden files", async () => {
    const source = await zipSource(
      writeZip([
        { name: "my-pack/pack.json", data: PACK },
        { name: "my-pack/.DS_Store", data: "x" },
        { name: "my-pack/.git/config", data: "x" },
        { name: "my-pack/e/effect.json", data: "{}" },
      ]),
    );
    expect([...(await source.files()).keys()]).toEqual(["pack.json", "e/effect.json"]);
  });

  it.each([
    [
      "not a zip",
      new TextEncoder().encode("just some text that is long enough"),
      "is not a zip archive",
    ],
    ["too short", new Uint8Array(4), "too short"],
    [
      "an encrypted entry",
      [{ name: "pack.json", data: PACK, flags: 1 }],
      'encrypted entry "pack.json"',
    ],
    [
      "another compression method",
      [
        { name: "pack.json", data: PACK, method: 0 },
        { name: "x.bin", data: "x", method: 12 },
      ],
      "compression method 12",
    ],
    [
      "a name with ..",
      [{ name: "../evil.json", data: PACK, method: 0 }],
      'unsafe entry name "../evil.json"',
    ],
    ["an absolute name", [{ name: "/etc/pack.json", data: PACK, method: 0 }], "unsafe entry name"],
    ["a drive letter", [{ name: "C:/pack.json", data: PACK, method: 0 }], "unsafe entry name"],
    ["a backslash", [{ name: "a\\pack.json", data: PACK, method: 0 }], "unsafe entry name"],
    [
      "a repeated name",
      [
        { name: "pack.json", data: PACK, method: 0 },
        { name: "pack.json", data: PACK, method: 0 },
      ],
      'has the entry "pack.json" twice',
    ],
    ["a wrong checksum", [{ name: "pack.json", data: PACK, crc: 1234 }], "fails its checksum"],
  ] as [string, ZipEntry[] | Uint8Array, string][])(
    "refuses %s",
    async (_name, entries, message) => {
      expect(await reason(entries)).toContain(message);
    },
  );

  it("refuses an entry that inflates past its declared size", async () => {
    const bytes = writeZip([{ name: "pack.json", data: PACK }]);
    // Shrink the declared size in the central directory.
    const cd = bytes.length - 22 - (46 + "pack.json".length);
    new DataView(bytes.buffer).setUint32(cd + 24, 3, true);
    expect(await reason(bytes)).toContain("inflates past its declared size");
  });

  it("refuses an archive whose entries would unpack past the limit, before inflating any", async () => {
    // A zip bomb: 4 MB of zeros deflate to a few kilobytes; 33 of them claim 132 MB.
    const zeros = new Uint8Array(4 * 1024 * 1024);
    const entries: ZipEntry[] = [{ name: "pack.json", data: PACK }];
    for (let i = 0; i < 33; i++) entries.push({ name: `z/${i}.bin`, data: zeros });
    const bytes = writeZip(entries);
    expect(bytes.length).toBeLessThan(400_000);
    await expect(zipSource(bytes)).rejects.toThrow(/unpacks to more than 128 MB/);
    // Under the limit the same entries read as before.
    expect(await reason(entries.slice(0, 4))).toBe("ok");
  }, 30_000);

  it("refuses a size declared past the limit even when the data is small", async () => {
    const bytes = writeZip([{ name: "pack.json", data: PACK }]);
    const cd = bytes.length - 22 - (46 + "pack.json".length);
    new DataView(bytes.buffer).setUint32(cd + 24, ZIP_LIMITS.unpackedBytes + 1, true);
    expect(await reason(bytes)).toMatch(/unpacks to more than/);
  });

  it("refuses an archive with too many entries", async () => {
    const entries: ZipEntry[] = [];
    for (let i = 0; i <= ZIP_LIMITS.entries; i++)
      entries.push({ name: `f/${i}.txt`, data: "", method: 0 });
    expect(await reason(entries)).toMatch(/entries; a pack archive may have at most 4096/);
  });

  it("refuses ZIP64 archives", async () => {
    const bytes = writeZip([{ name: "pack.json", data: PACK, method: 0 }]);
    new DataView(bytes.buffer).setUint16(bytes.length - 22 + 10, 0xffff, true);
    new DataView(bytes.buffer).setUint16(bytes.length - 22 + 8, 0xffff, true);
    expect(await reason(bytes)).toContain("ZIP64");
  });

  it("reports archive problems as pack issues", async () => {
    const result = await loadPackFromArchive(new Uint8Array(10), { name: "vhs.zip" });
    expect(result).toEqual({
      ok: false,
      issues: [
        {
          file: "vhs.zip",
          path: "",
          message: "is not a zip archive (too short)",
          severity: "error",
        },
      ],
    });
    const damaged = await loadPackFromArchive(
      writeZip([{ name: "pack.json", data: PACK, crc: 7 }]),
      { name: "x.zip" },
    );
    // A damaged entry is reported against the file it holds.
    expect(damaged.issues[0]).toMatchObject({
      file: "pack.json",
      message: 'cannot be read: the archive is damaged ("pack.json" fails its checksum)',
    });
  });
});
