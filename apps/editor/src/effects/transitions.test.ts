import { describe, expect, it } from "vitest";
import { bloomAmount, buildProgram, loadTransitionPack, resolvedParams } from "@renderly/engine";
import { BUILTIN_TRANSITION_FILES } from "./transitions";

const NAMES = [
  "crossfade",
  "dip",
  "wipe",
  "slide",
  "zoom-pull",
  "spin",
  "digital-glitch",
  "liquid-ink",
  "black-hole",
  "hyperspace",
  "ascii-decode",
  "fire-burn",
];

describe("builtin.transitions", () => {
  it("is a valid pack with every transition, not pinned (the app's own)", async () => {
    const loaded = await loadTransitionPack(BUILTIN_TRANSITION_FILES, { builtin: true });
    if (!loaded.ok) throw new Error(loaded.problems.join("\n"));
    expect(loaded.items.map((i) => i.item.id)).toEqual(NAMES);
    for (const item of loaded.items) {
      expect(item).toMatchObject({ kind: "transition", pack: "builtin.transitions", hash: "" });
      const built = buildProgram(item);
      if (!built.ok) throw new Error(built.message);
      // No bloom at either end, so the ends stay exact pictures.
      const values = resolvedParams(built.program, {});
      for (const progress of [0, 1])
        expect(
          bloomAmount(built.program, values, {
            frame: 0,
            time: 0,
            width: 64,
            height: 36,
            seed: 1,
            progress,
          }),
        ).toBe(0);
    }
  });

  it("is refused outside the app (the builtin namespace is reserved)", async () => {
    expect((await loadTransitionPack(BUILTIN_TRANSITION_FILES)).ok).toBe(false);
  });
});
