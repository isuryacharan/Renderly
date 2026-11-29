// A small animated GIF writer (GIF89a), written from the format's specification: each frame gets
// its own palette of up to 256 colours by median cut over a 15-bit colour histogram, and its
// indices are LZW-compressed in 255-byte sub-blocks. Frames are written as they come, so a GIF
// streams to disk like the other exports. No dithering: flat graphics stay flat and the output
// is the same for the same pixels.

/** The colours of one frame and each pixel's index into them. */
export interface Quantised {
  /** RGB triplets, `colors` of them. */
  palette: Uint8Array;
  colors: number;
  indices: Uint8Array;
}

/** 5 bits a channel: the histogram's bins. */
const bin = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

/**
 * Picks up to `maxColors` colours for RGBA pixels (alpha ignored) by median cut and maps every
 * pixel to one of them.
 */
export function quantise(rgba: Uint8Array, maxColors = 256): Quantised {
  const pixels = rgba.length >> 2;
  const counts = new Uint32Array(32768);
  for (let i = 0; i < pixels; i++) {
    const p = i << 2;
    const c = bin(rgba[p] as number, rgba[p + 1] as number, rgba[p + 2] as number);
    counts[c] = (counts[c] as number) + 1;
  }
  const used: number[] = [];
  for (let c = 0; c < 32768; c++) if (counts[c]) used.push(c);
  const bins = Int32Array.from(used);
  const channel = (c: number, k: number) => (c >> (10 - 5 * k)) & 31;

  // Boxes are ranges of `bins`; split the one with the widest channel until there are enough.
  interface Box {
    start: number;
    end: number;
    range: number;
    axis: number;
  }
  const measure = (start: number, end: number): Box => {
    let best = 0;
    let axis = 0;
    for (let k = 0; k < 3; k++) {
      let lo = 31;
      let hi = 0;
      for (let i = start; i < end; i++) {
        const v = channel(bins[i] as number, k);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo > best) {
        best = hi - lo;
        axis = k;
      }
    }
    return { start, end, range: best, axis };
  };
  const boxes: Box[] = bins.length ? [measure(0, bins.length)] : [];
  while (boxes.length < maxColors) {
    let pick = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i] as Box;
      if (
        box.end - box.start > 1 &&
        box.range > 0 &&
        (pick < 0 || box.range > (boxes[pick] as Box).range)
      )
        pick = i;
    }
    if (pick < 0) break;
    const box = boxes[pick] as Box;
    const slice = bins.subarray(box.start, box.end);
    slice.sort((a, b) => channel(a, box.axis) - channel(b, box.axis) || a - b);
    let total = 0;
    for (const c of slice) total += counts[c] as number;
    // The weighted median, kept inside so both halves have a bin.
    let seen = 0;
    let cut = box.start + 1;
    for (let i = box.start; i < box.end - 1; i++) {
      seen += counts[bins[i] as number] as number;
      cut = i + 1;
      if (seen * 2 >= total) break;
    }
    boxes.splice(pick, 1, measure(box.start, cut), measure(cut, box.end));
  }

  const colors = Math.max(1, boxes.length);
  const palette = new Uint8Array(colors * 3);
  const lookup = new Uint8Array(32768);
  boxes.forEach((box, index) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = box.start; i < box.end; i++) {
      const c = bins[i] as number;
      const w = counts[c] as number;
      // The centre of the bin, so a flat colour comes back close to itself.
      r += ((channel(c, 0) << 3) + 4) * w;
      g += ((channel(c, 1) << 3) + 4) * w;
      b += ((channel(c, 2) << 3) + 4) * w;
      n += w;
      lookup[c] = index;
    }
    palette[index * 3] = Math.min(255, Math.round(r / n));
    palette[index * 3 + 1] = Math.min(255, Math.round(g / n));
    palette[index * 3 + 2] = Math.min(255, Math.round(b / n));
  });
  const indices = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const p = i << 2;
    indices[i] = lookup[
      bin(rgba[p] as number, rgba[p + 1] as number, rgba[p + 2] as number)
    ] as number;
  }
  return { palette, colors, indices };
}

/** Collects bytes into a growing buffer. */
class Bytes {
  private buffer = new Uint8Array(4096);
  length = 0;
  push(byte: number): void {
    if (this.length === this.buffer.length) {
      const grown = new Uint8Array(this.buffer.length * 2);
      grown.set(this.buffer);
      this.buffer = grown;
    }
    this.buffer[this.length++] = byte;
  }
  word(value: number): void {
    this.push(value & 255);
    this.push((value >> 8) & 255);
  }
  bytes(list: ArrayLike<number>): void {
    for (let i = 0; i < list.length; i++) this.push(list[i] as number);
  }
  result(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/**
 * GIF's variable-length LZW over `indices` (each below 2^minCodeSize), packed least significant
 * bit first into data sub-blocks of at most 255 bytes, ending with the zero-length block.
 */
export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const out = new Bytes();
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let size = minCodeSize + 1;
  let next = end + 1;
  const table = new Map<number, number>();
  // Sub-blocks: a length byte, then up to 255 data bytes.
  let block: number[] = [];
  let bits = 0;
  let count = 0;
  const flushByte = (byte: number) => {
    block.push(byte);
    if (block.length === 255) {
      out.push(255);
      out.bytes(block);
      block = [];
    }
  };
  const emit = (code: number) => {
    bits |= code << count;
    count += size;
    while (count >= 8) {
      flushByte(bits & 255);
      bits >>>= 8;
      count -= 8;
    }
  };
  emit(clear);
  if (indices.length > 0) {
    let prefix = indices[0] as number;
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i] as number;
      const key = (prefix << 8) | k;
      const known = table.get(key);
      if (known !== undefined) {
        prefix = known;
        continue;
      }
      emit(prefix);
      if (next === 4096) {
        // The table is full: start again.
        emit(clear);
        table.clear();
        size = minCodeSize + 1;
        next = end + 1;
      } else {
        if (next >= 1 << size) size++;
        table.set(key, next++);
      }
      prefix = k;
    }
    emit(prefix);
  }
  emit(end);
  if (count > 0) flushByte(bits & 255);
  if (block.length) {
    out.push(block.length);
    out.bytes(block);
  }
  out.push(0);
  return out.result();
}

/** Writes an animated GIF frame by frame; every call returns the bytes to append. */
export class GifWriter {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    if (width < 1 || height < 1 || width > 65535 || height > 65535)
      throw new RangeError(`A GIF cannot be ${width}×${height}`);
  }

  /** The header, the screen descriptor and the loop-forever extension. */
  start(): Uint8Array {
    const out = new Bytes();
    out.bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // "GIF89a"
    out.word(this.width);
    out.word(this.height);
    out.push(0); // no global colour table
    out.push(0); // background colour index
    out.push(0); // square pixels
    // NETSCAPE2.0 application extension: loop forever.
    out.bytes([0x21, 0xff, 0x0b]);
    out.bytes([..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)));
    out.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);
    return out.result();
  }

  /** One frame of RGBA pixels, top row first, shown for `delay` hundredths of a second. */
  frame(rgba: Uint8Array, delay: number): Uint8Array {
    if (rgba.length !== this.width * this.height * 4) throw new RangeError("Wrong frame size");
    const { palette, colors, indices } = quantise(rgba);
    let bitsPerColour = 1;
    while (1 << bitsPerColour < colors) bitsPerColour++;
    const out = new Bytes();
    // Graphic control extension: no transparency, the frame stays until replaced.
    out.bytes([0x21, 0xf9, 0x04, 0x04]);
    out.word(Math.max(0, Math.min(65535, Math.round(delay))));
    out.bytes([0x00, 0x00]);
    // Image descriptor with a local colour table.
    out.push(0x2c);
    out.word(0);
    out.word(0);
    out.word(this.width);
    out.word(this.height);
    out.push(0x80 | (bitsPerColour - 1));
    const table = new Uint8Array((1 << bitsPerColour) * 3);
    table.set(palette);
    out.bytes(table);
    const minCodeSize = Math.max(2, bitsPerColour);
    out.push(minCodeSize);
    out.bytes(lzwEncode(indices, minCodeSize));
    return out.result();
  }

  /** The trailer. */
  end(): Uint8Array {
    return Uint8Array.of(0x3b);
  }
}

/**
 * Delays in hundredths of a second for `frames` frames at `fps`, rounded so the total stays on
 * time (GIF counts in whole hundredths).
 */
export function gifDelays(frames: number, fps: number): number[] {
  return Array.from(
    { length: frames },
    (_, k) => Math.round(((k + 1) * 100) / fps) - Math.round((k * 100) / fps),
  );
}
