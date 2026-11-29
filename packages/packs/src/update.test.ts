import { describe, expect, it } from "vitest";
import { paramSchema, type Param } from "./params";
import { mapEffectValues } from "./update";

const params = (list: unknown[]): Param[] => list.map((p) => paramSchema.parse(p));

const OLD = params([
  { key: "intensity", type: "range", min: 0, max: 1, default: 0.5 },
  { key: "size", type: "range", min: 0, max: 100, default: 10 },
  {
    key: "mode",
    type: "select",
    options: [
      { value: "a", label: "a" },
      { value: "b", label: "b" },
    ],
    default: "a",
  },
  { key: "color", type: "color", default: "#ff0000" },
  { key: "center", type: "point", default: [0.5, 0.5] },
  { key: "invert", type: "toggle", default: false },
]);

describe("update this clip: parameters map by key", () => {
  it("keeps values whose type still fits and takes new defaults otherwise", () => {
    const next = params([
      // Same type, wider range: kept.
      { key: "intensity", type: "range", min: 0, max: 2, default: 1 },
      // Same type, narrower range the value falls out of: the new default.
      { key: "size", type: "range", min: 0, max: 50, default: 5 },
      // An option that no longer exists: the new default.
      {
        key: "mode",
        type: "select",
        options: [
          { value: "b", label: "b" },
          { value: "c", label: "c" },
        ],
        default: "c",
      },
      // Another type under the same key: the new default.
      { key: "color", type: "range", min: 0, max: 1, default: 0 },
      { key: "center", type: "point", default: [0.2, 0.2] },
      // New parameter: its default.
      { key: "amount", type: "range", min: 0, max: 1, default: 0.3 },
    ]);
    const mapped = mapEffectValues(next, {
      params: {
        intensity: 0.8,
        size: 80,
        mode: "a",
        color: "#00ff00",
        center: [0.1, 0.9],
        invert: true,
      },
    });
    expect(mapped.params).toEqual({ intensity: 0.8, center: [0.1, 0.9] });
    expect(mapped.kept.sort()).toEqual(["center", "intensity"]);
    expect(mapped.reset.sort()).toEqual(["color", "mode", "size"]);
    expect(mapped.dropped).toEqual(["invert"]);
    expect(mapped.keys).toEqual({});
  });

  it("keeps keys only when the new type animates and every key fits", () => {
    const keys: Record<string, { t: number; v: unknown; ease: string }[]> = {
      intensity: [
        { t: 0, v: 0, ease: "linear" },
        { t: 100, v: 1, ease: "linear" },
      ],
      size: [
        { t: 0, v: 10, ease: "linear" },
        { t: 100, v: 90, ease: "linear" },
      ],
      mode: [{ t: 0, v: "a", ease: "hold" }],
    };
    const next = params([
      { key: "intensity", type: "range", min: 0, max: 1, default: 0.5 },
      { key: "size", type: "range", min: 0, max: 50, default: 5 },
      {
        key: "mode",
        type: "select",
        options: [
          { value: "a", label: "a" },
          { value: "z", label: "z" },
        ],
        default: "a",
      },
    ]);
    const mapped = mapEffectValues(next, { params: { size: 20 }, keys });
    expect(mapped.keys).toEqual({ intensity: keys["intensity"] });
    // size: the stored value still fits, but one key (90) does not: the keys go, the value stays.
    expect(mapped.params).toEqual({ size: 20 });
    expect(mapped.reset.sort()).toEqual(["mode", "size"]);
    // The result is a copy: changing it does not change the clip's keys.
    mapped.keys["intensity"]?.splice(0, 1);
    expect(keys["intensity"]).toHaveLength(2);
  });

  it("changes nothing when the declarations are the same", () => {
    const stored = {
      params: { intensity: 0.2, mode: "b", color: "#123456", invert: true },
      keys: {
        center: [
          { t: 0, v: [0, 0] },
          { t: 5, v: [1, 1] },
        ],
      },
    };
    const mapped = mapEffectValues(OLD, stored);
    expect(mapped.params).toEqual(stored.params);
    expect(mapped.keys).toEqual(stored.keys);
    expect(mapped.reset).toEqual([]);
    expect(mapped.dropped).toEqual([]);
  });
});
