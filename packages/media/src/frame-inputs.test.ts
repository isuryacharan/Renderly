import { describe, expect, it } from "vitest";
import { chunkOf, frameIndexAt, INPUT_CHUNK, packFrames, unpackFrames } from "./frame-inputs";

describe("AI input chunks", () => {
  it("packs and unpacks frames exactly", async () => {
    const data = Uint8Array.from({ length: 6 * 4 * 3 }, (_, i) => (i * 37) % 256);
    const frames = { width: 6, height: 4, times: [0, 100, 250], data };
    const packed = await packFrames(frames);
    expect(await unpackFrames(packed)).toEqual(frames);
    await expect(unpackFrames(await packFrames({ ...frames, width: 5 }))).rejects.toThrow();
  });
  it("finds the frame showing at a time, with a margin for rounded times", () => {
    const times = [1_000_000, 2_000_000, 5_000_000];
    expect(frameIndexAt(times, 0)).toBe(-1);
    expect(frameIndexAt(times, 2_000_000)).toBe(1);
    expect(frameIndexAt(times, 1_999_990)).toBe(1);
    expect(frameIndexAt(times, 4_000_000)).toBe(1);
    expect(frameIndexAt(times, 9_000_000)).toBe(2);
  });
  it("cuts source time into half seconds", () => {
    expect(chunkOf(0)).toBe(0);
    expect(chunkOf(INPUT_CHUNK - 1_000_000)).toBe(0);
    expect(chunkOf(INPUT_CHUNK - 10)).toBe(1);
    expect(chunkOf(-5)).toBe(0);
  });
});
