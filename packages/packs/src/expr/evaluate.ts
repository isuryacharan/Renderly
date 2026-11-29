// Evaluates a parsed tree. A pure function of the tree and the values: IEEE double arithmetic
// and Math functions only, no state, no clock, no randomness. Every node's result goes through
// `finite`, so NaN and ±Infinity never travel: they become 0 where they appear.

import { finite, floorMod, lookupFunction } from "./functions";
import type { Node } from "./parser";

function read(values: Readonly<Record<string, number>>, name: string): number {
  // Own properties only, so a variable called "constructor" never reads Object.prototype.
  if (!Object.hasOwn(values, name)) return 0;
  const v: unknown = values[name];
  return typeof v === "number" ? finite(v) : 0;
}

export function evaluateTree(node: Node, values: Readonly<Record<string, number>>): number {
  switch (node.k) {
    case "num":
      return node.v;
    case "var":
      return read(values, node.name);
    case "neg":
      return finite(-evaluateTree(node.a, values));
    case "cond":
      return evaluateTree(node.c, values) !== 0
        ? evaluateTree(node.a, values)
        : evaluateTree(node.b, values);
    case "call": {
      const fn = lookupFunction(node.fn);
      if (!fn) return 0; // unreachable: the parser only makes calls to known functions
      const args = node.args.map((arg) => evaluateTree(arg, values));
      return finite(fn.fn(...args));
    }
    case "bin": {
      const a = evaluateTree(node.a, values);
      const b = evaluateTree(node.b, values);
      switch (node.op) {
        case "+":
          return finite(a + b);
        case "-":
          return finite(a - b);
        case "*":
          return finite(a * b);
        case "/":
          return finite(a / b);
        case "%":
          return finite(floorMod(a, b));
        case "^":
          return finite(Math.pow(a, b));
        case "<":
          return a < b ? 1 : 0;
        case "<=":
          return a <= b ? 1 : 0;
        case ">":
          return a > b ? 1 : 0;
        case ">=":
          return a >= b ? 1 : 0;
        case "==":
          return a === b ? 1 : 0;
        case "!=":
          return a !== b ? 1 : 0;
      }
    }
  }
}
