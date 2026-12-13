# Parameter expressions

A pack parameter stores the slider position. When the shader needs a different value, the
manifest gives a small expression that turns one into the other, for example
`mix(0.5, 8, pow(amount, 2))`. The core evaluates it (`@renderly/packs`: `parseExpression`,
`evaluateExpression`). The language is deliberately tiny: numbers in, one number out, no loops,
no assignment, no strings, no property access, no I/O.

The language itself is `packages/expr`, which `@renderly/packs` re-exports. A project's property
expressions use it too, with other names and three more functions: see
[Expressions on a clip's properties](#expressions-on-a-clips-properties).

## Grammar

From lowest to highest precedence:

```
expression     := conditional
conditional    := comparison ( "?" conditional ":" conditional )?
comparison     := additive ( ( "<" | "<=" | ">" | ">=" | "==" | "!=" ) additive )?
additive       := multiplicative ( ( "+" | "-" ) multiplicative )*
multiplicative := unary ( ( "*" | "/" | "%" ) unary )*
unary          := ( "-" | "+" ) unary | power
power          := primary ( "^" unary )?
primary        := number | constant | variable
                | function "(" ( expression ( "," expression )* )? ")"
                | "(" expression ")"
number         := digits ( "." digits? )? exponent? | "." digits exponent?
exponent       := ( "e" | "E" ) ( "+" | "-" )? digits
name           := [A-Za-z_] [A-Za-z0-9_]*
```

- `+ -` and `* / %` are left-associative: `10 - 4 - 3` is 3.
- `^` is the power operator. It is right-associative and binds tighter than unary minus, as in
  mathematics: `2 ^ 3 ^ 2` is 512 and `-2 ^ 2` is -4. Its exponent may carry a sign: `2 ^ -1`.
  `**` is refused with a hint, so there is only one way to write a power.
- Comparisons cannot be chained (`a < b < c` is an error); add parentheses.
- `c ? a : b` is the lowest and right-associative, so `x < 0 ? -1 : x > 0 ? 1 : 0` reads as
  expected.
- Spaces, tabs and line breaks are allowed between tokens.
- Names are case-sensitive. A name is a declared variable, a constant or a function; anything
  else is an error. Variables are declared by the caller (the manifest's parameters) and may not
  reuse a function or constant name.

## Values

Every value is a double-precision number. There are no booleans: comparisons give 1 or 0, and
`? :` treats any value other than 0 as true. For "and" and "or" use `min`, `max` or
multiplication: `(x > 0) * (y > 0)`.

**Non-finite results become 0, where they happen.** Every operation, function call and variable
read that would give NaN, Infinity or -Infinity gives 0 instead, and -0 becomes 0. So:

- `1 / 0`, `0 / 0`, `x % 0` and `mod(x, 0)` are 0.
- `sqrt(-1)`, `log(0)`, `log(-1)`, `asin(2)`, `pow(-8, 1/3)` are 0.
- Overflow is 0: `1e308 * 10` is 0, so `1e308 * 10 + 5` is 5.
- A variable missing from the values, or given NaN or ±Infinity, reads as 0.

The result is therefore always a finite number. Pack authors should clamp their own ranges rather
than rely on these rules: they keep the evaluator total, they do not make an expression sensible.

## Constants and functions

Constants: `PI`, `E`.

| Function | Result |
|---|---|
| `abs(x)` | absolute value |
| `sign(x)` | -1, 0 or 1 |
| `floor(x)`, `ceil(x)`, `trunc(x)` | whole number below, above, towards zero |
| `round(x)` | nearest whole number; halves round away from zero (`round(-2.5)` is -3) |
| `fract(x)` | `x - floor(x)` |
| `min(a, b, ...)`, `max(a, b, ...)` | smallest, largest of two or more values |
| `clamp(x, lo, hi)` | `min(max(x, lo), hi)` |
| `mix(a, b, t)` | `a * (1 - t) + b * t` (extrapolates outside 0..1) |
| `step(edge, x)` | 0 when `x < edge`, else 1 |
| `smoothstep(e0, e1, x)` | Hermite 0 to 1 as `x` goes from `e0` to `e1`; `step(e0, x)` when `e0 = e1` |
| `pow(x, y)` | `x ^ y` |
| `sqrt(x)`, `exp(x)`, `exp2(x)`, `log(x)`, `log2(x)` | roots, powers and logarithms (`log` is natural) |
| `sin`, `cos`, `tan`, `asin`, `acos`, `atan` | trigonometry in radians |
| `atan2(y, x)` | angle of the point (x, y), -PI..PI |
| `mod(x, y)` | `x - y * floor(x / y)`: the sign of `y`, as in GLSL. `x % y` is the same |
| `radians(deg)`, `degrees(rad)` | angle conversion |
| `logistic(x)` | `1 / (1 + exp(-x))` |

`EXPRESSION_FUNCTIONS` in `@renderly/packs` lists the same functions with their argument counts,
for tooling.

## Limits

- At most 512 characters (`MAX_EXPRESSION_LENGTH`).
- At most 256 parts (`MAX_EXPRESSION_NODES`): every number, name, operator and call counts as one.
  Parentheses do not count.
- At most 32 levels deep (`MAX_EXPRESSION_DEPTH`): `-x` is two levels, `(x)` is one.

Parsing is a single pass over the source and evaluation visits each part once, so both take time
in proportion to the expression's size, and the limits bound it.

## Errors

`parseExpression(source, variables)` never throws for bad input. It returns the first problem as
`{ message, offset }`, where `offset` is the character position (a UTF-16 index) at which it was
found, for example:

| Source | Message | Offset |
|---|---|---|
| `x + foo` | Unknown name 'foo' | 4 |
| `sin(1, 2)` | 'sin' takes 1 argument, got 2 | 0 |
| `(1 + 2` | Expected ')' to close the '(' at 0, found the end | 6 |
| `2 ** 3` | Use '^' for powers, not '**' | 2 |
| `1 < 2 < 3` | Comparisons cannot be chained; add parentheses | 6 |

A compiled expression is an opaque object that only works in the thread that parsed it. Send the
source to a worker and parse it there.

## Determinism

The same expression and values give the same number every time: evaluation uses only IEEE
arithmetic and `Math` functions, with no state, clock or randomness. Arithmetic, `sqrt`, `floor`,
`ceil`, `round`, `trunc`, `abs`, `min` and `max` are exact and agree on every machine. `sin`,
`cos`, `exp`, `log`, `pow` and the other transcendental functions are only approximated by the
JavaScript standard, and may differ in the last bit between browsers or versions. Packs must not
depend on that last bit, for example by comparing a `sin` result with `==`.

## Expressions on a clip's properties

In a project, a number of a clip can have an expression (`docs/decisions/0044-property-links.md`).
It is the same language with these differences; none of this is available to packs.

| Name | Meaning |
|---|---|
| `value` | The property's own setting, or its keyframes' value now |
| `time` | Seconds into the clip |
| `frame` | Frames into the clip, at the sequence's rate |
| a link's name | The property the link reads, now or some frames earlier |
| `wiggle(freq, amp)` | Smooth random movement between `-amp` and `amp`, about `freq` times a second |
| `seconds(frames)` | How long that many frames last |
| `frames(seconds)` | How many frames fit in that many seconds |

The result is limited to the property's own range. `wiggle` has no state: the same clip gives the
same movement on every play, and in the export.
