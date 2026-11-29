import { FLICKS_PER_SECOND, type Clip } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { clipEffects, clipKeyTimes, moveKeysPayload } from "./marks";

const S = FLICKS_PER_SECOND;
const key = (t: number) => ({ t, v: 0, ease: "auto" });

function clip(components: unknown[]): Clip {
  return {
    id: "C000000000000001",
    media: "M000000000000000",
    start: 10 * S,
    duration: 5 * S,
    in: 0,
    speed: 1,
    enabled: true,
    components,
  } as Clip;
}

const effect = (id: string, enabled: boolean, keys?: Record<string, unknown[]>) => ({
  type: "effect",
  id,
  pack: "builtin.effects",
  item: "vignette",
  version: "1.0.0",
  enabled,
  params: {},
  ...(keys ? { keys } : {}),
});

describe("clipKeyTimes", () => {
  const c = clip([
    { type: "transform", keys: { opacity: [key(0), key(2 * S)], rotation: [key(2 * S)] } },
    { type: "mask", keys: { feather: [key(S), key(2 * S)] } },
    { type: "audio", keys: { gain: [key(3 * S)] } },
    effect("E000000000000001", true, { amount: [key(2 * S), key(4 * S)] }),
    { type: "blend", mode: "normal" },
  ]);

  it("collects every component's keys, effects by id, one entry per time in order", () => {
    const times = clipKeyTimes(c);
    expect([...times.keys()]).toEqual([0, S, 2 * S, 3 * S, 4 * S]);
    expect(times.get(2 * S)).toEqual([
      { component: "transform", fields: ["opacity", "rotation"] },
      { component: "mask", fields: ["feather"] },
      { component: "effect", effect: "E000000000000001", fields: ["amount"] },
    ]);
    expect(times.get(3 * S)).toEqual([{ component: "audio", fields: ["gain"] }]);
  });

  it("is cached per clip object", () => {
    expect(clipKeyTimes(c)).toBe(clipKeyTimes(c));
    expect(clipKeyTimes({ ...c })).not.toBe(clipKeyTimes(c));
    expect(clipKeyTimes(clip([])).size).toBe(0);
  });

  it("makes one keyframe.move for every key at a time", () => {
    expect(moveKeysPayload(c, 12 * S, 12.5 * S)).toEqual({
      clip: c.id,
      component: "transform",
      fields: ["opacity", "rotation"],
      also: [
        { component: "mask", fields: ["feather"] },
        { component: "effect", effect: "E000000000000001", fields: ["amount"] },
      ],
      from: 12 * S,
      to: 12.5 * S,
    });
    expect(moveKeysPayload(c, 13 * S, 14 * S)).toEqual({
      clip: c.id,
      component: "audio",
      fields: ["gain"],
      from: 13 * S,
      to: 14 * S,
    });
    expect(moveKeysPayload(c, 10.5 * S, 11 * S)).toBeNull();
  });
});

describe("clipEffects", () => {
  it("says whether a clip has effects and whether any is on", () => {
    expect(clipEffects(clip([{ type: "transform" }]))).toBeNull();
    expect(clipEffects(clip([effect("E1", false), effect("E2", true)]))).toBe("on");
    expect(clipEffects(clip([effect("E1", false), effect("E2", false)]))).toBe("off");
  });
});
