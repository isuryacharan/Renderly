// Fuzz tests: random trees are printed to source, parsed and evaluated by the real code, and
// compared with a reference evaluator written separately here that walks the generated tree
// directly. Random strings must never make the parser throw or run long.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  EXPRESSION_FUNCTIONS,
  MAX_EXPRESSION_DEPTH,
  MAX_EXPRESSION_LENGTH,
  MAX_EXPRESSION_NODES,
  evaluateExpression,
  parseExpression,
} from "./index";
import { parseTree, type BinaryOp, type Node } from "./parser";

const VARS = ["x", "y", "t", "speed_2"];

// ---------------------------------------------------------------------------------------------
// Reference: a second, independent reading of docs/packs/expressions.md.

/** NaN and ±Infinity become 0; -0 becomes 0. */
function clean(x: number): number {
  if (x !== x || x === Infinity || x === -Infinity || x === 0) return 0;
  return x;
}

function refRound(x: number): number {
  const a = x < 0 ? -x : x;
  const f = Math.floor(a);
  const r = a - f >= 0.5 ? f + 1 : f;
  return x < 0 ? -r : r;
}

function refClamp(x: number, lo: number, hi: number): number {
  const up = x < lo ? lo : x;
  return up > hi ? hi : up;
}

function refMod(x: number, y: number): number {
  return x - y * Math.floor(x / y);
}

const REFERENCE: Record<string, (a: number[]) => number> = {
  abs: ([x = 0]) => (x < 0 ? -x : x),
  sign: ([x = 0]) => (x > 0 ? 1 : x < 0 ? -1 : 0),
  floor: ([x = 0]) => Math.floor(x),
  ceil: ([x = 0]) => Math.ceil(x),
  round: ([x = 0]) => refRound(x),
  trunc: ([x = 0]) => (x < 0 ? Math.ceil(x) : Math.floor(x)),
  fract: ([x = 0]) => x - Math.floor(x),
  min: (a) => a.reduce((m, v) => (v < m ? v : m)),
  max: (a) => a.reduce((m, v) => (v > m ? v : m)),
  clamp: ([x = 0, lo = 0, hi = 0]) => refClamp(x, lo, hi),
  mix: ([a = 0, b = 0, t = 0]) => a * (1 - t) + b * t,
  step: ([edge = 0, x = 0]) => (x >= edge ? 1 : 0),
  smoothstep: ([e0 = 0, e1 = 0, x = 0]) => {
    if (e0 === e1) return x >= e0 ? 1 : 0;
    const t = refClamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  },
  pow: ([x = 0, y = 0]) => x ** y,
  sqrt: ([x = 0]) => Math.sqrt(x),
  exp: ([x = 0]) => Math.exp(x),
  exp2: ([x = 0]) => 2 ** x,
  log: ([x = 0]) => Math.log(x),
  log2: ([x = 0]) => Math.log2(x),
  sin: ([x = 0]) => Math.sin(x),
  cos: ([x = 0]) => Math.cos(x),
  tan: ([x = 0]) => Math.tan(x),
  asin: ([x = 0]) => Math.asin(x),
  acos: ([x = 0]) => Math.acos(x),
  atan: ([x = 0]) => Math.atan(x),
  atan2: ([y = 0, x = 0]) => Math.atan2(y, x),
  mod: ([x = 0, y = 0]) => refMod(x, y),
  radians: ([x = 0]) => (x * Math.PI) / 180,
  degrees: ([x = 0]) => (x * 180) / Math.PI,
  logistic: ([x = 0]) => 1 / (1 + Math.exp(-x)),
};

function reference(node: Node, values: Record<string, number>): number {
  switch (node.k) {
    case "num":
      return clean(node.v);
    case "var":
      return clean(values[node.name] ?? 0);
    case "neg":
      return clean(-reference(node.a, values));
    case "cond":
      return reference(node.c, values) === 0
        ? reference(node.b, values)
        : reference(node.a, values);
    case "call":
      return clean(REFERENCE[node.fn]!(node.args.map((a) => reference(a, values))));
    case "bin": {
      const a = reference(node.a, values);
      const b = reference(node.b, values);
      const ops: Record<BinaryOp, () => number> = {
        "+": () => a + b,
        "-": () => a - b,
        "*": () => a * b,
        "/": () => a / b,
        "%": () => refMod(a, b),
        "^": () => a ** b,
        "<": () => Number(a < b),
        "<=": () => Number(a <= b),
        ">": () => Number(a > b),
        ">=": () => Number(a >= b),
        "==": () => Number(a === b),
        "!=": () => Number(a !== b),
      };
      return clean(ops[node.op]());
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Printer with the fewest parentheses the grammar needs, so the round trip tests precedence.

const LEVEL: Record<BinaryOp, number> = {
  "<": 2,
  "<=": 2,
  ">": 2,
  ">=": 2,
  "==": 2,
  "!=": 2,
  "+": 3,
  "-": 3,
  "*": 4,
  "/": 4,
  "%": 4,
  "^": 6,
};

function level(node: Node): number {
  switch (node.k) {
    case "cond":
      return 1;
    case "bin":
      return LEVEL[node.op];
    case "neg":
      return 5;
    default:
      return 7;
  }
}

function print(node: Node): string {
  const at = (child: Node, min: number) => {
    const text = print(child);
    return level(child) < min ? `(${text})` : text;
  };
  switch (node.k) {
    case "num":
      return String(node.v);
    case "var":
      return node.name;
    case "neg":
      return `-${at(node.a, 5)}`;
    case "cond":
      return `${at(node.c, 2)} ? ${at(node.a, 1)} : ${at(node.b, 1)}`;
    case "call":
      return `${node.fn}(${node.args.map((a) => print(a)).join(", ")})`;
    case "bin": {
      const l = LEVEL[node.op];
      if (node.op === "^") return `${at(node.a, 7)}^${at(node.b, 5)}`;
      if (l === 2) return `${at(node.a, 3)} ${node.op} ${at(node.b, 3)}`;
      return `${at(node.a, l)} ${node.op} ${at(node.b, l + 1)}`;
    }
  }
}

function size(node: Node): { nodes: number; depth: number } {
  const children =
    node.k === "neg"
      ? [node.a]
      : node.k === "bin"
        ? [node.a, node.b]
        : node.k === "cond"
          ? [node.c, node.a, node.b]
          : node.k === "call"
            ? node.args
            : [];
  let nodes = 1;
  let depth = 0;
  for (const c of children) {
    const s = size(c);
    nodes += s.nodes;
    depth = Math.max(depth, s.depth);
  }
  return { nodes, depth: depth + 1 };
}

// ---------------------------------------------------------------------------------------------
// Generators.

const literal = fc
  .oneof(
    fc.integer({ min: 0, max: 12 }),
    fc.constantFrom(0.5, 0.25, 1.5, Math.PI, Math.E, 1e-7, 1e300),
    fc.double({ min: 0, max: 1e6, noNaN: true }),
    fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }),
  )
  .filter((v) => !Object.is(v, -0))
  .map((v): Node => ({ k: "num", v }));

const variable = fc.constantFrom(...VARS).map((name): Node => ({ k: "var", name }));

const BINARY: BinaryOp[] = ["+", "-", "*", "/", "%", "^", "<", "<=", ">", ">=", "==", "!="];

const { tree } = fc.letrec<{ tree: Node }>((tie) => ({
  tree: fc.oneof(
    { maxDepth: 9, depthSize: "medium", depthIdentifier: "expr" },
    literal,
    variable,
    tie("tree").map((a): Node => ({ k: "neg", a })),
    fc
      .tuple(fc.constantFrom(...BINARY), tie("tree"), tie("tree"))
      .map(([op, a, b]): Node => ({ k: "bin", op, a, b })),
    fc
      .tuple(tie("tree"), tie("tree"), tie("tree"))
      .map(([c, a, b]): Node => ({ k: "cond", c, a, b })),
    fc.constantFrom(...EXPRESSION_FUNCTIONS).chain((fn) =>
      fc
        .array(tie("tree"), {
          minLength: fn.minArgs,
          maxLength: Math.min(fn.maxArgs, fn.minArgs + 2),
        })
        .map((args): Node => ({ k: "call", fn: fn.name, args })),
    ),
  ),
}));

/** Trees that fit the limits, so they must parse. */
const fitting = tree.filter((node) => {
  const s = size(node);
  return (
    s.nodes <= MAX_EXPRESSION_NODES &&
    s.depth <= MAX_EXPRESSION_DEPTH &&
    print(node).length <= MAX_EXPRESSION_LENGTH
  );
});

const someValue = fc.oneof(
  fc.integer({ min: -4, max: 4 }),
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.double(), // includes NaN, ±Infinity and -0: all read as 0
);

const values = fc.record({ x: someValue, y: someValue, t: someValue, speed_2: someValue });

// ---------------------------------------------------------------------------------------------

describe("fuzz against the reference", () => {
  it("printing then parsing gives back the same tree", () => {
    fc.assert(
      fc.property(fitting, (node) => {
        const parsed = parseTree(print(node), VARS);
        expect(parsed).toEqual({ ok: true, node });
      }),
      { numRuns: 20_000 },
    );
  });

  it("evaluates every tree exactly as the reference does, bit for bit", () => {
    fc.assert(
      fc.property(fitting, values, (node, vals) => {
        const parsed = parseExpression(print(node), VARS);
        if (!parsed.ok) throw new Error(`${print(node)}: ${parsed.error.message}`);
        const got = evaluateExpression(parsed.expr, vals);
        const want = reference(node, vals);
        expect(Object.is(got, want), `${print(node)} gave ${got}, reference ${want}`).toBe(true);
        expect(Number.isFinite(got)).toBe(true);
        expect(Object.is(got, -0)).toBe(false);
      }),
      { numRuns: 20_000 },
    );
  });
});

describe("fuzz with bad input", () => {
  const ALPHABET = [
    ..."0123456789.eE+-*/%^()<>=!?:, \t\nxytPIEsincoabmdlg_#&|[]'\"",
    "sin(",
    "clamp(",
    "min(",
    "speed_2",
    "1e308",
  ];

  function checkNeverThrows(source: string) {
    const parsed = parseExpression(source, VARS);
    if (parsed.ok) {
      const v = evaluateExpression(parsed.expr, { x: 0.5, y: -2, t: 3, speed_2: 1e300 });
      expect(Number.isFinite(v)).toBe(true);
    } else {
      expect(typeof parsed.error.message).toBe("string");
      expect(parsed.error.offset).toBeGreaterThanOrEqual(0);
      expect(parsed.error.offset).toBeLessThanOrEqual(
        Math.min(source.length, MAX_EXPRESSION_LENGTH),
      );
    }
  }

  it("random strings from the language's alphabet only ever return errors", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...ALPHABET), { maxLength: 300 }), (parts) =>
        checkNeverThrows(parts.join("")),
      ),
      { numRuns: 20_000 },
    );
  });

  it("random Unicode strings only ever return errors", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 700 }), checkNeverThrows), {
      numRuns: 10_000,
    });
  });

  it("valid expressions with random edits only ever return errors", () => {
    const edit = fc.tuple(fc.nat(), fc.nat(3), fc.constantFrom(...ALPHABET));
    fc.assert(
      fc.property(fitting, fc.array(edit, { minLength: 1, maxLength: 4 }), (node, edits) => {
        let source = print(node);
        for (const [where, cut, insert] of edits) {
          const i = source.length === 0 ? 0 : where % source.length;
          source = source.slice(0, i) + insert + source.slice(i + cut);
        }
        checkNeverThrows(source);
      }),
      { numRuns: 10_000 },
    );
  });

  it("the worst inputs of the longest length parse quickly", () => {
    const n = MAX_EXPRESSION_LENGTH;
    const worst = [
      "(".repeat(n),
      "(".repeat(n / 2 - 1) + "1" + ")".repeat(n / 2 - 1),
      "-".repeat(n - 1) + "1",
      "1+".repeat(n / 2 - 1) + "1",
      "sin(".repeat(n / 4),
      "1?".repeat(n / 2),
      "x^".repeat(n / 2 - 1) + "x",
      "min(1,".repeat(Math.floor(n / 6)),
      "1".repeat(n),
      "x".repeat(n),
      " ".repeat(n),
      "1e".repeat(n / 2),
    ];
    for (const source of worst) {
      expect(source.length).toBeLessThanOrEqual(n);
      const start = Date.now();
      for (let i = 0; i < 20; i++) checkNeverThrows(source);
      expect(Date.now() - start, source.slice(0, 20)).toBeLessThan(200);
    }
    // Longer sources are refused before any work.
    const start = Date.now();
    expect(parseExpression("(".repeat(10_000_000), VARS).ok).toBe(false);
    expect(Date.now() - start).toBeLessThan(50);
  });
});
