import { describe, expect, it } from "vitest";
import { EXPRESSION_FUNCTIONS, evaluateExpression, parseExpression, type Expr } from "./index";

function value(source: string, values: Record<string, number> = {}): number {
  const parsed = parseExpression(source, ["x", "y"]);
  if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message} at ${parsed.error.offset}`);
  return evaluateExpression(parsed.expr, values);
}

describe("functions", () => {
  // [source, expected]: every function at ordinary values and at its edges.
  const cases: [string, number][] = [
    ["abs(-2.5)", 2.5],
    ["abs(3)", 3],
    ["sign(-7)", -1],
    ["sign(0)", 0],
    ["sign(0.1)", 1],
    ["floor(-1.5)", -2],
    ["floor(1.5)", 1],
    ["ceil(-1.5)", -1],
    ["ceil(1.2)", 2],
    ["round(2.5)", 3],
    ["round(-2.5)", -3],
    ["round(1.4)", 1],
    ["round(-1.6)", -2],
    ["trunc(-1.7)", -1],
    ["trunc(1.7)", 1],
    ["fract(1.25)", 0.25],
    ["fract(-1.25)", 0.75],
    ["min(3, 1)", 1],
    ["min(3, 1, -2, 5)", -2],
    ["max(3, 1)", 3],
    ["max(3, 1, 9, 5)", 9],
    ["clamp(5, 0, 1)", 1],
    ["clamp(-5, 0, 1)", 0],
    ["clamp(0.3, 0, 1)", 0.3],
    ["clamp(0.5, 1, 0)", 0], // GLSL: min(max(x, lo), hi)
    ["mix(10, 20, 0)", 10],
    ["mix(10, 20, 1)", 20],
    ["mix(10, 20, 0.25)", 12.5],
    ["mix(10, 20, 2)", 30],
    ["step(0.5, 0.4)", 0],
    ["step(0.5, 0.5)", 1],
    ["smoothstep(0, 1, -1)", 0],
    ["smoothstep(0, 1, 0.5)", 0.5],
    ["smoothstep(0, 1, 2)", 1],
    ["smoothstep(0, 2, 0.5)", 0.15625],
    ["smoothstep(1, 0, 0.25)", 0.84375], // reversed edges fall
    ["smoothstep(1, 1, 0.5)", 0],
    ["smoothstep(1, 1, 1)", 1],
    ["pow(2, 10)", 1024],
    ["pow(9, 0.5)", 3],
    ["pow(-8, 1 / 3)", 0], // NaN -> 0
    ["pow(0, -1)", 0], // Infinity -> 0
    ["sqrt(16)", 4],
    ["sqrt(-1)", 0],
    ["exp(0)", 1],
    ["exp(1)", Math.E],
    ["exp(1000)", 0], // overflow -> 0
    ["exp2(10)", 1024],
    ["log(E)", 1],
    ["log(0)", 0],
    ["log(-1)", 0],
    ["log2(8)", 3],
    ["sin(0)", 0],
    ["sin(PI / 2)", 1],
    ["cos(0)", 1],
    ["tan(0)", 0],
    ["asin(1)", Math.PI / 2],
    ["asin(2)", 0],
    ["acos(1)", 0],
    ["acos(-2)", 0],
    ["atan(1)", Math.PI / 4],
    ["atan2(1, 0)", Math.PI / 2],
    ["atan2(0, -1)", Math.PI],
    ["atan2(-0, -1)", Math.PI], // -0 becomes 0 first, so no -PI
    ["mod(7, 3)", 1],
    ["mod(-7, 3)", 2],
    ["mod(7, -3)", -2],
    ["mod(5.5, 1)", 0.5],
    ["mod(7, 0)", 0],
    ["radians(180)", Math.PI],
    ["degrees(PI)", 180],
    ["logistic(0)", 0.5],
    ["logistic(1000)", 1],
    ["logistic(-1000)", 0],
  ];

  it.each(cases)("%s = %d", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("covers every function in the list", () => {
    const tested = new Set(cases.map(([source]) => /^[a-z0-9]+/.exec(source)![0]));
    for (const fn of EXPRESSION_FUNCTIONS) expect(tested, fn.name).toContain(fn.name);
  });
});

describe("operators", () => {
  it("% is the floored modulo, like mod(); unary minus binds tighter", () => {
    expect(value("7 % 3")).toBe(1);
    expect(value("-7 % 3")).toBe(2);
    expect(value("7 % -3")).toBe(-2);
    expect(value("1 % 0")).toBe(0);
  });

  it("division by zero is 0", () => {
    expect(value("1 / 0")).toBe(0);
    expect(value("-1 / 0")).toBe(0);
    expect(value("0 / 0")).toBe(0);
  });

  it("overflow is 0 where it happens, not at the end", () => {
    expect(value("1e308 * 10")).toBe(0);
    expect(value("1e308 * 10 + 5")).toBe(5);
    expect(value("2 ^ 2000")).toBe(0);
  });

  it("comparisons give 1 or 0", () => {
    expect(value("x < y", { x: 1, y: 2 })).toBe(1);
    expect(value("x <= y", { x: 2, y: 2 })).toBe(1);
    expect(value("x > y", { x: 1, y: 2 })).toBe(0);
    expect(value("x >= y", { x: 1, y: 2 })).toBe(0);
    expect(value("x == y", { x: 2, y: 2 })).toBe(1);
    expect(value("x != y", { x: 2, y: 2 })).toBe(0);
    expect(value("(x > 0) * 10", { x: 1 })).toBe(10);
  });

  it("the conditional takes any non-zero value as true", () => {
    expect(value("x ? 1 : 2", { x: -0.5 })).toBe(1);
    expect(value("x ? 1 : 2", { x: 0 })).toBe(2);
    expect(value("x ? 1 : 2", { x: NaN })).toBe(2); // NaN reads as 0
  });

  it("never returns -0", () => {
    expect(Object.is(value("-0"), 0)).toBe(true);
    expect(Object.is(value("0 * -1"), 0)).toBe(true);
    expect(Object.is(value("-x", { x: 0 }), 0)).toBe(true);
    expect(Object.is(value("round(-0.4)"), 0)).toBe(true);
  });
});

describe("compiled expressions", () => {
  it("are pure: the same values give the same result, in any order", () => {
    const parsed = parseExpression("sin(x * 3) * smoothstep(0, 1, y) + mod(x, 0.3)", ["x", "y"]);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const a = evaluateExpression(parsed.expr, { x: 0.7, y: 0.4 });
    evaluateExpression(parsed.expr, { x: 99, y: -3 });
    expect(evaluateExpression(parsed.expr, { y: 0.4, x: 0.7 })).toBe(a);
  });

  it("refuses an object not made by parseExpression", () => {
    const fake = { __expr: true } as Expr;
    expect(() => evaluateExpression(fake, {})).toThrow(TypeError);
  });
});
