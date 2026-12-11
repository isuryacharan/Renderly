import { describe, expect, it } from "vitest";
import { toTransform, withMattes, type FrameDraw } from "./timeline";

const S = 705_600_000;
const draw = (layer: number, clip: string, extra: Partial<FrameDraw> = {}): FrameDraw => ({
  layer,
  transform: toTransform({}),
  clip,
  ...extra,
});
const ref = (source: string, invert = false) => ({
  source,
  channel: "luma" as const,
  invert,
  start: 1 * S,
  end: 3 * S,
});

describe("withMattes (S7.5)", () => {
  it("gives a clip its source's draw and takes the source out of the frame", () => {
    const source = draw(0, "b", { matteSource: true });
    const out = withMattes([source, draw(1, "a", { matteRef: ref("b") })], 2 * S);
    expect(out).toHaveLength(1);
    expect(out[0]?.clip).toBe("a");
    expect(out[0]?.matte).toEqual({ source, channel: "luma", invert: false });
  });

  it("hides the clip outside the source's span, and shows it whole when inverted", () => {
    const frame = (invert: boolean, t: number) =>
      withMattes(
        [draw(0, "b", { matteSource: true }), draw(1, "a", { matteRef: ref("b", invert) })],
        t,
      );
    expect(frame(false, 0)).toEqual([]);
    expect(frame(false, 3 * S)).toEqual([]);
    const shown = frame(true, 4 * S);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.matte).toBeUndefined();
  });

  it("leaves the clip unmatted when its source covers the time but has no draw", () => {
    const out = withMattes([draw(1, "a", { matteRef: ref("b") })], 2 * S);
    expect(out).toHaveLength(1);
    expect(out[0]?.matte).toBeUndefined();
  });

  it("resolves a source matted itself, and empties a matte whose source is empty there", () => {
    const c = draw(0, "c", { matteSource: true });
    const b = draw(1, "b", { matteSource: true, matteRef: { ...ref("c"), start: 0, end: 10 * S } });
    const out = withMattes([c, b, draw(2, "a", { matteRef: ref("b") })], 2 * S);
    expect(out[0]?.matte?.source.matte?.source).toBe(c);
    // The source's own source ends before the time: the source is empty, so is the matte.
    const late = draw(1, "b", { matteSource: true, matteRef: { ...ref("c"), start: 0, end: 1 } });
    expect(withMattes([c, late, draw(2, "a", { matteRef: ref("b") })], 2 * S)).toEqual([]);
  });

  it("drops matte sources from a frame without mattes", () => {
    expect(withMattes([draw(0, "b", { matteSource: true }), draw(1, "a")], 0)).toHaveLength(1);
  });
});
