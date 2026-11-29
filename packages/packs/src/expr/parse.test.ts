import { describe, expect, it } from "vitest";
import {
  MAX_EXPRESSION_DEPTH,
  MAX_EXPRESSION_LENGTH,
  MAX_EXPRESSION_NODES,
  evaluateExpression,
  parseExpression,
} from "./index";
import { parseTree } from "./parser";

const VARS = ["x", "y", "t", "amount"];

function value(source: string, values: Record<string, number> = {}): number {
  const parsed = parseExpression(source, VARS);
  if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message} at ${parsed.error.offset}`);
  return evaluateExpression(parsed.expr, values);
}

function error(source: string, variables: readonly string[] = VARS) {
  const parsed = parseExpression(source, variables);
  if (parsed.ok) throw new Error(`${source} parsed`);
  return parsed.error;
}

describe("precedence and associativity", () => {
  it.each([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["10 - 4 - 3", 3],
    ["64 / 4 / 2", 8],
    ["2 ^ 3 ^ 2", 512],
    ["(2 ^ 3) ^ 2", 64],
    ["-2 ^ 2", -4],
    ["(-2) ^ 2", 4],
    ["2 ^ -1", 0.5],
    ["- - 3", 3],
    ["+3", 3],
    ["2 * -3", -6],
    ["7 % 3 * 2", 2],
    ["1 + 2 < 4", 1],
  ])("%s = %d", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("the conditional is lowest and right-associative", () => {
    expect(value("x < 0 ? -1 : x > 0 ? 1 : 0", { x: -5 })).toBe(-1);
    expect(value("x < 0 ? -1 : x > 0 ? 1 : 0", { x: 5 })).toBe(1);
    expect(value("x < 0 ? -1 : x > 0 ? 1 : 0", { x: 0 })).toBe(0);
    expect(value("1 ? 2 : 3 + 10")).toBe(2);
    expect(value("0 ? 2 : 3 + 10")).toBe(13);
    expect(value("1 ? 0 ? 5 : 6 : 7")).toBe(6);
  });

  it("builds the expected trees", () => {
    const tree = parseTree("a - b - c * d ^ e", ["a", "b", "c", "d", "e"]);
    expect(tree).toEqual({
      ok: true,
      node: {
        k: "bin",
        op: "-",
        a: { k: "bin", op: "-", a: { k: "var", name: "a" }, b: { k: "var", name: "b" } },
        b: {
          k: "bin",
          op: "*",
          a: { k: "var", name: "c" },
          b: { k: "bin", op: "^", a: { k: "var", name: "d" }, b: { k: "var", name: "e" } },
        },
      },
    });
  });
});

describe("numbers and names", () => {
  it.each([
    ["0", 0],
    ["42", 42],
    ["1.5", 1.5],
    [".5", 0.5],
    ["5.", 5],
    ["1e3", 1000],
    ["2.5E-2", 0.025],
    ["1e+2", 100],
  ])("%s", (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it("has PI and E", () => {
    expect(value("PI")).toBe(Math.PI);
    expect(value("E")).toBe(Math.E);
  });

  it("reads variables and treats missing or non-finite values as 0", () => {
    expect(value("x * 2 + y", { x: 3, y: 1 })).toBe(7);
    expect(value("amount + 1", {})).toBe(1);
    expect(value("x + 1", { x: NaN })).toBe(1);
    expect(value("x + 1", { x: Infinity })).toBe(1);
  });

  it("never reads inherited properties", () => {
    const parsed = parseExpression("constructor + toString + 1", ["constructor", "toString"]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(evaluateExpression(parsed.expr, {})).toBe(1);
    // Nor through the constants table.
    expect(error("toString", [])).toEqual({ message: "Unknown name 'toString'", offset: 0 });
  });

  it("allows whitespace of every kind", () => {
    expect(value(" \t1\n+\r\n2 ")).toBe(3);
  });
});

describe("errors carry a message and the offset", () => {
  it.each([
    ["", "The expression is empty", 0],
    ["   ", "The expression is empty", 0],
    ["1 +", "The expression ends too early", 3],
    ["x + foo", "Unknown name 'foo'", 4],
    ["foo(1)", "Unknown function 'foo'", 0],
    ["sin", "'sin' is a function; write sin(...)", 0],
    ["PI(2)", "'PI' is a constant, not a function", 0],
    ["x(2)", "'x' is a value, not a function", 0],
    ["Sin(1)", "Unknown function 'Sin'", 0],
    ["sin(1, 2)", "'sin' takes 1 argument, got 2", 0],
    ["1 + clamp(x, 0)", "'clamp' takes 3 arguments, got 2", 4],
    ["min(1)", "'min' takes at least 2 arguments, got 1", 0],
    ["max()", "'max' takes at least 2 arguments, got 0", 0],
    ["(1 + 2", "Expected ')' to close the '(' at 0, found the end", 6],
    ["1 + 2)", "Unmatched ')'", 5],
    ["mix(1, 2 3)", "Expected ',' or ')' in the call to 'mix' at 0, found number 3", 9],
    ["1 ? 2", "Expected ':' for the '?' at 2, found the end", 5],
    ["1 2", "Expected an operator, found number 2", 2],
    ["2x", "Expected an operator, found 'x'", 1],
    ["1.2.3", "Expected an operator, found number .3", 3],
    ["1e", "Expected digits after the exponent 'e'", 1],
    ["1e+", "Expected digits after the exponent 'e'", 1],
    ["1e999", "The number 1e999 is too large", 0],
    ["2 ** 3", "Use '^' for powers, not '**'", 2],
    ["x = 1", "Use '==' to compare; there is no assignment", 2],
    ["!x", "Use '!=' to compare; there is no '!'", 0],
    ["x && y", "There is no '&'; use min, max or multiplication for and/or", 2],
    ["x || y", "There is no '|'; use min, max or multiplication for and/or", 2],
    ["x.length", "There is no property access", 1],
    ["'a'", "There are no strings", 0],
    ["x # 2", "Unexpected '#'", 2],
    ["1 + \u0000", "Unexpected character U+0000", 4],
    ["1 + 😀", "Unexpected '😀'", 4],
    ["* 2", "Expected a number, a name or '(', found '*'", 0],
    ["(,)", "Expected a number, a name or '(', found ','", 1],
    ["x[0]", "Unexpected '['", 1],
    ["1 < 2 < 3", "Comparisons cannot be chained; add parentheses", 6],
    ["1 < 2 == 1", "Comparisons cannot be chained; add parentheses", 6],
  ])("%j", (source, message, offset) => {
    expect(error(source)).toEqual({ message, offset });
  });

  it("refuses bad variable declarations", () => {
    expect(error("1", ["sin"])).toEqual({
      message: "The variable name 'sin' is reserved",
      offset: 0,
    });
    expect(error("1", ["PI"])).toEqual({
      message: "The variable name 'PI' is reserved",
      offset: 0,
    });
    expect(error("1", ["a b"])).toEqual({
      message: "The variable name 'a b' is not a valid name",
      offset: 0,
    });
    expect(error("1", ["1x"]).message).toContain("not a valid name");
  });
});

describe("limits", () => {
  it("refuses sources over the length limit", () => {
    const longest = "1" + " ".repeat(MAX_EXPRESSION_LENGTH - 1);
    expect(parseExpression(longest, []).ok).toBe(true);
    expect(error(longest + " ", [])).toEqual({
      message: `The expression is longer than ${MAX_EXPRESSION_LENGTH} characters`,
      offset: MAX_EXPRESSION_LENGTH,
    });
  });

  it("refuses more than the node limit", () => {
    // n ones joined by "+" make 2n - 1 nodes.
    const ones = (n: number) => Array.from({ length: n }, () => "1").join("+");
    const most = Math.floor((MAX_EXPRESSION_NODES + 1) / 2);
    // Keep the depth small with a balanced sum: group into chunks of 16 inside parentheses.
    const balanced = (n: number) => {
      const groups: string[] = [];
      for (let left = n; left > 0; left -= 16) groups.push(`(${ones(Math.min(16, left))})`);
      return groups.join("+");
    };
    expect(parseExpression(balanced(most), []).ok).toBe(true);
    const over = error(balanced(most + 1), []);
    expect(over.message).toBe(`The expression has more than ${MAX_EXPRESSION_NODES} parts`);
  });

  it("refuses trees deeper than the depth limit", () => {
    const negs = (n: number) => "-".repeat(n - 1) + "1"; // depth n
    expect(parseExpression(negs(MAX_EXPRESSION_DEPTH), []).ok).toBe(true);
    expect(error(negs(MAX_EXPRESSION_DEPTH + 1), [])).toEqual({
      message: `The expression is nested more than ${MAX_EXPRESSION_DEPTH} deep`,
      offset: 0,
    });
    // Parentheses alone add no depth.
    expect(parseExpression("(".repeat(200) + "1" + ")".repeat(200), []).ok).toBe(true);
  });
});
