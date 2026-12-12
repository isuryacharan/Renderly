// Tokenizer and recursive-descent parser for the expression language. Produces a plain tree;
// see docs/packs/expressions.md for the grammar. Never throws on bad input: every problem is a
// `ParseFailure` with a message and the character offset (UTF-16 index) where it was found.

import { EXPRESSION_CONSTANTS, type ExpressionFunction, lookupFunction } from "./functions";

/** Longest source accepted, in UTF-16 code units. */
export const MAX_EXPRESSION_LENGTH = 512;
/** Most tree nodes (numbers, names, operators, calls) in one expression. */
export const MAX_EXPRESSION_NODES = 256;
/** Deepest tree allowed (a single number or name has depth 1). */
export const MAX_EXPRESSION_DEPTH = 32;

export type BinaryOp = "+" | "-" | "*" | "/" | "%" | "^" | "<" | "<=" | ">" | ">=" | "==" | "!=";

export type Node =
  | { readonly k: "num"; readonly v: number }
  | { readonly k: "var"; readonly name: string }
  | { readonly k: "neg"; readonly a: Node }
  | { readonly k: "bin"; readonly op: BinaryOp; readonly a: Node; readonly b: Node }
  | { readonly k: "cond"; readonly c: Node; readonly a: Node; readonly b: Node }
  | { readonly k: "call"; readonly fn: string; readonly args: readonly Node[] };

export interface ParseFailure {
  message: string;
  offset: number;
}

type Token =
  | { t: "num"; v: number; at: number; text: string }
  | { t: "name"; v: string; at: number }
  | { t: "op"; v: string; at: number }
  | { t: "end"; at: number };

class Failure {
  constructor(
    readonly message: string,
    readonly offset: number,
  ) {}
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const OPERATORS = [
  "<=",
  ">=",
  "==",
  "!=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "^",
  "(",
  ")",
  ",",
  "?",
  ":",
  "<",
  ">",
];
const COMPARISONS = new Set(["<", "<=", ">", ">=", "==", "!="]);

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

function isNameStart(c: string | undefined): boolean {
  return c !== undefined && ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || c === "_");
}

function isNameChar(c: string | undefined): boolean {
  return isNameStart(c) || isDigit(c);
}

function describeChar(c: string): string {
  const code = c.codePointAt(0) ?? 0;
  if (code < 0x20 || code === 0x7f)
    return `character U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
  return `'${String.fromCodePoint(code)}'`;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (isDigit(c) || (c === "." && isDigit(source[i + 1]))) {
      const at = i;
      while (isDigit(source[i])) i++;
      if (source[i] === ".") {
        i++;
        while (isDigit(source[i])) i++;
      }
      if (source[i] === "e" || source[i] === "E") {
        const e = i;
        i++;
        if (source[i] === "+" || source[i] === "-") i++;
        if (!isDigit(source[i])) throw new Failure("Expected digits after the exponent 'e'", e);
        while (isDigit(source[i])) i++;
      }
      const text = source.slice(at, i);
      const v = Number(text);
      if (!Number.isFinite(v)) throw new Failure(`The number ${text} is too large`, at);
      tokens.push({ t: "num", v, at, text });
      continue;
    }
    if (isNameStart(c)) {
      const at = i;
      while (isNameChar(source[i])) i++;
      tokens.push({ t: "name", v: source.slice(at, i), at });
      continue;
    }
    if (c === "*" && source[i + 1] === "*") throw new Failure("Use '^' for powers, not '**'", i);
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (op !== undefined) {
      tokens.push({ t: "op", v: op, at: i });
      i += op.length;
      continue;
    }
    if (c === "=") throw new Failure("Use '==' to compare; there is no assignment", i);
    if (c === "!") throw new Failure("Use '!=' to compare; there is no '!'", i);
    if (c === "&" || c === "|") {
      throw new Failure(`There is no '${c}'; use min, max or multiplication for and/or`, i);
    }
    if (c === "." && isNameStart(source[i + 1])) {
      throw new Failure("There is no property access", i);
    }
    if (c === '"' || c === "'" || c === "`") throw new Failure("There are no strings", i);
    throw new Failure(`Unexpected ${describeChar(source.slice(i, i + 2))}`, i);
  }
  tokens.push({ t: "end", at: source.length });
  return tokens;
}

function describe(token: Token): string {
  switch (token.t) {
    case "num":
      return `number ${token.text}`;
    case "name":
      return `'${token.v}'`;
    case "op":
      return `'${token.v}'`;
    case "end":
      return "the end";
  }
}

class Parser {
  private pos = 0;
  private nodes = 0;
  private readonly depth = new WeakMap<Node, number>();

  constructor(
    private readonly tokens: Token[],
    private readonly variables: ReadonlySet<string>,
    private readonly host: readonly ExpressionFunction[],
  ) {}

  private peek(): Token {
    // The last token is always "end", and the parser never reads past it.
    return this.tokens[Math.min(this.pos, this.tokens.length - 1)] as Token;
  }

  private next(): Token {
    const t = this.peek();
    if (t.t !== "end") this.pos++;
    return t;
  }

  private isOp(value: string): boolean {
    const t = this.peek();
    return t.t === "op" && t.v === value;
  }

  /** Register a new node, enforcing the node and depth limits at `offset`. */
  private make(node: Node, offset: number, children: readonly Node[]): Node {
    if (++this.nodes > MAX_EXPRESSION_NODES) {
      throw new Failure(`The expression has more than ${MAX_EXPRESSION_NODES} parts`, offset);
    }
    let d = 0;
    for (const child of children) d = Math.max(d, this.depth.get(child) ?? 1);
    if (d + 1 > MAX_EXPRESSION_DEPTH) {
      throw new Failure(`The expression is nested more than ${MAX_EXPRESSION_DEPTH} deep`, offset);
    }
    this.depth.set(node, d + 1);
    return node;
  }

  parse(): Node {
    if (this.peek().t === "end") throw new Failure("The expression is empty", 0);
    const node = this.conditional();
    const t = this.peek();
    if (t.t !== "end") {
      if (t.t === "op" && t.v === ")") throw new Failure("Unmatched ')'", t.at);
      throw new Failure(`Expected an operator, found ${describe(t)}`, t.at);
    }
    return node;
  }

  // conditional := comparison ( "?" conditional ":" conditional )?
  private conditional(): Node {
    const c = this.comparison();
    if (!this.isOp("?")) return c;
    const q = this.next();
    const a = this.conditional();
    const colon = this.peek();
    if (!(colon.t === "op" && colon.v === ":")) {
      throw new Failure(`Expected ':' for the '?' at ${q.at}, found ${describe(colon)}`, colon.at);
    }
    this.next();
    const b = this.conditional();
    return this.make({ k: "cond", c, a, b }, q.at, [c, a, b]);
  }

  // comparison := additive ( ("<" | "<=" | ">" | ">=" | "==" | "!=") additive )?
  private comparison(): Node {
    const a = this.additive();
    const t = this.peek();
    if (!(t.t === "op" && COMPARISONS.has(t.v))) return a;
    this.next();
    const b = this.additive();
    const again = this.peek();
    if (again.t === "op" && COMPARISONS.has(again.v)) {
      throw new Failure("Comparisons cannot be chained; add parentheses", again.at);
    }
    return this.make({ k: "bin", op: t.v as BinaryOp, a, b }, t.at, [a, b]);
  }

  // additive := multiplicative ( ("+" | "-") multiplicative )*
  private additive(): Node {
    let a = this.multiplicative();
    for (;;) {
      const t = this.peek();
      if (!(t.t === "op" && (t.v === "+" || t.v === "-"))) return a;
      this.next();
      const b = this.multiplicative();
      a = this.make({ k: "bin", op: t.v, a, b }, t.at, [a, b]);
    }
  }

  // multiplicative := unary ( ("*" | "/" | "%") unary )*
  private multiplicative(): Node {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (!(t.t === "op" && (t.v === "*" || t.v === "/" || t.v === "%"))) return a;
      this.next();
      const b = this.unary();
      a = this.make({ k: "bin", op: t.v, a, b }, t.at, [a, b]);
    }
  }

  // unary := ("-" | "+") unary | power
  private unary(): Node {
    const t = this.peek();
    if (t.t === "op" && t.v === "-") {
      this.next();
      const a = this.unary();
      return this.make({ k: "neg", a }, t.at, [a]);
    }
    if (t.t === "op" && t.v === "+") {
      this.next();
      return this.unary();
    }
    return this.power();
  }

  // power := primary ( "^" unary )?     (right-associative: 2^3^2 is 2^(3^2))
  private power(): Node {
    const a = this.primary();
    if (!this.isOp("^")) return a;
    const t = this.next();
    const b = this.unary();
    return this.make({ k: "bin", op: "^", a, b }, t.at, [a, b]);
  }

  // primary := number | constant | variable | function "(" arguments? ")" | "(" conditional ")"
  private primary(): Node {
    const t = this.next();
    if (t.t === "num") return this.make({ k: "num", v: t.v }, t.at, []);
    if (t.t === "name") {
      const called = this.isOp("(");
      const fn = lookupFunction(t.v) ?? this.host.find((f) => f.name === t.v);
      const constant = Object.hasOwn(EXPRESSION_CONSTANTS, t.v);
      if (!called) {
        const value = constant ? EXPRESSION_CONSTANTS[t.v] : undefined;
        if (value !== undefined) return this.make({ k: "num", v: value }, t.at, []);
        if (this.variables.has(t.v)) return this.make({ k: "var", name: t.v }, t.at, []);
        if (fn) throw new Failure(`'${t.v}' is a function; write ${t.v}(...)`, t.at);
        throw new Failure(`Unknown name '${t.v}'`, t.at);
      }
      if (!fn) {
        if (constant) throw new Failure(`'${t.v}' is a constant, not a function`, t.at);
        if (this.variables.has(t.v)) throw new Failure(`'${t.v}' is a value, not a function`, t.at);
        throw new Failure(`Unknown function '${t.v}'`, t.at);
      }
      this.next();
      const args: Node[] = [];
      if (!this.isOp(")")) {
        for (;;) {
          args.push(this.conditional());
          if (!this.isOp(",")) break;
          this.next();
        }
      }
      const close = this.peek();
      if (!(close.t === "op" && close.v === ")")) {
        throw new Failure(
          `Expected ',' or ')' in the call to '${t.v}' at ${t.at}, found ${describe(close)}`,
          close.at,
        );
      }
      this.next();
      if (args.length < fn.minArgs || args.length > fn.maxArgs) {
        const wanted =
          fn.maxArgs === Infinity
            ? `at least ${fn.minArgs} arguments`
            : `${fn.minArgs} argument${fn.minArgs === 1 ? "" : "s"}`;
        throw new Failure(`'${t.v}' takes ${wanted}, got ${args.length}`, t.at);
      }
      return this.make({ k: "call", fn: t.v, args }, t.at, args);
    }
    if (t.t === "op" && t.v === "(") {
      const inner = this.conditional();
      const close = this.peek();
      if (!(close.t === "op" && close.v === ")")) {
        throw new Failure(
          `Expected ')' to close the '(' at ${t.at}, found ${describe(close)}`,
          close.at,
        );
      }
      this.next();
      return inner;
    }
    if (t.t === "end") throw new Failure("The expression ends too early", t.at);
    throw new Failure(`Expected a number, a name or '(', found ${describe(t)}`, t.at);
  }
}

/** Check a declared variable name: an identifier that is not a function or constant name. */
export function variableProblem(
  name: string,
  host: readonly ExpressionFunction[] = [],
): string | undefined {
  if (!IDENTIFIER.test(name)) return `The variable name '${name}' is not a valid name`;
  if (
    lookupFunction(name) ||
    Object.hasOwn(EXPRESSION_CONSTANTS, name) ||
    host.some((f) => f.name === name)
  ) {
    return `The variable name '${name}' is reserved`;
  }
  return undefined;
}

/**
 * Parse `source` into a tree. Unknown names are errors; `variables` are the only names allowed.
 * `host` adds functions to the fixed list; `evaluateTree` is given what runs them.
 */
export function parseTree(
  source: string,
  variables: readonly string[],
  host: readonly ExpressionFunction[] = [],
): { ok: true; node: Node } | { ok: false; error: ParseFailure } {
  for (const name of variables) {
    const problem = variableProblem(name, host);
    if (problem !== undefined) return { ok: false, error: { message: problem, offset: 0 } };
  }
  if (source.length > MAX_EXPRESSION_LENGTH) {
    return {
      ok: false,
      error: {
        message: `The expression is longer than ${MAX_EXPRESSION_LENGTH} characters`,
        offset: MAX_EXPRESSION_LENGTH,
      },
    };
  }
  try {
    const tokens = tokenize(source);
    return { ok: true, node: new Parser(tokens, new Set(variables), host).parse() };
  } catch (e) {
    if (e instanceof Failure) return { ok: false, error: { message: e.message, offset: e.offset } };
    throw e;
  }
}
