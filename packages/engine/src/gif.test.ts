import { describe, expect, it } from "vitest";
import { GifWriter, gifDelays, lzwEncode, quantise } from "./gif";

/** GIF LZW decoding, written separately from the encoder to check it. */
function lzwDecode(blocks: Uint8Array, minCodeSize: number): number[] {
  const data: number[] = [];
  let at = 0;
  for (;;) {
    const n = blocks[at++] as number;
    if (n === 0) break;
    for (let i = 0; i < n; i++) data.push(blocks[at++] as number);
  }
  expect(at).toBe(blocks.length);
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let size = minCodeSize + 1;
  let table: number[][] = [];
  const reset = () => {
    table = Array.from({ length: clear + 2 }, (_, i) => [i]);
    size = minCodeSize + 1;
  };
  reset();
  const out: number[] = [];
  let bitPos = 0;
  const read = () => {
    let code = 0;
    for (let i = 0; i < size; i++) {
      const byte = data[(bitPos + i) >> 3] ?? 0;
      code |= ((byte >> ((bitPos + i) & 7)) & 1) << i;
    }
    bitPos += size;
    return code;
  };
  let previous: number[] | null = null;
  for (;;) {
    const code = read();
    if (code === clear) {
      reset();
      previous = null;
      continue;
    }
    if (code === end) break;
    let entry: number[];
    if (code < table.length) entry = table[code] as number[];
    else if (code === table.length && previous) entry = [...previous, previous[0] as number];
    else throw new Error(`Bad code ${code}`);
    out.push(...entry);
    if (previous && table.length < 4096) {
      table.push([...previous, entry[0] as number]);
      if (table.length === 1 << size && size < 12) size++;
    }
    previous = entry;
  }
  return out;
}

/** A seeded generator, so failures repeat. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe("lzwEncode", () => {
  it("round-trips short, repetitive and random index streams", () => {
    const next = random(7);
    const cases: [Uint8Array, number][] = [
      [Uint8Array.of(0), 2],
      [Uint8Array.of(1, 1, 1, 1, 1, 1, 1, 1), 2],
      [Uint8Array.from({ length: 5000 }, (_, i) => i % 4), 2],
      [Uint8Array.from({ length: 20000 }, () => Math.floor(next() * 16)), 4],
      // Long enough to fill the 4,096-entry table several times.
      [Uint8Array.from({ length: 200000 }, () => Math.floor(next() * 256)), 8],
      [Uint8Array.from({ length: 100000 }, (_, i) => (i >> 6) & 255), 8],
    ];
    for (const [indices, minCodeSize] of cases)
      expect(lzwDecode(lzwEncode(indices, minCodeSize), minCodeSize)).toEqual([...indices]);
  });

  it("compresses a flat picture well", () => {
    const flat = new Uint8Array(480 * 270);
    expect(lzwEncode(flat, 2).length).toBeLessThan(2000);
  });
});

describe("quantise", () => {
  it("keeps up to 256 colours exactly to the bin", () => {
    const rgba = new Uint8Array(64 * 4 * 4);
    for (let i = 0; i < 256; i++) {
      // 256 distinct bins: r and g in steps of 16, b fixed.
      rgba.set([(i & 15) * 16, (i >> 4) * 16, 128, 255], i * 4);
    }
    const q = quantise(rgba);
    expect(q.colors).toBe(256);
    for (let i = 0; i < 256; i++) {
      const c = q.indices[i] as number;
      expect(Math.abs((q.palette[c * 3] as number) - (rgba[i * 4] as number))).toBeLessThanOrEqual(
        4,
      );
      expect(
        Math.abs((q.palette[c * 3 + 1] as number) - (rgba[i * 4 + 1] as number)),
      ).toBeLessThanOrEqual(4);
    }
  });

  it("reduces a gradient to 256 colours that stay close", () => {
    const next = random(3);
    const n = 20000;
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++)
      rgba.set([next() * 255, next() * 255, next() * 255, 255].map(Math.floor), i * 4);
    const q = quantise(rgba);
    expect(q.colors).toBe(256);
    let error = 0;
    for (let i = 0; i < n; i++) {
      const c = q.indices[i] as number;
      for (let k = 0; k < 3; k++)
        error += Math.abs((q.palette[c * 3 + k] as number) - (rgba[i * 4 + k] as number));
    }
    // Random colours spread over the whole cube: 256 boxes leave about 20 steps a channel.
    expect(error / (n * 3)).toBeLessThan(24);
  });

  it("gives one colour for a flat picture", () => {
    const rgba = new Uint8Array(100 * 4).fill(200);
    const q = quantise(rgba);
    expect(q.colors).toBe(1);
    expect([...q.palette]).toEqual([204, 204, 204]);
  });
});

describe("GifWriter", () => {
  it("writes a well-formed two-frame GIF", () => {
    const writer = new GifWriter(4, 2);
    const red = new Uint8Array(4 * 2 * 4);
    for (let i = 0; i < 8; i++) red.set([255, 0, 0, 255], i * 4);
    const blue = new Uint8Array(4 * 2 * 4);
    for (let i = 0; i < 8; i++) blue.set([0, 0, 255, 255], i * 4);
    const parts = [writer.start(), writer.frame(red, 10), writer.frame(blue, 7), writer.end()];
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.length;
    }
    expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe("GIF89a");
    expect(bytes[6]).toBe(4);
    expect(bytes[8]).toBe(2);
    expect(bytes.at(-1)).toBe(0x3b);
    // Walk the blocks: two frames with their delays, each decoding to all-zero indices.
    let p = 13 + 19; // header and screen descriptor, then the loop extension
    const delays: number[] = [];
    while (bytes[p] !== 0x3b) {
      expect(bytes[p]).toBe(0x21);
      expect(bytes[p + 1]).toBe(0xf9);
      delays.push((bytes[p + 4] as number) | ((bytes[p + 5] as number) << 8));
      p += 8;
      expect(bytes[p]).toBe(0x2c);
      const packed = bytes[p + 9] as number;
      const tableSize = 3 << ((packed & 7) + 1);
      p += 10 + tableSize;
      const minCodeSize = bytes[p++] as number;
      let end = p;
      while (bytes[end] !== 0) end += (bytes[end] as number) + 1;
      expect(lzwDecode(bytes.subarray(p, end + 1), minCodeSize)).toEqual(new Array(8).fill(0));
      p = end + 1;
    }
    expect(delays).toEqual([10, 7]);
  });

  it("keeps delays on time", () => {
    const delays = gifDelays(30, 15);
    expect(delays.reduce((a, b) => a + b, 0)).toBe(200);
    expect(new Set(delays)).toEqual(new Set([6, 7]));
    expect(gifDelays(10, 10)).toEqual(new Array(10).fill(10));
  });
});
