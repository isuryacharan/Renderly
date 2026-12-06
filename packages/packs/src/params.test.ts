import { describe, expect, it } from "vitest";
import {
  bakeCurve,
  bakeGradient,
  colorToRgba,
  evaluateCurve,
  evaluateGradient,
  expressionValue,
  type Param,
  paramDefault,
  parameterLabel,
  paramSchema,
  paramValueSchema,
  PARAM_TYPES,
  pointToUv,
  RESERVED_KEYS,
  VOCABULARY,
} from "./index";

const parse = (p: unknown) => paramSchema.parse(p) as Param;

const SAMPLES: Record<string, unknown> = {
  range: { key: "intensity", type: "range", min: 0, max: 1, default: 0.25 },
  toggle: { key: "invert", type: "toggle", default: true },
  select: {
    key: "mode",
    type: "select",
    options: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
    default: "b",
  },
  color: { key: "color", type: "color", default: "#ff8000" },
  point: { key: "center", type: "point", default: [0.25, 0.75] },
  angle: { key: "angle", type: "angle", default: 90 },
  curve: {
    key: "curve",
    type: "curve",
    default: [
      [0, 0],
      [1, 1],
    ],
  },
  gradient: {
    key: "gradient",
    type: "gradient",
    default: [
      { at: 0, color: "#000000" },
      { at: 1, color: "#ffffff" },
    ],
  },
  image: { key: "image", type: "image" },
};

describe("parameter types", () => {
  it("has a sample of every type, whose default is a valid value", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...PARAM_TYPES].sort());
    for (const sample of Object.values(SAMPLES)) {
      const param = parse(sample);
      expect(paramValueSchema(param).safeParse(paramDefault(param)).success).toBe(true);
    }
    expect(paramDefault(parse(SAMPLES["image"]))).toBe("");
  });

  it("checks stored values against the declaration", () => {
    const bad: [string, unknown][] = [
      ["range", 1.5],
      ["range", "0.5"],
      ["toggle", 0],
      ["select", "c"],
      ["color", "#ff800080"],
      ["point", [0.5]],
      ["angle", 1e6],
      [
        "curve",
        [
          [0, 0],
          [0.5, 2],
          [1, 1],
        ],
      ],
      [
        "gradient",
        [
          { at: 1, color: "#000000" },
          { at: 0, color: "#ffffff" },
        ],
      ],
      ["image", 3],
    ];
    for (const [type, value] of bad)
      expect(
        paramValueSchema(parse(SAMPLES[type])).safeParse(value).success,
        `${type} ${JSON.stringify(value)}`,
      ).toBe(false);
  });

  it("gives expressions numbers for range, angle, toggle and select only", () => {
    expect(expressionValue(parse(SAMPLES["range"]), 0.3)).toBe(0.3);
    expect(expressionValue(parse(SAMPLES["angle"]), 45)).toBe(45);
    expect(expressionValue(parse(SAMPLES["toggle"]), true)).toBe(1);
    expect(expressionValue(parse(SAMPLES["select"]), "b")).toBe(1);
    expect(expressionValue(parse(SAMPLES["color"]), "#ffffff")).toBeUndefined();
  });

  it("turns colours and points into shader values", () => {
    expect(colorToRgba("#ff8000")).toEqual([1, 128 / 255, 0, 1]);
    expect(colorToRgba("#00000080")).toEqual([0, 0, 0, 128 / 255]);
    expect(pointToUv([0.25, 0.75])).toEqual([0.25, 0.25]);
  });
});

describe("curves and gradients", () => {
  it("passes through its points and never overshoots them", () => {
    const points = [
      [0, 0],
      [0.2, 0.1],
      [0.4, 0.9],
      [0.6, 0.95],
      [1, 1],
    ] as const;
    for (const [x, y] of points) expect(evaluateCurve(points, x)).toBeCloseTo(y, 12);
    const baked = bakeCurve(points);
    for (let i = 1; i < 256; i++) expect(baked[i]! + 1e-6).toBeGreaterThanOrEqual(baked[i - 1]!);
    // A flat stretch stays flat.
    const flat = [
      [0, 0.5],
      [0.3, 0.5],
      [0.7, 0.5],
      [1, 0],
    ] as const;
    for (let x = 0; x <= 0.7; x += 0.05) expect(evaluateCurve(flat, x)).toBeCloseTo(0.5, 12);
    expect(
      evaluateCurve(
        [
          [0, 0],
          [1, 1],
        ],
        0.25,
        "linear",
      ),
    ).toBe(0.25);
    expect(
      evaluateCurve(
        [
          [0, 0],
          [1, 1],
        ],
        -1,
      ),
    ).toBe(0);
    expect(
      evaluateCurve(
        [
          [0, 0],
          [1, 1],
        ],
        2,
      ),
    ).toBe(1);
  });

  it("mixes gradient stops, with a hard edge where two stops share a position", () => {
    const stops = [
      { at: 0, color: "#000000" },
      { at: 0.5, color: "#ff0000" },
      { at: 0.5, color: "#0000ff" },
      { at: 1, color: "#ffffff" },
    ];
    expect(evaluateGradient(stops, 0.25)).toEqual([0.5, 0, 0, 1]);
    expect(evaluateGradient(stops, 0.4999)[0]).toBeCloseTo(0.9998, 3);
    expect(evaluateGradient(stops, 0.5001)[2]).toBeCloseTo(1, 3);
    expect(bakeGradient(stops).length).toBe(1024);
  });
});

describe("labels", () => {
  it("labels vocabulary keys from the catalogue and custom keys inline", () => {
    expect(parameterLabel({ key: "intensity" })).toBe("Intensity");
    expect(parameterLabel({ key: "color" })).toBe("Colour");
    expect(parameterLabel({ key: "intensity" }, "fr-CA")).toBe("Intensity");
    expect(
      parameterLabel({ key: "tracking", label: "Tracking noise", labels: { de: "Spurrauschen" } }),
    ).toBe("Tracking noise");
    expect(
      parameterLabel(
        { key: "tracking", label: "Tracking noise", labels: { de: "Spurrauschen" } },
        "de-AT",
      ),
    ).toBe("Spurrauschen");
    expect(parameterLabel({ key: "intensity", label: "Strength" })).toBe("Strength");
  });

  it("every vocabulary key is camelCase and allows at least one type", () => {
    for (const [key, entry] of Object.entries(VOCABULARY)) {
      expect(key).toMatch(/^[a-z][a-zA-Z0-9]*$/);
      expect(entry.types.length).toBeGreaterThan(0);
      expect(parameterLabel({ key })).not.toBe(key);
    }
  });

  it("no vocabulary key is reserved (a pack could never use it)", () => {
    expect(Object.keys(VOCABULARY).filter((key) => RESERVED_KEYS.includes(key))).toEqual([]);
  });
});
