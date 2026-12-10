import { describe, expect, it } from "vitest";
import {
  LEVELS,
  COLUMNS_MAX,
  ROWS_MAX,
  SKIN_TONE_ANGLE,
  VECTOR_SIZE,
  chroma,
  level,
  luma,
  paradeBand,
  sampleGrid,
  sampleTexel,
  colourScope,
  scopeStrengths,
  scopeTargets,
  vectorHue,
  scopesReference,
  vectorBin,
} from "./scopes";

/** A picture of `width` × `height` RGBA floats from a function of the pixel (rows bottom first). */
function picture(
  width: number,
  height: number,
  colour: (x: number, y: number) => [number, number, number],
): Float32Array {
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colour(x, y);
      out.set([r, g, b, 1], (y * width + x) * 4);
    }
  return out;
}

const sum = (a: Float32Array, channel?: number) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (channel === undefined || i % 4 === channel) n += a[i] ?? 0;
  return n;
};

describe("sample grid", () => {
  it("reads small frames whole and large ones on a grid of at most COLUMNS_MAX × ROWS_MAX", () => {
    expect(sampleGrid(100, 50)).toEqual({ columns: 100, rows: 50 });
    expect(sampleGrid(3840, 2160)).toEqual({ columns: COLUMNS_MAX, rows: ROWS_MAX });
  });

  it("reads every texel when the grid is the frame, evenly spaced texels otherwise", () => {
    for (let i = 0; i < 100; i++) expect(sampleTexel(i, 100, 100)).toBe(i);
    // 1920 over 384 samples: every fifth texel, from the middle of the first five.
    expect([0, 1, 383].map((i) => sampleTexel(i, 384, 1920))).toEqual([2, 7, 1917]);
  });
});

describe("levels, luma and chroma", () => {
  it("puts 8-bit code values on their own level", () => {
    for (let k = 0; k < 256; k++) expect(level(k / 255)).toBe(k);
    expect(level(-0.2)).toBe(0);
    expect(level(1.7)).toBe(255);
  });

  it("uses BT.709 luma", () => {
    expect(luma(1, 1, 1)).toBeCloseTo(1, 6);
    expect(luma(1, 0, 0)).toBeCloseTo(0.2126, 6);
    expect(luma(0, 1, 0)).toBeCloseTo(0.7152, 6);
  });

  it("places greys in the centre and pure colours at the edge of the range", () => {
    expect(vectorBin(0.5, 0.5, 0.5)).toEqual([128, 128]);
    // Pure red: Cr = 0.5 (top edge), Cb negative (left).
    const [cb, cr] = chroma(1, 0, 0);
    expect(cr).toBeCloseTo(0.5, 6);
    expect(cb).toBeLessThan(0);
    expect(vectorBin(1, 0, 0)[1]).toBe(VECTOR_SIZE - 1);
    // Pure blue: Cb = 0.5 (right edge).
    expect(chroma(0, 0, 1)[0]).toBeCloseTo(0.5, 6);
  });

  it("draws the skin tone line at about 123 degrees", () => {
    expect((SKIN_TONE_ANGLE * 180) / Math.PI).toBeGreaterThan(115);
    expect((SKIN_TONE_ANGLE * 180) / Math.PI).toBeLessThan(130);
  });
});

describe("scopes of known pictures", () => {
  it("a flat colour lands every sample in one bin of each scope", () => {
    const [r, g, b] = [200 / 255, 100 / 255, 50 / 255];
    const counts = scopesReference(
      picture(40, 30, () => [r, g, b]),
      40,
      30,
    );
    const samples = 40 * 30;
    expect(counts.histogram[200 * 4 + 0]).toBe(samples);
    expect(counts.histogram[100 * 4 + 1]).toBe(samples);
    expect(counts.histogram[50 * 4 + 2]).toBe(samples);
    const y = level(luma(r, g, b));
    expect(y).toBe(Math.round(0.2126 * 200 + 0.7152 * 100 + 0.0722 * 50));
    expect(counts.histogram[y * 4 + 3]).toBe(samples);
    // Each waveform column holds its column's 30 samples at the colour's level.
    for (let column = 0; column < 40; column++)
      expect(counts.waveform[(y * 40 + column) * 4 + 3]).toBe(30);
    const [vx, vy] = vectorBin(r, g, b);
    expect(counts.vectorscope[vy * VECTOR_SIZE + vx]).toBe(samples);
    expect(sum(counts.vectorscope)).toBe(samples);
  });

  it("a horizontal grey ramp makes a diagonal waveform and a flat histogram", () => {
    // 256 columns, column x holds level x: one sample per level per row.
    const counts = scopesReference(
      picture(256, 4, (x) => [x / 255, x / 255, x / 255]),
      256,
      4,
    );
    for (let l = 0; l < LEVELS; l++) {
      for (let c = 0; c < 4; c++) expect(counts.histogram[l * 4 + c]).toBe(4);
      expect(counts.waveform[(l * 256 + l) * 4 + 3]).toBe(4);
    }
    expect(sum(counts.waveform, 3)).toBe(256 * 4);
    // Greys sit in the vectorscope's centre.
    expect(counts.vectorscope[128 * VECTOR_SIZE + 128]).toBe(256 * 4);
  });

  it("colour bars put each bar's channels in its own columns of the parade", () => {
    const bars: [number, number, number][] = [
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 1],
      [0, 1, 0],
      [1, 0, 1],
      [1, 0, 0],
      [0, 0, 1],
    ];
    const width = 70;
    const counts = scopesReference(
      picture(
        width,
        10,
        (x) =>
          (bars[Math.floor(x / 10)] as [number, number, number]).map((v) => v * 0.75) as [
            number,
            number,
            number,
          ],
      ),
      width,
      10,
    );
    const on = level(0.75);
    expect(on).toBe(191);
    for (let x = 0; x < width; x++) {
      const bar = bars[Math.floor(x / 10)] as [number, number, number];
      for (let c = 0; c < 3; c++) {
        const at = (bar[c] ? on : 0) * width + x;
        expect(counts.waveform[at * 4 + c]).toBe(10);
      }
    }
    // Seven bars, six with chroma in six different bins, white in the centre.
    let bins = 0;
    for (const n of counts.vectorscope) if (n > 0) bins++;
    expect(bins).toBe(7);
  });

  it("samples large frames on the grid only", () => {
    const counts = scopesReference(
      picture(1920, 1080, () => [0, 0, 0]),
      1920,
      1080,
    );
    expect(counts.grid).toEqual({ columns: COLUMNS_MAX, rows: ROWS_MAX });
    expect(counts.histogram[3]).toBe(COLUMNS_MAX * ROWS_MAX);
  });

  it("clamps values outside 0..1 to the ends", () => {
    const counts = scopesReference(
      picture(2, 1, (x) => (x ? [1.5, 1.5, 1.5] : [-1, -1, -1])),
      2,
      1,
    );
    expect(counts.histogram[0 * 4 + 3]).toBe(1);
    expect(counts.histogram[255 * 4 + 3]).toBe(1);
  });
});

describe("work per scope", () => {
  it("counts only what the scopes on screen need", () => {
    expect(scopeTargets([])).toEqual({ histogram: false, waveform: false, vectorscope: false });
    expect(scopeTargets(["parade"])).toEqual({
      histogram: false,
      waveform: true,
      vectorscope: false,
    });
    expect(scopeTargets(["histogram"])).toEqual({
      histogram: true,
      waveform: true,
      vectorscope: false,
    });
    expect(paradeBand(384)).toBe(128);
    expect(paradeBand(100)).toBe(34);
  });

  it("makes the panel's pictures from counts, packed four to a texel row, and colours them", () => {
    // 75% colour bars: one column of each bar per sample column.
    const bars = [
      [0.75, 0.75, 0.75],
      [0.75, 0.75, 0],
      [0, 0.75, 0.75],
      [0, 0.75, 0],
      [0.75, 0, 0.75],
      [0.75, 0, 0],
      [0, 0, 0.75],
    ];
    const counts = scopesReference(
      picture(7, 4, (x) => bars[x] as [number, number, number]),
      7,
      4,
    );
    const wave = scopeStrengths("waveform", counts);
    expect(wave).toMatchObject({ width: 7, height: 256, stride: 8 });
    // Each column has one lit level: the bar's luma; the padding column stays dark.
    for (let x = 0; x < 7; x++) {
      const lit = [...Array(256).keys()].filter((y) => (wave.strength[y * 8 + x] ?? 0) > 0);
      expect(lit).toHaveLength(1);
    }
    expect([...Array(256).keys()].some((y) => (wave.strength[y * 8 + 7] ?? 0) > 0)).toBe(false);
    const parade = scopeStrengths("parade", counts);
    expect(parade.width).toBe(9);
    const vector = scopeStrengths("vectorscope", counts);
    expect(vector).toMatchObject({ width: 256, height: 256, stride: 256 });

    const colours = {
      trace: [200, 200, 200] as [number, number, number],
      red: [255, 0, 0] as [number, number, number],
      green: [0, 255, 0] as [number, number, number],
      blue: [0, 0, 255] as [number, number, number],
    };
    const rgba = colourScope("parade", parade, colours);
    // Band colours by thirds, strength as alpha.
    expect([...rgba.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect([...rgba.subarray(3 * 4, 3 * 4 + 3)]).toEqual([0, 255, 0]);
    expect([...rgba.subarray(8 * 4, 8 * 4 + 3)]).toEqual([0, 0, 255]);
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 9; x++)
        expect(rgba[(y * 9 + x) * 4 + 3]).toBe(parade.strength[y * parade.stride + x]);
    // Red's bin (Cr up) is drawn in a red (at mid luma), greys stay at the trace colour's mix.
    const [r, g, b] = vectorHue(...vectorBin(1, 0, 0));
    expect(r).toBeGreaterThan(Math.max(g, b) + 0.5);
    expect(vectorHue(128, 128)).toEqual([0.5, 0.5, 0.5]);
  });
});
