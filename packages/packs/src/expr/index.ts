// The parameter expression language (spec §7.2, "Parameter shaping"): a small, safe expression a
// pack manifest uses to turn a slider position into a shader value. Fixed function list, no
// loops, no assignment, no strings, no I/O, bounded size. See docs/packs/expressions.md.

import { evaluateTree } from "./evaluate";
import { parseTree, type Node } from "./parser";

export { EXPRESSION_CONSTANTS, EXPRESSION_FUNCTIONS, type ExpressionFunction } from "./functions";
export { MAX_EXPRESSION_DEPTH, MAX_EXPRESSION_LENGTH, MAX_EXPRESSION_NODES } from "./parser";

/** Why an expression was refused, and where: `offset` is a UTF-16 index into the source. */
export interface ExprError {
  message: string;
  offset: number;
}

/** A compiled expression. Opaque: only `evaluateExpression` can use it. */
export type Expr = { readonly __expr: true };

const trees = new WeakMap<Expr, Node>();

/**
 * Parse and check `source`. `variables` are the only names it may use besides the functions and
 * constants. Never throws for bad input; returns the first problem found.
 */
export function parseExpression(
  source: string,
  variables: readonly string[],
): { ok: true; expr: Expr } | { ok: false; error: ExprError } {
  const parsed = parseTree(source, variables);
  if (!parsed.ok) return parsed;
  const expr: Expr = Object.freeze({ __expr: true as const });
  trees.set(expr, parsed.node);
  return { ok: true, expr };
}

/**
 * Evaluate a compiled expression. A variable missing from `values`, or not a finite number, reads
 * as 0. The result is always a finite number (never NaN, ±Infinity or -0).
 */
export function evaluateExpression(expr: Expr, values: Readonly<Record<string, number>>): number {
  const tree = trees.get(expr);
  if (!tree) throw new TypeError("evaluateExpression: not an expression made by parseExpression");
  return evaluateTree(tree, values);
}
