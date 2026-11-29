// The fixed function list of the expression language. Every function takes and returns plain
// numbers; the evaluator replaces a result that is not finite with 0 (see `finite`).

export interface ExpressionFunction {
  readonly name: string;
  /** Fewest arguments. */
  readonly minArgs: number;
  /** Most arguments; `Infinity` for min and max, which take two or more. */
  readonly maxArgs: number;
  /** One line for the documentation and the pack tooling. */
  readonly description: string;
}

interface Implementation extends ExpressionFunction {
  readonly fn: (...args: number[]) => number;
}

/** A number as the language sees it: NaN and ±Infinity become 0, and -0 becomes 0. */
export function finite(x: number): number {
  return Number.isFinite(x) ? x + 0 : 0;
}

/** Floored modulo, as GLSL's `mod`: the result has the sign of `y`. `mod(x, 0)` is 0. */
export function floorMod(x: number, y: number): number {
  return x - y * Math.floor(x / y);
}

function one(name: string, description: string, fn: (x: number) => number): Implementation {
  return { name, minArgs: 1, maxArgs: 1, description, fn };
}

const IMPLEMENTATIONS: readonly Implementation[] = [
  one("abs", "abs(x): the absolute value of x.", Math.abs),
  one("sign", "sign(x): -1, 0 or 1 by the sign of x.", Math.sign),
  one("floor", "floor(x): the largest whole number not above x.", Math.floor),
  one("ceil", "ceil(x): the smallest whole number not below x.", Math.ceil),
  one("round", "round(x): the nearest whole number; halves round away from zero.", (x) =>
    x < 0 ? -Math.round(-x) : Math.round(x),
  ),
  one("trunc", "trunc(x): x with its fraction removed (towards zero).", Math.trunc),
  one("fract", "fract(x): x - floor(x), from 0 up to (not including) 1.", (x) => x - Math.floor(x)),
  {
    name: "min",
    minArgs: 2,
    maxArgs: Infinity,
    description: "min(a, b, ...): the smallest of two or more values.",
    fn: Math.min,
  },
  {
    name: "max",
    minArgs: 2,
    maxArgs: Infinity,
    description: "max(a, b, ...): the largest of two or more values.",
    fn: Math.max,
  },
  {
    name: "clamp",
    minArgs: 3,
    maxArgs: 3,
    description: "clamp(x, lo, hi): min(max(x, lo), hi).",
    fn: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
  },
  {
    name: "mix",
    minArgs: 3,
    maxArgs: 3,
    description: "mix(a, b, t): a * (1 - t) + b * t; t outside 0..1 extrapolates.",
    fn: (a, b, t) => a * (1 - t) + b * t,
  },
  {
    name: "step",
    minArgs: 2,
    maxArgs: 2,
    description: "step(edge, x): 0 when x < edge, else 1.",
    fn: (edge, x) => (x < edge ? 0 : 1),
  },
  {
    name: "smoothstep",
    minArgs: 3,
    maxArgs: 3,
    description:
      "smoothstep(e0, e1, x): a smooth 0 to 1 as x goes from e0 to e1 (Hermite); step(e0, x) when e0 = e1.",
    fn: (e0, e1, x) => {
      if (e0 === e1) return x < e0 ? 0 : 1;
      const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
      return t * t * (3 - 2 * t);
    },
  },
  {
    name: "pow",
    minArgs: 2,
    maxArgs: 2,
    description: "pow(x, y): x to the power y (also written x ^ y).",
    fn: Math.pow,
  },
  one("sqrt", "sqrt(x): the square root; 0 for negative x.", Math.sqrt),
  one("exp", "exp(x): e to the power x.", Math.exp),
  one("exp2", "exp2(x): 2 to the power x.", (x) => Math.pow(2, x)),
  one("log", "log(x): the natural logarithm; 0 for x <= 0.", Math.log),
  one("log2", "log2(x): the base-2 logarithm; 0 for x <= 0.", Math.log2),
  one("sin", "sin(x): sine of x in radians.", Math.sin),
  one("cos", "cos(x): cosine of x in radians.", Math.cos),
  one("tan", "tan(x): tangent of x in radians.", Math.tan),
  one("asin", "asin(x): arcsine in radians; 0 outside -1..1.", Math.asin),
  one("acos", "acos(x): arccosine in radians; 0 outside -1..1.", Math.acos),
  one("atan", "atan(x): arctangent in radians, -PI/2..PI/2.", Math.atan),
  {
    name: "atan2",
    minArgs: 2,
    maxArgs: 2,
    description: "atan2(y, x): the angle of the point (x, y) in radians, -PI..PI.",
    fn: Math.atan2,
  },
  {
    name: "mod",
    minArgs: 2,
    maxArgs: 2,
    description:
      "mod(x, y): x - y * floor(x / y), with the sign of y (also written x % y); 0 when y = 0.",
    fn: floorMod,
  },
  one("radians", "radians(deg): degrees to radians.", (x) => (x * Math.PI) / 180),
  one("degrees", "degrees(rad): radians to degrees.", (x) => (x * 180) / Math.PI),
  one(
    "logistic",
    "logistic(x): 1 / (1 + exp(-x)), an S-curve from 0 to 1 through 0.5 at 0.",
    (x) => 1 / (1 + Math.exp(-x)),
  ),
];

const BY_NAME = new Map(IMPLEMENTATIONS.map((f) => [f.name, f]));

/** Look up a function by its exact (case-sensitive) name. */
export function lookupFunction(name: string): Implementation | undefined {
  return BY_NAME.get(name);
}

/** The function list, for documentation and the pack tooling. */
export const EXPRESSION_FUNCTIONS: readonly ExpressionFunction[] = IMPLEMENTATIONS.map(
  ({ name, minArgs, maxArgs, description }) => ({ name, minArgs, maxArgs, description }),
);

/** Named constants. */
export const EXPRESSION_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  PI: Math.PI,
  E: Math.E,
});
