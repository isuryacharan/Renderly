// The project file's zip layer (packages/storage/src/big-zip.ts) against another zip program, and
// past 4 GB. The second takes about a minute of checksums: run it with RENDERLY_BIG=1.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readZip, ZipWriter } from "../packages/storage/src/big-zip";

const bytes = (length, seed) => Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 7) & 0xff);
const python = spawnSync("python", ["--version"]).status === 0;

/** A file of zeros with a few real stretches, so gigabytes fit in a test. */
class SparseBlob {
  constructor(size, parts = new Map(), from = 0) {
    Object.assign(this, { size, parts, from });
  }
  slice(start = 0, end = this.size) {
    const to = Math.min(end, this.size);
    return new SparseBlob(Math.max(0, to - start), this.parts, this.from + start);
  }
  async arrayBuffer() {
    const out = new Uint8Array(this.size);
    for (const [at, data] of this.parts) {
      const start = Math.max(at, this.from);
      const end = Math.min(at + data.length, this.from + this.size);
      if (start < end) out.set(data.subarray(start - at, end - at), start - this.from);
    }
    return out.buffer;
  }
}

describe("the project file's zip", () => {
  it.runIf(python).each([undefined, 0, 600])(
    "is read by another program (limit %s)",
    async (limit) => {
      const folder = mkdtempSync(join(tmpdir(), "renderly-zip-"));
      try {
        const out = new Uint8Array(10_000);
        const zip = new ZipWriter(
          { write: async ({ position, data }) => out.set(data, position) },
          limit,
        );
        await zip.add("media/été.bin", new Blob([bytes(500, 1)]));
        await zip.add("project.json", new Blob([bytes(700, 2)]));
        await zip.finish();
        const path = join(folder, "a.zip");
        writeFileSync(path, out.subarray(0, zip.bytes));
        const code =
          "import sys,zipfile,json;a=zipfile.ZipFile(sys.argv[1]);" +
          "print(json.dumps([a.testzip(),[[i.filename,i.file_size] for i in a.infolist()]]))";
        const said = execFileSync("python", ["-c", code, path], { encoding: "utf8" });
        expect(JSON.parse(said)).toEqual([
          null,
          [
            ["media/été.bin", 500],
            ["project.json", 700],
          ],
        ]);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.env.RENDERLY_BIG)(
    "takes a file over 4 GB, and what follows it",
    async () => {
      const at = 2 ** 32 + 5;
      const big = new SparseBlob(Math.floor(4.3 * 1024 ** 3), new Map([[at, bytes(1000, 3)]]));
      const parts = new Map();
      const zip = new ZipWriter({
        write: async ({ position, data }) => {
          if (data.length < 4096 || data.some((b) => b !== 0)) parts.set(position, data.slice());
        },
      });
      await zip.add("media/big.mp4", big);
      await zip.add("media/after.mp4", new Blob([bytes(700, 9)]));
      await zip.finish();
      const entries = await readZip(new SparseBlob(zip.bytes, parts));
      expect(entries.map((e) => [e.name, e.size])).toEqual([
        ["media/big.mp4", big.size],
        ["media/after.mp4", 700],
      ]);
      const read = async (blob) => new Uint8Array(await blob.arrayBuffer());
      expect(await read(entries[0].data.slice(at, at + 1000))).toEqual(bytes(1000, 3));
      expect(await read(entries[1].data)).toEqual(bytes(700, 9));
    },
    600_000,
  );
});
