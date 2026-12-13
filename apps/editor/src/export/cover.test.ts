import type { Cut } from "@renderly/engine";
import { describe, expect, it, vi } from "vitest";
import { CoverKeeper, coverSize, coverTime } from "./cover";

const F = 100; // one frame, in flicks, for these cases
const cut = (start: number, length: number, extra: Partial<Cut> = {}): Cut => ({
  source: 0,
  in: 0,
  out: length,
  start,
  ...extra,
});

describe("cover", () => {
  it("fits the sequence's shape inside 320 × 180 in even pixels", () => {
    expect(coverSize(1920, 1080)).toEqual({ width: 320, height: 180 });
    expect(coverSize(3840, 2160)).toEqual({ width: 320, height: 180 });
    expect(coverSize(1080, 1920)).toEqual({ width: 102, height: 180 });
    expect(coverSize(1080, 1080)).toEqual({ width: 180, height: 180 });
    expect(coverSize(4000, 1000)).toEqual({ width: 320, height: 80 });
    // Never larger than the sequence.
    expect(coverSize(160, 90)).toEqual({ width: 160, height: 90 });
  });

  it("shows the playhead's frame when a picture is there", () => {
    const cuts = [cut(0, 10 * F), cut(20 * F, 10 * F)];
    expect(coverTime(cuts, 5 * F + 37, F)).toBe(5 * F);
    expect(coverTime(cuts, 25 * F, F)).toBe(25 * F);
  });

  it("else the first frame of the first picture", () => {
    const cuts = [cut(20 * F, 10 * F), cut(8 * F + 50, 10 * F)];
    // In the gap, and past the end.
    expect(coverTime(cuts, 0, F)).toBe(9 * F);
    expect(coverTime(cuts, 100 * F, F)).toBe(9 * F);
  });

  it("counts a clip at another speed by its length on the timeline", () => {
    const slow = cut(0, 4 * F, { timing: { duration: 16 * F, span: 4 * F } });
    expect(coverTime([slow], 12 * F, F)).toBe(12 * F);
  });

  it("has nothing to show without pictures", () => {
    expect(coverTime([], 0, F)).toBeNull();
    expect(coverTime([cut(0, 10 * F, { adjustment: true })], 0, F)).toBeNull();
    expect(coverTime([cut(0, 0)], 0, F)).toBeNull();
  });
});

describe("cover keeper", () => {
  type Args = ConstructorParameters<typeof CoverKeeper>;

  /** A keeper for a project that has a cover, whose meta file is read once `read` is called. */
  function opened() {
    let read = () => {};
    const gate = new Promise<void>((resolve) => (read = resolve));
    const meta = JSON.stringify({ version: 2, name: "A", cover: "cache/cover.jpg" });
    const dir = {
      getFileHandle: async () => ({
        getFile: async () => {
          await gate;
          return { text: async () => meta };
        },
      }),
    };
    const store = { revision: 0, project: { sequences: [] }, subscribe: () => () => {} };
    const snapshot = vi.fn(() => null);
    const keeper = new CoverKeeper(
      dir as unknown as Args[0],
      "a",
      store as unknown as Args[2],
      { get: () => ({ sequence: null, nest: [], playhead: 0 }) } as unknown as Args[3],
      { snapshot } as unknown as Args[4],
      () => true,
    );
    const settle = async () => {
      read();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { keeper, store, snapshot, settle };
  }

  it("draws again on leaving after an edit made while the project was still opening", async () => {
    const { keeper, store, snapshot, settle } = opened();
    store.revision = 1;
    await settle();
    await keeper.leave();
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it("draws nothing on leaving a project that was not edited", async () => {
    const { keeper, snapshot, settle } = opened();
    await settle();
    await keeper.leave();
    expect(snapshot).not.toHaveBeenCalled();
  });
});
