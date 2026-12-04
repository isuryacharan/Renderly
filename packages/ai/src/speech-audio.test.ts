import { describe, expect, it } from "vitest";
import { MonoBuffer, SPEECH_RATE, SpeechReader, type MonoPieces } from "./speech-audio";

/** A 44.1 kHz tone handed over in uneven pieces, like a decoder. */
function tone(
  seconds: number,
  rate = 44_100,
  frequency = 440,
): { pieces: MonoPieces; given: () => number } {
  const total = Math.round(seconds * rate);
  let at = 0;
  let i = 0;
  return {
    pieces: async () => {
      if (at >= total) return null;
      const n = Math.min(total - at, 512 + ((i++ * 977) % 3000));
      const samples = new Float32Array(n);
      for (let k = 0; k < n; k++)
        samples[k] = 0.5 * Math.sin((2 * Math.PI * frequency * (at + k)) / rate);
      const piece = { at, samples };
      at += n;
      return piece;
    },
    given: () => at,
  };
}

describe("MonoBuffer", () => {
  it("fills gaps with silence, skips overlaps and forgets what is dropped", () => {
    const buffer = new MonoBuffer();
    buffer.write(10, new Float32Array([1, 2, 3]));
    buffer.write(15, new Float32Array([5, 6]));
    buffer.write(16, new Float32Array([9, 7]));
    const out = [new Float32Array(12)];
    buffer.read(8, out, 12);
    expect([...out[0]!]).toEqual([0, 0, 1, 2, 3, 0, 0, 5, 6, 7, 0, 0]);
    buffer.drop(12);
    buffer.read(8, out, 12);
    expect([...out[0]!]).toEqual([0, 0, 0, 0, 3, 0, 0, 5, 6, 7, 0, 0]);
  });
});

describe("SpeechReader", () => {
  it("reads overlapping windows that agree with one read of the whole", async () => {
    const whole = await new SpeechReader(44_100, tone(70).pieces).read(0, 70 * SPEECH_RATE);
    const stream = tone(70);
    const reader = new SpeechReader(44_100, stream.pieces);
    let maxHeld = 0;
    for (const start of [0, 24.5, 50.25]) {
      const from = Math.round(start * SPEECH_RATE);
      const count = Math.min(30 * SPEECH_RATE, 70 * SPEECH_RATE - from);
      const window = await reader.read(from, count);
      maxHeld = Math.max(maxHeld, stream.given() - from * (44_100 / SPEECH_RATE));
      for (let k = 0; k < count; k += 997) expect(window[k]).toBe(whole[from + k]);
    }
    // Never much more than a window of source sound is held.
    expect(maxHeld).toBeLessThan(31 * 44_100 + 4096);
    // The tone keeps its level through the conversion.
    let peak = 0;
    for (let k = SPEECH_RATE; k < 2 * SPEECH_RATE; k++) peak = Math.max(peak, Math.abs(whole[k]!));
    expect(peak).toBeCloseTo(0.5, 2);
  });

  it("reads silence past the end of the sound", async () => {
    const reader = new SpeechReader(48_000, tone(1, 48_000).pieces);
    const window = await reader.read(0, 2 * SPEECH_RATE);
    expect(window.length).toBe(2 * SPEECH_RATE);
    expect(Math.max(...window.subarray(SPEECH_RATE + 100).map(Math.abs))).toBe(0);
  });
});
