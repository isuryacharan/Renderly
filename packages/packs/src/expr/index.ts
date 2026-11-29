// STUB: replaced by the expression-language branch at integration.
//
// The smallest stand-in for the uniform expression language, so the pack validator compiles and
// its tests run before the two branches meet. It accepts numbers, the given variables, + - * /,
// parentheses and calls to a few functions; it is not the real grammar or evaluator.

export interface ExprError {
  message: string;
  offset: number;
}
export type Expr = { readonly __expr: true };

export const MAX_EXPRESSION_LENGTH = 1024;

interface StubExpr extends Expr {
  readonly source: string;
  readonly variables: readonly string[];
}

const FUNCTIONS = new Set(["pow", "mix", "clamp", "smoothstep", "min", "max", "abs", "sin", "cos"]);

export function parseExpression(
  source: string,
  variables: readonly string[],
): { ok: true; expr: Expr } | { ok: false; error: ExprError } {
  if (source.length > MAX_EXPRESSION_LENGTH)
    return { ok: false, error: { message: "is too long", offset: MAX_EXPRESSION_LENGTH } };
  let depth = 0;
  const re = /\s+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z0-9_]*|[-+*/(),]|./gy;
  let previous = "";
  for (let m = re.exec(source); m && m[0] !== ""; m = re.exec(source)) {
    const token = m[0];
    const offset = m.index;
    if (/^\s+$/.test(token)) continue;
    if (/^[A-Za-z_]/.test(token)) {
      const next = source.slice(re.lastIndex).trimStart();
      if (next.startsWith("(")) {
        if (!FUNCTIONS.has(token))
          return { ok: false, error: { message: `unknown function "${token}"`, offset } };
      } else if (!variables.includes(token)) {
        return { ok: false, error: { message: `unknown variable "${token}"`, offset } };
      }
    } else if (token === "(") depth++;
    else if (token === ")") {
      depth--;
      if (depth < 0) return { ok: false, error: { message: 'unexpected ")"', offset } };
    } else if (!/^[\d.]/.test(token) && !"+-*/,".includes(token)) {
      return { ok: false, error: { message: `unexpected "${token}"`, offset } };
    }
    previous = token;
  }
  if (depth !== 0) return { ok: false, error: { message: 'missing ")"', offset: source.length } };
  if (previous === "" || "+-*/(,".includes(previous))
    return { ok: false, error: { message: "unexpected end of expression", offset: source.length } };
  const expr: StubExpr = { __expr: true, source, variables };
  return { ok: true, expr };
}

export function evaluateExpression(expr: Expr, values: Readonly<Record<string, number>>): number {
  const { source, variables } = expr as StubExpr;
  const args = variables.map((name) => values[name] ?? 0);
  const body = `const {pow, min, max, abs, sin, cos} = Math;
    const mix = (a, b, t) => a + (b - a) * t;
    const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
    const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    return (${source});`;
  return Number(new Function(...variables, body)(...args));
}
