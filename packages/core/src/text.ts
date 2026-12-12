// Text (S4.3): pure functions over the `text` component (text-schema.ts). Style runs are kept
// valid through every edit, and a text's style at a time is resolved into spans that cover the
// content, for the renderer. No layout here: the text engine lays text out at render time.
//
// Run rules (`normaliseRuns` restores them; `runsProblem` checks them):
// - offsets are UTF-16 code units, 0 <= start < end <= content length;
// - runs are sorted and do not overlap; gaps show the base style;
// - a run overrides at least one field, and touching runs never have equal styles (they merge).
//
// Keyframes: the component's `keys` are by style path ("style.size", "style.fill.color"). A keyed
// value applies to the whole text: it replaces the base value and any run's override of it.

import { isHexColour, keyToColour, valueAt, type Key } from "./keyframes";
import { getPath, hasPath, pathParts, setPath } from "./paths";
import type {
  CounterGrouping,
  RunStyleValue,
  StylePatchValue,
  TextRunValue,
  TextStyleValue,
} from "./text-schema";

/** The `text` component as stored. */
export interface TextComponent {
  type: "text";
  content: string;
  style: TextStyleValue;
  runs: TextRunValue[];
  boxMode: "auto" | "fixed";
  width: number;
  keys?: Record<string, Key[]>;
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A deep copy of plain data. */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Canonical JSON (sorted object keys), for comparing styles. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

/** True when two styles (or any plain values) are equal, whatever their field order. */
export const sameStyle = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/**
 * `patch` merged over `base`: objects field by field, lists and other values replaced. Neither
 * input changes.
 */
export function mergeStyle<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return clone((patch ?? base) as T);
  const out: Obj = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = isObject(out[key]) && isObject(value) ? mergeStyle(out[key], value) : clone(value);
  }
  return out as T;
}

/** The paths a patch sets: one per leaf, where lists count as leaves ("fill.color", "strokes"). */
export function patchPaths(patch: unknown, prefix = ""): string[] {
  if (!isObject(patch)) return prefix ? [prefix] : [];
  return Object.entries(patch).flatMap(([key, value]) =>
    value === undefined ? [] : patchPaths(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** Removes a path from a style patch, dropping objects it leaves empty. */
function removePath(style: Obj, path: string): void {
  const parts = pathParts(path);
  const walk = (node: Obj, i: number): void => {
    const part = parts[i] as string;
    if (!(part in node)) return;
    if (i === parts.length - 1) {
      Reflect.deleteProperty(node, part);
      return;
    }
    const child = node[part];
    if (!isObject(child)) {
      // A list or value overrides everything under it: the path goes with it.
      Reflect.deleteProperty(node, part);
      return;
    }
    walk(child, i + 1);
    if (Object.keys(child).length === 0) Reflect.deleteProperty(node, part);
  };
  walk(style, 0);
}

/** A style patch without empty objects (and so `{}` when it overrides nothing). */
function prune(style: Obj): Obj {
  const out: Obj = {};
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined) continue;
    if (isObject(value)) {
      const inner = prune(value);
      if (Object.keys(inner).length > 0) out[key] = inner;
    } else out[key] = value;
  }
  return out;
}

// --- runs ---

/** What is wrong with a text's runs, or null when they keep the run rules. */
export function runsProblem(content: string, runs: readonly TextRunValue[]): string | null {
  let previous: TextRunValue | undefined;
  for (const [i, run] of runs.entries()) {
    if (run.start >= run.end) return `runs[${i}] is empty`;
    if (run.end > content.length) return `runs[${i}] ends past the content`;
    if (Object.keys(prune(run.style as Obj)).length === 0) return `runs[${i}] changes nothing`;
    if (previous) {
      if (run.start < previous.end) return `runs[${i}] overlaps the run before it`;
      if (run.start === previous.end && sameStyle(run.style, previous.style))
        return `runs[${i}] has the same style as the run it touches`;
    }
    previous = run;
  }
  return null;
}

/**
 * Runs made valid: clamped to the content, empty ones and ones that change nothing dropped, sorted
 * (a later run wins where two overlap), touching runs with equal styles merged.
 */
export function normaliseRuns(content: string, runs: readonly TextRunValue[]): TextRunValue[] {
  const length = content.length;
  const owners = ownersOf(length, runs);
  return runsFromOwners(
    owners,
    runs.map((r) => r.style),
  );
}

/** For each code unit, the index of the run that styles it (the last one listed), or -1. */
function ownersOf(length: number, runs: readonly TextRunValue[]): number[] {
  const owners = new Array<number>(length).fill(-1);
  runs.forEach((run, i) => {
    for (let c = Math.max(0, run.start); c < Math.min(length, run.end); c++) owners[c] = i;
  });
  return owners;
}

/** Runs from a style index per code unit (-1 is the base style). */
function runsFromOwners(
  owners: readonly number[],
  styles: readonly RunStyleValue[],
): TextRunValue[] {
  const pruned = styles.map((s) => prune(clone(s) as Obj) as RunStyleValue);
  const keys = pruned.map((s) => (Object.keys(s).length === 0 ? null : canonical(s)));
  const out: TextRunValue[] = [];
  let i = 0;
  while (i < owners.length) {
    const owner = owners[i] as number;
    const key = owner < 0 ? null : (keys[owner] ?? null);
    let j = i + 1;
    while (j < owners.length) {
      const next = owners[j] as number;
      const nextKey = next < 0 ? null : (keys[next] ?? null);
      if (nextKey !== key) break;
      j++;
    }
    if (key !== null) out.push({ start: i, end: j, style: clone(pruned[owner] as RunStyleValue) });
    i = j;
  }
  return out;
}

/** An edit of a text's content: `remove` code units from `start`, then `insert` there. */
export interface TextEdit {
  start: number;
  remove: number;
  insert: string;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** True when offset `at` falls between the two halves of a surrogate pair. */
export function splitsPair(text: string, at: number): boolean {
  return (
    at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at))
  );
}

/**
 * The one edit that turns `from` into `to`: the common start and end are kept, never splitting a
 * surrogate pair.
 */
export function diffText(from: string, to: string): TextEdit {
  let prefix = 0;
  const max = Math.min(from.length, to.length);
  while (prefix < max && from.charCodeAt(prefix) === to.charCodeAt(prefix)) prefix++;
  if (splitsPair(from, prefix) || splitsPair(to, prefix)) prefix--;
  let suffix = 0;
  const room = max - prefix;
  while (
    suffix < room &&
    from.charCodeAt(from.length - 1 - suffix) === to.charCodeAt(to.length - 1 - suffix)
  )
    suffix++;
  if (splitsPair(from, from.length - suffix) || splitsPair(to, to.length - suffix)) suffix--;
  return {
    start: prefix,
    remove: from.length - prefix - suffix,
    insert: to.slice(prefix, to.length - suffix),
  };
}

/**
 * The runs after an edit of the content. Text that is kept keeps its style. Inserted text takes
 * the style of the first code unit it replaces; with nothing replaced, of the one before it (typing
 * goes on in the style before the caret); at the very start, of the one after it.
 */
export function editRuns(
  content: string,
  runs: readonly TextRunValue[],
  edit: TextEdit,
): TextRunValue[] {
  const owners = ownersOf(content.length, runs);
  const end = edit.start + edit.remove;
  const from =
    edit.remove > 0
      ? owners[edit.start]
      : edit.start > 0
        ? owners[edit.start - 1]
        : owners[edit.start];
  const inserted = new Array<number>(edit.insert.length).fill(from ?? -1);
  const next = [...owners.slice(0, edit.start), ...inserted, ...owners.slice(end)];
  return runsFromOwners(
    next,
    runs.map((r) => r.style),
  );
}

/** The content after an edit. */
export const applyEdit = (content: string, edit: TextEdit) =>
  content.slice(0, edit.start) + edit.insert + content.slice(edit.start + edit.remove);

/**
 * Runs after styling [start, end) with `patch` (merged into what each part already overrides)
 * after taking `clear` paths out of the overrides there. Outside the range nothing changes.
 */
export function styleRange(
  content: string,
  runs: readonly TextRunValue[],
  start: number,
  end: number,
  patch: RunStyleValue,
  clear: readonly string[] = [],
): TextRunValue[] {
  const from = Math.max(0, Math.min(start, content.length));
  const to = Math.max(from, Math.min(end, content.length));
  const owners = ownersOf(content.length, runs);
  const styles: RunStyleValue[] = runs.map((r) => r.style);
  // Every style used inside the range gets a patched copy (the base style's copy is the patch).
  const patched = new Map<number, number>();
  for (let c = from; c < to; c++) {
    const owner = owners[c] as number;
    let made = patched.get(owner);
    if (made === undefined) {
      const own = owner < 0 ? {} : (clone(styles[owner]) as Obj);
      for (const path of clear) removePath(own, path);
      styles.push(mergeStyle(own, patch) as RunStyleValue);
      made = styles.length - 1;
      patched.set(owner, made);
    }
    owners[c] = made;
  }
  return runsFromOwners(owners, styles);
}

/**
 * The text after setting `patch` on the whole of it: the base style takes each value, and the
 * runs stop overriding what the patch sets (and every `clear` path), so the whole text shows it.
 */
export function styleWhole(
  text: Pick<TextComponent, "content" | "style" | "runs">,
  patch: StylePatchValue,
  clear: readonly string[] = [],
): { style: TextStyleValue; runs: TextRunValue[] } {
  const style = mergeStyle(text.style, patch);
  const taken = [...patchPaths(patch), ...clear];
  const runs = text.runs.map((run) => {
    const own = clone(run.style) as Obj;
    for (const path of taken) removePath(own, path);
    return { ...run, style: own as RunStyleValue };
  });
  return { style, runs: normaliseRuns(text.content, runs) };
}

// --- keyed style ---

/** True when a value can be keyed: a number, a list of numbers or a colour. */
export function isAnimatable(value: unknown): boolean {
  return (
    typeof value === "number" ||
    isHexColour(value) ||
    (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "number"))
  );
}

/** What is wrong with a text's keys, or null: each must name a style value that can be keyed. */
export function keysProblem(text: Pick<TextComponent, "keys" | "style">): string | null {
  for (const path of Object.keys(text.keys ?? {})) {
    if (!path.startsWith("style."))
      return `keys.${path} is not a style property (keys go under "style.")`;
    if (!hasPath(text, path)) return `keys.${path} names no style property`;
    if (!isAnimatable(getPath(text, path))) return `keys.${path} cannot be animated`;
  }
  return null;
}

// Style fields that keys must not take out of their range (a key's curve may overshoot).
const LIMITS: Record<string, [number, number]> = {
  size: [0, 4000],
  weight: [1, 1000],
  width: [0, 4000],
  blur: [0, 4000],
  radius: [0, 4000],
  padding: [0, 4000],
  strength: [0, 1],
  lineSpacing: [0.25, 8],
  letterSpacing: [-1, 4],
  at: [0, 1],
};

/** A counter's settings besides its value. */
export interface CounterFormat {
  decimals: number;
  prefix: string;
  suffix: string;
  grouping: CounterGrouping;
}

/** A counter's words for a value: "$12,345.60". Never "-0". */
export function counterText(value: number, format: CounterFormat): string {
  const fixed = Math.abs(value).toFixed(format.decimals);
  const [whole = "0", fraction] = fixed.split(".");
  const mark = { none: "", comma: ",", period: ".", space: "\u00a0" }[format.grouping];
  const digits = mark ? whole.replace(/\B(?=(\d{3})+$)/g, mark) : whole;
  const point = format.grouping === "period" ? "," : ".";
  const sign = value < 0 && Number(fixed) !== 0 ? "-" : "";
  return `${format.prefix}${sign}${digits}${fraction === undefined ? "" : point + fraction}${format.suffix}`;
}

/** The keyed style values at clip time `t`, by path relative to the style ("size", "fill.color"). */
export function keyedStyle(
  text: Pick<TextComponent, "keys" | "style">,
  t: number,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [path, keys] of Object.entries(text.keys ?? {})) {
    if (!path.startsWith("style.") || keys.length === 0) continue;
    const inner = path.slice("style.".length);
    const stored = getPath(text.style, inner);
    const value = valueAt(keys, t);
    if (isHexColour(stored)) {
      out.set(inner, keyToColour(Array.isArray(value) ? value : [value]));
      continue;
    }
    const limit = LIMITS[pathParts(path).find((p) => Object.hasOwn(LIMITS, p)) ?? ""];
    const fix = (v: number) => {
      const finite = Number.isFinite(v) ? v : 0;
      return limit ? Math.min(limit[1], Math.max(limit[0], finite)) : finite;
    };
    out.set(inner, Array.isArray(value) ? value.map(fix) : fix(value));
  }
  return out;
}

/** A style with keyed values written in; paths that lead nowhere in it are skipped. */
function withKeyed<T>(style: T, keyed: ReadonlyMap<string, unknown>): T {
  if (keyed.size === 0) return style;
  const out = clone(style);
  for (const [path, value] of keyed) setPath(out, path, clone(value));
  return out;
}

/** The text's own style (outside any run) at clip time `t`, keyed values applied. */
export function baseStyleAt(
  text: Pick<TextComponent, "style" | "keys">,
  t: number,
): TextStyleValue {
  return withKeyed(text.style, keyedStyle(text, t));
}

/** A stretch of the content in one resolved style. */
export interface TextSpan {
  start: number;
  end: number;
  style: TextStyleValue;
}

/**
 * The style of every part of the content at clip time `t`: spans in order, covering the whole
 * content (none for an empty text). Keyed values win over run overrides.
 */
export function resolveSpans(
  text: Pick<TextComponent, "content" | "style" | "runs" | "keys">,
  t: number,
): TextSpan[] {
  const keyed = keyedStyle(text, t);
  const base = withKeyed(text.style, keyed);
  const spans: TextSpan[] = [];
  let at = 0;
  const push = (start: number, end: number, style: TextStyleValue) => {
    if (end > start) spans.push({ start, end, style });
  };
  for (const run of text.runs) {
    push(at, run.start, base);
    push(run.start, run.end, withKeyed(mergeStyle(base, run.style), keyed));
    at = run.end;
  }
  push(at, text.content.length, base);
  return spans;
}

/**
 * What the project schema cannot say about a `text` or `textAnimation` component on a clip of a
 * track of `trackKind`: they belong to text tracks, runs keep the run rules, keys name style
 * values that can be keyed. Paths are relative to the component.
 */
export function textComponentProblems(
  component: unknown,
  trackKind: string,
): { path: (string | number)[]; message: string }[] {
  const c = component as Partial<TextComponent> & { type: string };
  const problems: { path: (string | number)[]; message: string }[] = [];
  if (trackKind !== "text")
    problems.push({ path: ["type"], message: `is a ${c.type} component: it goes on a text clip` });
  if (c.type !== "text") return problems;
  const runs = runsProblem(c.content ?? "", c.runs ?? []);
  if (runs) problems.push({ path: ["runs"], message: runs });
  if (c.style) {
    const keys = keysProblem({ style: c.style, ...(c.keys ? { keys: c.keys } : {}) });
    if (keys) problems.push({ path: ["keys"], message: keys });
  }
  return problems;
}
