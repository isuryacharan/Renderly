import type { DecodedFrame } from "@renderly/media";
import { describe, expect, it } from "vitest";
import { readOf, retimePhase } from "./retime-layer";
import { toRuns, type Run } from "./timeline";

const F = 23_520_000; // a 30 fps frame
const run = (speed: number, extra: Partial<Run> = {}): Run => {
  const frames = 60;
  const [base] = toRuns([
    {
      source: 0,
      in: 0,
      out: frames * F * speed,
      start: 0,
      ...(speed !== 1
        ? { timing: { duration: frames * F, span: frames * F * speed } as never }
        : {}),
      retime: { interpolation: "flow", shutter: 180, frame: F },
    },
  ]);
  return { ...(base as Run), ...extra };
};
const frame = (time: number, start?: number) =>
  ({ time, ...(start === undefined ? {} : { start }) }) as unknown as DecodedFrame;

describe("retimePhase", () => {
  it("is how far the time is from one frame to the next", () => {
    const r = run(0.25);
    for (let k = 0; k < 8; k++) {
      const source = Math.floor(k / 4);
      const { phase, frames } = retimePhase(r, k * F, frame(source * F), frame((source + 1) * F));
      expect(phase).toBeCloseTo((k % 4) / 4, 6);
      // Four output frames pass between two source frames.
      if (k > 0) expect(frames).toBeCloseTo(4, 6);
    }
  });

  it("measures from a frame's true start, not the early time a reversed one is sent at", () => {
    const early = F - 700_000;
    const { phase } = retimePhase(run(0.25), 4 * F, frame(early, F), frame(2 * F - 700_000, 2 * F));
    expect(phase).toBe(0);
  });

  it("shows the frame itself at the end of the file", () => {
    expect(retimePhase(run(0.25), F, frame(0), null)).toEqual({ phase: 0, frames: 0 });
  });
});

describe("readOf", () => {
  it("asks for nothing special for plain footage", () => {
    const { retime: _none, ...plain } = run(1);
    void _none;
    expect(readOf(plain)).toBeUndefined();
    expect(readOf({ ...plain, reverse: 50 }, 9)).toEqual({ reverse: 50, holdBytes: 9 });
    expect(readOf(run(1), 9)).toEqual({ extra: true });
  });
});
