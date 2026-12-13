import { describe, expect, it, vi } from "vitest";

// The module's URL import only exists in a bundle.
vi.mock("./capture-processor?worker&url", () => ({ default: "" }));

import { takeOffset } from "./capture";
import { CaptureState } from "./capture-protocol";

describe("lining a take up with the timeline", () => {
  it("adds the output's and the microphone's delay to where playback began", () => {
    // Playback's first sample at context frame 10,000; the take began at frame 4,000. What the
    // person does on hearing it arrives 30 ms + 12 ms later: 2,016 samples at 48 kHz.
    expect(
      takeOffset({ start: 10_000, first: 4_000, rate: 48_000, output: 0.03, input: 0.012 }),
    ).toBe(6_000 + 2_016);
  });

  it("knows its first frame only once recording began, and takes the level once", () => {
    const state = new CaptureState();
    const other = new CaptureState(state.buffer);
    expect(other.first).toBeNull();
    state.lose(5);
    state.begin(1_234_567);
    expect(other.first).toBe(1_234_567);
    expect(other.lost).toBe(0);
    state.raise(0.25);
    state.raise(0.5);
    state.raise(0.1);
    expect(other.takeLevel()).toBe(0.5);
    expect(state.takeLevel()).toBe(0);
    other.clear();
    expect(state.first).toBeNull();
  });
});
