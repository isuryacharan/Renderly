// Lottie stickers (S3.10): a documented subset of the Lottie JSON format, checked here and
// evaluated here into a scene of filled and stroked paths at a frame. Pure: no DOM, no canvas. The
// engine draws a scene with a 2D canvas (OffscreenCanvas, so in the render and export workers
// alike), and a sticker's frame is a function of its time only. See docs/packs/format.md
// ("Lottie subset") and docs/decisions/0009-item-types.md.
//
// Supported: shape layers (ty 4) and null layers (ty 3) with parenting; layer and group transforms
// (anchor, position, also split into x and y, scale, rotation, opacity); groups, rectangles (with
// rounded corners), ellipses and paths; solid fills (non-zero or even-odd) and strokes (caps,
// joins, miter limit); every property static or keyframed, with cubic Bézier easing and hold
// keys. Not supported (refused by `lottieProblems`): precompositions and images (assets), text,
// masks, mattes, layer effects, time remapping, time stretch, 3D layers, auto-orient, skew,
// gradients, trim paths, repeaters, stars and polygons, merge paths. Spatial tangents of moving
// positions are ignored (positions move in straight lines).

export interface LottieProblem {
  /** A JSON path inside the Lottie file, such as `$.layers[0].shapes[2].ty`. */
  path: string;
  message: string;
}

/** A path in a draw's own space: 0 move to (x, y), 1 cubic (c1, c2, end), 2 close. */
export type PathCommands = number[];

export interface LottieDraw {
  /** The paths, in the space `matrix` maps to the Lottie's canvas. */
  paths: PathCommands[];
  /** [a, b, c, d, e, f] as a 2D canvas's `setTransform` takes it. */
  matrix: Matrix;
  /** Straight RGBA, 0..1, with every opacity above it multiplied into alpha. */
  fill?: { color: [number, number, number, number]; rule: "nonzero" | "evenodd" };
  stroke?: {
    color: [number, number, number, number];
    width: number;
    cap: "butt" | "round" | "square";
    join: "miter" | "round" | "bevel";
    miterLimit: number;
  };
}

export interface LottieScene {
  width: number;
  height: number;
  /** Bottom first. */
  draws: LottieDraw[];
}

export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** a × b: b applied first. */
function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

// ---------------------------------------------------------------------------------------------
// Easing

/**
 * The y of a cubic Bézier easing from (0, 0) to (1, 1) with control points (x1, y1) and (x2, y2)
 * at `x` (clamped to 0..1): the curve's parameter is found by bisection (40 halvings, so the same
 * inputs always give the same output to the last bit).
 */
export function cubicEase(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = (s: number) => 3 * (1 - s) * (1 - s) * s * x1 + 3 * (1 - s) * s * s * x2 + s * s * s;
  const cy = (s: number) => 3 * (1 - s) * (1 - s) * s * y1 + 3 * (1 - s) * s * s * y2 + s * s * s;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (cx(mid) < x) lo = mid;
    else hi = mid;
  }
  return cy((lo + hi) / 2);
}

// ---------------------------------------------------------------------------------------------
// Checking

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumbers = (v: unknown, min = 1): v is number[] =>
  Array.isArray(v) && v.length >= min && v.every(isNumber);

const SHAPE_NAMES: Record<string, string> = {
  gf: "gradient fills",
  gs: "gradient strokes",
  tm: "trim paths",
  rp: "repeaters",
  sr: "stars and polygons",
  mm: "merge paths",
  rd: "rounded corners",
  pb: "pucker and bloat",
  tw: "twist",
  zz: "zig zag",
  op: "offset paths",
};

const LIMITS = { size: 4096, layers: 200, shapes: 2000, vertices: 20000, keyframes: 5000 };

/**
 * What in a Lottie file is outside the supported subset (or not Lottie at all); empty when Renderly
 * can play it.
 */
export function lottieProblems(json: unknown): LottieProblem[] {
  const problems: LottieProblem[] = [];
  const add = (path: string, message: string) => {
    if (problems.length < 50) problems.push({ path, message });
  };
  if (!isObject(json)) {
    add("$", "must be a Lottie animation (a JSON object)");
    return problems;
  }
  if (typeof json["v"] !== "string") add("$.v", "must be the Lottie version, as text");
  const fr = json["fr"];
  if (!isNumber(fr) || fr <= 0 || fr > 120) add("$.fr", "must be a frame rate from 1 to 120");
  const ip = json["ip"];
  const op = json["op"];
  if (!isNumber(ip)) add("$.ip", "must be a number (the first frame)");
  if (!isNumber(op)) add("$.op", "must be a number (the frame after the last)");
  else if (isNumber(ip) && op <= ip) add("$.op", "must come after ip");
  for (const side of ["w", "h"] as const) {
    const v = json[side];
    if (!isNumber(v) || !Number.isInteger(v) || v < 1 || v > LIMITS.size)
      add(`$.${side}`, `must be a whole number of pixels from 1 to ${LIMITS.size}`);
  }
  if (json["ddd"] === 1) add("$.ddd", "is a 3D animation, which is not supported");
  for (const key of ["assets", "fonts", "chars"] as const) {
    const v = json[key];
    const empty =
      v === undefined ||
      (Array.isArray(v) && v.length === 0) ||
      (isObject(v) && Array.isArray(v["list"]) && v["list"].length === 0);
    if (!empty)
      add(
        `$.${key}`,
        key === "assets"
          ? "holds precompositions or images, which are not supported"
          : "holds text, which is not supported",
      );
  }
  const layers = json["layers"];
  if (!Array.isArray(layers)) {
    add("$.layers", "must be a list of layers");
    return problems;
  }
  if (layers.length > LIMITS.layers) add("$.layers", `must have at most ${LIMITS.layers} layers`);
  const counts = { shapes: 0, vertices: 0, keyframes: 0 };
  const indices = new Map<number, number>();
  layers.forEach((layer, i) => {
    const at = `$.layers[${i}]`;
    if (!isObject(layer)) {
      add(at, "must be a layer object");
      return;
    }
    if (layer["ty"] !== 4 && layer["ty"] !== 3) {
      add(
        `${at}.ty`,
        `is a layer type that is not supported (${String(layer["ty"])}); only shape (4) and null (3) layers are`,
      );
      return;
    }
    if (isNumber(layer["ind"])) {
      if (indices.has(layer["ind"])) add(`${at}.ind`, `repeats the index ${layer["ind"]}`);
      indices.set(layer["ind"], i);
    }
    const unsupported: [string, string][] = [
      ["hasMask", "masks"],
      ["masksProperties", "masks"],
      ["tt", "track mattes"],
      ["td", "track mattes"],
      ["ef", "layer effects"],
      ["tm", "time remapping"],
      ["ao", "auto-orient"],
      ["ddd", "3D layers"],
    ];
    for (const [key, what] of unsupported) {
      const v = layer[key];
      if (v === undefined || v === 0 || v === false || (Array.isArray(v) && v.length === 0))
        continue;
      add(`${at}.${key}`, `uses ${what}, which are not supported`);
    }
    if (layer["sr"] !== undefined && layer["sr"] !== 1)
      add(`${at}.sr`, "stretches time, which is not supported");
    for (const key of ["ip", "op"] as const)
      if (!isNumber(layer[key])) add(`${at}.${key}`, "must be a number");
    if (layer["st"] !== undefined && !isNumber(layer["st"])) add(`${at}.st`, "must be a number");
    if (layer["parent"] !== undefined && !isNumber(layer["parent"]))
      add(`${at}.parent`, "must be the index of another layer");
    checkTransform(layer["ks"], `${at}.ks`, add, counts);
    if (layer["ty"] === 4) {
      if (!Array.isArray(layer["shapes"])) add(`${at}.shapes`, "must be a list of shapes");
      else checkShapes(layer["shapes"], `${at}.shapes`, add, counts);
    }
  });
  // Parents exist, and no layer is its own ancestor.
  layers.forEach((layer, i) => {
    if (!isObject(layer) || !isNumber(layer["parent"])) return;
    if (!indices.has(layer["parent"])) {
      add(
        `$.layers[${i}].parent`,
        `names no layer (there is no layer with ind ${layer["parent"]})`,
      );
      return;
    }
    const seen = new Set<number>([i]);
    let current: unknown = layer;
    while (isObject(current) && isNumber(current["parent"])) {
      const next = indices.get(current["parent"]);
      if (next === undefined) break;
      if (seen.has(next)) {
        add(`$.layers[${i}].parent`, "makes a loop of parents");
        break;
      }
      seen.add(next);
      current = layers[next];
    }
  });
  if (counts.shapes > LIMITS.shapes) add("$.layers", `has more than ${LIMITS.shapes} shapes`);
  if (counts.vertices > LIMITS.vertices)
    add("$.layers", `has more than ${LIMITS.vertices} path vertices`);
  if (counts.keyframes > LIMITS.keyframes)
    add("$.layers", `has more than ${LIMITS.keyframes} keyframes`);
  return problems;
}

type Add = (path: string, message: string) => void;
type Counts = { shapes: number; vertices: number; keyframes: number };

/** A property: { a: 0, k: value } or { a: 1, k: [keyframes] }. */
function checkProperty(
  prop: unknown,
  at: string,
  add: Add,
  counts: Counts,
  valueOk: (v: unknown) => boolean,
  what: string,
): void {
  if (!isObject(prop) || !("k" in prop)) {
    add(at, `must be a property: { "a": 0, "k": ${what} } or keyframed`);
    return;
  }
  const k = prop["k"];
  const animated =
    prop["a"] === 1 || (Array.isArray(k) && k.length > 0 && isObject(k[0]) && "t" in k[0]);
  if (!animated) {
    if (!valueOk(k)) add(`${at}.k`, `must be ${what}`);
    return;
  }
  if (!Array.isArray(k) || k.length === 0) {
    add(`${at}.k`, "must be a list of keyframes");
    return;
  }
  counts.keyframes += k.length;
  let previous = -Infinity;
  k.forEach((key, i) => {
    const kat = `${at}.k[${i}]`;
    if (!isObject(key) || !isNumber(key["t"])) {
      add(kat, "must be a keyframe with a time t");
      return;
    }
    if (key["t"] < previous) add(`${kat}.t`, "must not come before the keyframe before it");
    previous = key["t"];
    const s = key["s"];
    const last = i === k.length - 1;
    if (s === undefined && !last) add(`${kat}.s`, "is required");
    // Values are lists (one per dimension); a shape's is a list holding one shape.
    if (s !== undefined && !valueOk(s) && !(Array.isArray(s) && valueOk(s[0])))
      add(`${kat}.s`, `must be ${what}`);
    for (const side of ["i", "o"] as const) {
      const handle = key[side];
      if (handle === undefined) continue;
      if (!isObject(handle) || !easingNumber(handle["x"]) || !easingNumber(handle["y"]))
        add(`${kat}.${side}`, "must be an easing handle { x, y }");
    }
  });
}

const easingNumber = (v: unknown) => isNumber(v) || isNumbers(v);

const vector = (v: unknown) => isNumbers(v, 1);
const scalar = (v: unknown) => isNumber(v) || isNumbers(v, 1);
const colour = (v: unknown) => isNumbers(v, 3) && v.every((c) => c >= 0 && c <= 1.0001);

function isShapeValue(v: unknown): boolean {
  if (!isObject(v)) return false;
  const { i, o } = v;
  const points = v["v"];
  if (!Array.isArray(points) || !Array.isArray(i) || !Array.isArray(o)) return false;
  if (i.length !== points.length || o.length !== points.length) return false;
  return [points, i, o].every((list) => list.every((p: unknown) => isNumbers(p, 2)));
}

function checkTransform(ks: unknown, at: string, add: Add, counts: Counts): void {
  if (ks === undefined) return;
  if (!isObject(ks)) {
    add(at, "must be a transform");
    return;
  }
  for (const key of ["a", "s"] as const)
    if (ks[key] !== undefined)
      checkProperty(ks[key], `${at}.${key}`, add, counts, vector, "a list of numbers");
  const p = ks["p"];
  if (isObject(p) && p["s"] === true) {
    for (const axis of ["x", "y"] as const)
      checkProperty(p[axis], `${at}.p.${axis}`, add, counts, scalar, "a number");
  } else if (p !== undefined) checkProperty(p, `${at}.p`, add, counts, vector, "a list of numbers");
  for (const key of ["r", "o"] as const)
    if (ks[key] !== undefined)
      checkProperty(ks[key], `${at}.${key}`, add, counts, scalar, "a number");
  for (const key of ["rx", "ry", "or"] as const)
    if (ks[key] !== undefined) add(`${at}.${key}`, "turns in 3D, which is not supported");
  for (const key of ["sk", "sa"] as const) {
    const v = ks[key];
    if (v === undefined) continue;
    const zero =
      isObject(v) && (v["k"] === 0 || (isNumbers(v["k"]) && v["k"].every((n) => n === 0)));
    if (!zero) add(`${at}.${key}`, "skews, which is not supported");
  }
}

function checkShapes(shapes: unknown[], at: string, add: Add, counts: Counts): void {
  shapes.forEach((shape, i) => {
    const sat = `${at}[${i}]`;
    counts.shapes++;
    if (!isObject(shape)) {
      add(sat, "must be a shape object");
      return;
    }
    const ty = shape["ty"];
    switch (ty) {
      case "gr":
        if (!Array.isArray(shape["it"])) add(`${sat}.it`, "must be a list of shapes");
        else checkShapes(shape["it"], `${sat}.it`, add, counts);
        return;
      case "tr":
        checkTransform(shape, sat, add, counts);
        return;
      case "rc":
        checkProperty(shape["p"], `${sat}.p`, add, counts, vector, "a list of numbers");
        checkProperty(shape["s"], `${sat}.s`, add, counts, vector, "a list of numbers");
        if (shape["r"] !== undefined)
          checkProperty(shape["r"], `${sat}.r`, add, counts, scalar, "a number");
        return;
      case "el":
        checkProperty(shape["p"], `${sat}.p`, add, counts, vector, "a list of numbers");
        checkProperty(shape["s"], `${sat}.s`, add, counts, vector, "a list of numbers");
        return;
      case "sh": {
        checkProperty(shape["ks"], `${sat}.ks`, add, counts, isShapeValue, "a path { i, o, v, c }");
        const k = isObject(shape["ks"]) ? shape["ks"]["k"] : undefined;
        if (isShapeValue(k)) counts.vertices += ((k as Json)["v"] as unknown[]).length;
        return;
      }
      case "fl":
        checkProperty(
          shape["c"],
          `${sat}.c`,
          add,
          counts,
          colour,
          "a colour [r, g, b] from 0 to 1",
        );
        checkProperty(shape["o"], `${sat}.o`, add, counts, scalar, "a number");
        return;
      case "st":
        checkProperty(
          shape["c"],
          `${sat}.c`,
          add,
          counts,
          colour,
          "a colour [r, g, b] from 0 to 1",
        );
        checkProperty(shape["o"], `${sat}.o`, add, counts, scalar, "a number");
        checkProperty(shape["w"], `${sat}.w`, add, counts, scalar, "a number");
        if (Array.isArray(shape["d"]) && shape["d"].length > 0)
          add(`${sat}.d`, "is a dashed stroke, which is not supported");
        return;
      default: {
        const name = typeof ty === "string" ? SHAPE_NAMES[ty] : undefined;
        add(
          `${sat}.ty`,
          name
            ? `uses ${name} ("${String(ty)}"), which are not supported`
            : `is a shape type that is not supported (${JSON.stringify(ty)})`,
        );
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Evaluating

interface Keyframe {
  t: number;
  s?: unknown;
  e?: unknown;
  h?: number;
  i?: { x: number | number[]; y: number | number[] };
  o?: { x: number | number[]; y: number | number[] };
}

const first = (v: number | number[] | undefined, fallback: number) =>
  Array.isArray(v) ? (v[0] ?? fallback) : (v ?? fallback);

type Value = number[] | ShapeValue;
interface ShapeValue {
  i: number[][];
  o: number[][];
  v: number[][];
  c: boolean;
}

/** A keyframe's value: lists stay lists, a shape is the first of its list. */
function unwrap(s: unknown, shape: boolean): Value {
  if (shape) return (Array.isArray(s) ? s[0] : s) as ShapeValue;
  return (typeof s === "number" ? [s] : s) as number[];
}

function lerp(a: Value, b: Value, p: number): Value {
  if (Array.isArray(a)) {
    const bb = b as number[];
    return a.map((v, i) => v + ((bb[i] ?? v) - v) * p);
  }
  const sb = b as ShapeValue;
  if (sb.v.length !== a.v.length) return p < 1 ? a : sb;
  const mixList = (x: number[][], y: number[][]) =>
    x.map((pt, i) => pt.map((v, j) => v + ((y[i]?.[j] ?? v) - v) * p));
  return { c: a.c, v: mixList(a.v, sb.v), i: mixList(a.i, sb.i), o: mixList(a.o, sb.o) };
}

/** A property's value at `frame`. */
function valueAt(prop: unknown, frame: number, shape = false): Value {
  const p = prop as { a?: number; k: unknown };
  const k = p.k;
  const animated =
    p.a === 1 || (Array.isArray(k) && k.length > 0 && isObject(k[0]) && "t" in (k[0] as Json));
  if (!animated) return unwrap(k, shape);
  const keys = k as Keyframe[];
  const head = keys[0] as Keyframe;
  if (frame <= head.t) return unwrap(head.s, shape);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i] as Keyframe;
    const b = keys[i + 1] as Keyframe;
    if (frame >= b.t) continue;
    const from = unwrap(a.s, shape);
    if (a.h === 1) return from;
    const to = unwrap(a.e ?? b.s ?? a.s, shape);
    const span = b.t - a.t;
    const x = span > 0 ? (frame - a.t) / span : 1;
    const y = cubicEase(first(a.o?.x, 0), first(a.o?.y, 0), first(a.i?.x, 1), first(a.i?.y, 1), x);
    return lerp(from, to, y);
  }
  const last = keys[keys.length - 1] as Keyframe;
  const before = keys[keys.length - 2];
  return unwrap(last.s ?? before?.e ?? before?.s, shape);
}

const num = (prop: unknown, frame: number, fallback: number): number =>
  prop === undefined ? fallback : ((valueAt(prop, frame) as number[])[0] ?? fallback);
const vec = (prop: unknown, frame: number, fallback: [number, number]): [number, number] => {
  if (prop === undefined) return fallback;
  const v = valueAt(prop, frame) as number[];
  return [v[0] ?? fallback[0], v[1] ?? fallback[1]];
};

/** A transform's matrix and opacity (0..1) at `frame`. */
function transformAt(ks: Json | undefined, frame: number): { matrix: Matrix; opacity: number } {
  if (!ks) return { matrix: IDENTITY, opacity: 1 };
  const [ax, ay] = vec(ks["a"], frame, [0, 0]);
  const p = ks["p"];
  const [px, py] =
    isObject(p) && p["s"] === true
      ? [num(p["x"], frame, 0), num(p["y"], frame, 0)]
      : vec(p, frame, [0, 0]);
  const [sx, sy] = vec(ks["s"], frame, [100, 100]);
  const r = (num(ks["r"] ?? ks["rz"], frame, 0) * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // translate(p) · rotate(r) · scale(s) · translate(-a)
  const a = (cos * sx) / 100;
  const b = (sin * sx) / 100;
  const c = (-sin * sy) / 100 + 0; // never -0
  const d = (cos * sy) / 100;
  const matrix: Matrix = [a, b, c, d, px - a * ax - c * ay, py - b * ax - d * ay];
  return { matrix, opacity: Math.min(1, Math.max(0, num(ks["o"], frame, 100) / 100)) };
}

const KAPPA = 0.5522847498307936;

function rectPath(shape: Json, frame: number): PathCommands {
  const [cx, cy] = vec(shape["p"], frame, [0, 0]);
  const [w, h] = vec(shape["s"], frame, [0, 0]);
  const r = Math.max(0, Math.min(num(shape["r"], frame, 0), w / 2, h / 2));
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  const x1 = cx + w / 2;
  const y1 = cy + h / 2;
  if (r <= 0)
    return [
      0,
      x0,
      y0,
      1,
      x0,
      y0,
      x1,
      y0,
      x1,
      y0,
      1,
      x1,
      y0,
      x1,
      y1,
      x1,
      y1,
      1,
      x1,
      y1,
      x0,
      y1,
      x0,
      y1,
      1,
      x0,
      y1,
      x0,
      y0,
      x0,
      y0,
      2,
    ];
  const k = r * (1 - KAPPA);
  const line = (x: number, y: number, tx: number, ty: number) => [1, x, y, tx, ty, tx, ty];
  return [
    0,
    x0 + r,
    y0,
    ...line(x0 + r, y0, x1 - r, y0),
    1,
    x1 - k,
    y0,
    x1,
    y0 + k,
    x1,
    y0 + r,
    ...line(x1, y0 + r, x1, y1 - r),
    1,
    x1,
    y1 - k,
    x1 - k,
    y1,
    x1 - r,
    y1,
    ...line(x1 - r, y1, x0 + r, y1),
    1,
    x0 + k,
    y1,
    x0,
    y1 - k,
    x0,
    y1 - r,
    ...line(x0, y1 - r, x0, y0 + r),
    1,
    x0,
    y0 + k,
    x0 + k,
    y0,
    x0 + r,
    y0,
    2,
  ];
}

function ellipsePath(shape: Json, frame: number): PathCommands {
  const [cx, cy] = vec(shape["p"], frame, [0, 0]);
  const [w, h] = vec(shape["s"], frame, [0, 0]);
  const rx = w / 2;
  const ry = h / 2;
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    0,
    cx,
    cy - ry,
    1,
    cx + kx,
    cy - ry,
    cx + rx,
    cy - ky,
    cx + rx,
    cy,
    1,
    cx + rx,
    cy + ky,
    cx + kx,
    cy + ry,
    cx,
    cy + ry,
    1,
    cx - kx,
    cy + ry,
    cx - rx,
    cy + ky,
    cx - rx,
    cy,
    1,
    cx - rx,
    cy - ky,
    cx - kx,
    cy - ry,
    cx,
    cy - ry,
    2,
  ];
}

function bezierPath(shape: Json, frame: number): PathCommands {
  const s = valueAt(shape["ks"], frame, true) as ShapeValue;
  const n = s.v.length;
  if (n === 0) return [];
  const out: PathCommands = [0, s.v[0]?.[0] ?? 0, s.v[0]?.[1] ?? 0];
  const segment = (from: number, to: number) => {
    const a = s.v[from] as number[];
    const b = s.v[to] as number[];
    const o = s.o[from] as number[];
    const i = s.i[to] as number[];
    const [ax = 0, ay = 0] = a;
    const [bx = 0, by = 0] = b;
    const [ox = 0, oy = 0] = o;
    const [ix = 0, iy = 0] = i;
    out.push(1, ax + ox, ay + oy, bx + ix, by + iy, bx, by);
  };
  for (let k = 0; k < n - 1; k++) segment(k, k + 1);
  if (s.c) {
    segment(n - 1, 0);
    out.push(2);
  }
  return out;
}

/** A path with every point mapped by `m` (affine maps keep cubic curves exact). */
function mapPath(path: PathCommands, m: Matrix): PathCommands {
  if (m === IDENTITY) return path;
  const out: PathCommands = [];
  for (let i = 0; i < path.length;) {
    const op = path[i++] as number;
    out.push(op);
    const pairs = op === 0 ? 1 : op === 1 ? 3 : 0;
    for (let p = 0; p < pairs; p++) {
      const [x, y] = apply(m, path[i] as number, path[i + 1] as number);
      out.push(x, y);
      i += 2;
    }
  }
  return out;
}

const CAPS = ["butt", "butt", "round", "square"] as const;
const JOINS = ["miter", "miter", "round", "bevel"] as const;

/** The paths of `items[0..end)` in the group's space (nested groups mapped by their transform). */
function pathsOf(items: readonly unknown[], end: number, frame: number): PathCommands[] {
  const out: PathCommands[] = [];
  for (let i = 0; i < end; i++) {
    const shape = items[i];
    if (!isObject(shape) || shape["hd"] === true) continue;
    switch (shape["ty"]) {
      case "rc":
        out.push(rectPath(shape, frame));
        break;
      case "el":
        out.push(ellipsePath(shape, frame));
        break;
      case "sh":
        out.push(bezierPath(shape, frame));
        break;
      case "gr": {
        const it = (shape["it"] as unknown[]) ?? [];
        const tr = it.find((x) => isObject(x) && x["ty"] === "tr") as Json | undefined;
        const { matrix } = transformAt(tr, frame);
        for (const path of pathsOf(it, it.length, frame)) out.push(mapPath(path, matrix));
        break;
      }
    }
  }
  return out;
}

/**
 * Draws of a group's items, bottom first: a fill or stroke paints every path listed before it in
 * the group (nested groups' too), and items listed first sit on top.
 */
function drawGroup(
  items: readonly unknown[],
  matrix: Matrix,
  opacity: number,
  frame: number,
  out: LottieDraw[],
): void {
  for (let i = items.length - 1; i >= 0; i--) {
    const shape = items[i];
    if (!isObject(shape) || shape["hd"] === true) continue;
    const ty = shape["ty"];
    if (ty === "gr") {
      const it = (shape["it"] as unknown[]) ?? [];
      const tr = it.find((x) => isObject(x) && x["ty"] === "tr") as Json | undefined;
      const own = transformAt(tr, frame);
      drawGroup(it, multiply(matrix, own.matrix), opacity * own.opacity, frame, out);
    } else if (ty === "fl" || ty === "st") {
      const paths = pathsOf(items, i, frame);
      if (paths.length === 0) continue;
      const c = valueAt(shape["c"], frame) as number[];
      const alpha = opacity * Math.min(1, Math.max(0, num(shape["o"], frame, 100) / 100));
      const color: [number, number, number, number] = [
        Math.min(1, Math.max(0, c[0] ?? 0)),
        Math.min(1, Math.max(0, c[1] ?? 0)),
        Math.min(1, Math.max(0, c[2] ?? 0)),
        alpha * Math.min(1, Math.max(0, c[3] ?? 1)),
      ];
      if (ty === "fl")
        out.push({
          paths,
          matrix,
          fill: { color, rule: shape["r"] === 2 ? "evenodd" : "nonzero" },
        });
      else
        out.push({
          paths,
          matrix,
          stroke: {
            color,
            width: Math.max(0, num(shape["w"], frame, 1)),
            cap: CAPS[Number(shape["lc"] ?? 2)] ?? "round",
            join: JOINS[Number(shape["lj"] ?? 2)] ?? "round",
            miterLimit: isNumber(shape["ml"]) ? shape["ml"] : 4,
          },
        });
    }
  }
}

/** A checked Lottie file's frame range and size. */
export interface LottieInfo {
  width: number;
  height: number;
  /** Frames per second, the first frame and the frame after the last. */
  fr: number;
  ip: number;
  op: number;
}

export function lottieInfo(json: unknown): LottieInfo {
  const doc = json as Json;
  return {
    width: doc["w"] as number,
    height: doc["h"] as number,
    fr: doc["fr"] as number,
    ip: doc["ip"] as number,
    op: doc["op"] as number,
  };
}

/**
 * The Lottie frame shown `seconds` into a sticker: from `ip`, looping over [ip, op), or held on
 * the last frame when it does not loop. A pure function of the time.
 */
export function lottieFrameAt(info: LottieInfo, seconds: number, loop: boolean): number {
  const length = info.op - info.ip;
  const frames = Math.max(0, seconds) * info.fr;
  if (loop) return info.ip + (frames % length);
  return info.ip + Math.min(frames, Math.max(0, length - 1));
}

/** The scene of a checked Lottie file (see `lottieProblems`) at a frame of its own timeline. */
export function lottieScene(json: unknown, frame: number): LottieScene {
  const doc = json as Json;
  const layers = (doc["layers"] as Json[]) ?? [];
  const byIndex = new Map<number, Json>();
  for (const layer of layers) if (isNumber(layer["ind"])) byIndex.set(layer["ind"], layer);
  const matrixOf = (layer: Json, depth = 0): Matrix => {
    const start = isNumber(layer["st"]) ? layer["st"] : 0;
    const own = transformAt(layer["ks"] as Json | undefined, frame - start).matrix;
    const parent = isNumber(layer["parent"]) ? byIndex.get(layer["parent"]) : undefined;
    return parent && depth < LIMITS.layers ? multiply(matrixOf(parent, depth + 1), own) : own;
  };
  const draws: LottieDraw[] = [];
  // The first layer is on top: draw from the last.
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i] as Json;
    if (layer["ty"] !== 4 || layer["hd"] === true) continue;
    if (frame < (layer["ip"] as number) || frame >= (layer["op"] as number)) continue;
    const local = frame - (isNumber(layer["st"]) ? layer["st"] : 0);
    const { opacity } = transformAt(layer["ks"] as Json | undefined, local);
    if (opacity <= 0) continue;
    drawGroup((layer["shapes"] as unknown[]) ?? [], matrixOf(layer), opacity, local, draws);
  }
  return { width: doc["w"] as number, height: doc["h"] as number, draws };
}
