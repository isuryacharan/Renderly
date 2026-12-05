// Re-aligning word timings after a text edit (S4.6). Editing a caption's text never throws its
// timing away: the old words are aligned to the new ones by edit distance over words, then
// - a word kept or changed in place keeps its time (and its emphasis);
// - inserted words share the time of their neighbour (the word before them, or after them at the
//   start), split in proportion to their characters;
// - deleted words give their time to the words either side (each takes half of it, or all of it
//   when there is only one);
// - where words were both deleted and inserted, the new ones share the deleted ones' time.
// Every resulting time lies inside the edited words' span, in order, never overlapping.

import { withBreak, type CaptionWordValue } from "./captions";

export interface Token {
  text: string;
  /** Starts a new line (after a "\n" in the edited text). */
  line: boolean;
}

/** The words of an edited text: lines split at "\n", words at white space. */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const line of text.split(/\r\n|\r|\n/u)) {
    let first = true;
    for (const word of line.split(/\s+/u)) {
      if (!word) continue;
      out.push({ text: word, line: first && out.length > 0 });
      first = false;
    }
  }
  return out;
}

const PUNCTUATION = /[\p{P}\p{S}]/gu;

/** How words compare when aligning: case and punctuation do not count. */
function normal(text: string): string {
  const bare = text.toLocaleLowerCase().replace(PUNCTUATION, "");
  return bare || text;
}

type Op =
  | { kind: "keep"; old: number; token: number }
  | { kind: "del"; old: number }
  | { kind: "ins"; token: number };

/** The cheapest edit script from `a` to `b` (substitution, insertion, deletion each cost 1). */
function align(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const cost = new Uint32Array((n + 1) * width);
  for (let i = 0; i <= n; i++) cost[i * width] = i;
  for (let j = 0; j <= m; j++) cost[j] = j;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const sub = (cost[(i - 1) * width + j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const del = (cost[(i - 1) * width + j] ?? 0) + 1;
      const ins = (cost[i * width + j - 1] ?? 0) + 1;
      cost[i * width + j] = Math.min(sub, del, ins);
    }
  const ops: Op[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const here = cost[i * width + j] ?? 0;
    if (
      i > 0 &&
      j > 0 &&
      here === (cost[(i - 1) * width + j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
    ) {
      ops.push({ kind: "keep", old: --i, token: --j });
    } else if (i > 0 && here === (cost[(i - 1) * width + j] ?? 0) + 1)
      ops.push({ kind: "del", old: --i });
    else ops.push({ kind: "ins", token: --j });
  }
  return ops.reverse();
}

/** Splits [from, to] into consecutive parts in proportion to `weights` (whole flicks, in order). */
function share(from: number, to: number, weights: readonly number[]): [number, number][] {
  const total = weights.reduce((sum, w) => sum + w, 0) || 1;
  const out: [number, number][] = [];
  let sum = 0;
  let start = from;
  for (const weight of weights) {
    sum += weight;
    const end = from + Math.round(((to - from) * sum) / total);
    out.push([start, end]);
    start = end;
  }
  return out;
}

/** The item at `i`, which the caller knows is there. */
function at<T>(list: ArrayLike<T>, i: number): T {
  const item = list[i];
  if (item === undefined) throw new RangeError(`No item ${i}`);
  return item;
}

const weight = (text: string) => Math.max(1, [...text].length);

/**
 * `old` (non-empty, in order) re-timed to the words of `text`. The first new word gets `firstBr`
 * (the break the old first word had); words after a "\n" start a line. Empty text gives [].
 */
export function realign(
  old: readonly CaptionWordValue[],
  text: string,
  firstBr: CaptionWordValue["br"] = old[0]?.br,
): CaptionWordValue[] {
  const tokens = tokenize(text);
  if (tokens.length === 0) return [];
  if (old.length === 0) throw new RangeError("Nothing to align to: no words had a time");
  const ops = align(
    old.map((w) => normal(w.text)),
    tokens.map((t) => normal(t.text)),
  );
  // New words, with times where they were kept; the rest are filled in below.
  const made: { start: number; end: number; emphasis?: true; anchored: boolean }[] = tokens.map(
    () => ({ start: 0, end: 0, anchored: false }),
  );
  for (const op of ops)
    if (op.kind === "keep") {
      const word = at(old, op.old);
      made[op.token] = {
        start: word.start,
        end: word.end,
        anchored: true,
        ...(word.emphasis ? { emphasis: true as const } : {}),
      };
    }

  // Segments between kept words: the words deleted and inserted there.
  type Segment = { before: number; after: number; dels: number[]; ins: number[] };
  const segments: Segment[] = [];
  let current: Segment = { before: -1, after: -1, dels: [], ins: [] };
  for (const op of ops) {
    if (op.kind === "keep") {
      current.after = op.token;
      segments.push(current);
      current = { before: op.token, after: -1, dels: [], ins: [] };
    } else if (op.kind === "del") current.dels.push(op.old);
    else current.ins.push(op.token);
  }
  segments.push(current);

  for (const { before, after, dels, ins } of segments) {
    const prev = before >= 0 ? made[before] : undefined;
    const next = after >= 0 ? made[after] : undefined;
    if (ins.length > 0 && dels.length > 0) {
      // Replaced words take the time of the ones they replace.
      const parts = share(
        at(old, at(dels, 0)).start,
        at(old, at(dels, dels.length - 1)).end,
        ins.map((t) => weight(at(tokens, t).text)),
      );
      ins.forEach((t, k) =>
        Object.assign(at(made, t), { start: at(parts, k)[0], end: at(parts, k)[1] }),
      );
    } else if (ins.length > 0) {
      // Inserted words share their neighbour's time, by characters.
      const neighbour = prev ?? next;
      if (!neighbour) continue;
      const neighbourIndex = prev ? before : after;
      const order = prev ? [neighbourIndex, ...ins] : [...ins, neighbourIndex];
      const parts = share(
        neighbour.start,
        neighbour.end,
        order.map((t) => weight(at(tokens, t).text)),
      );
      order.forEach((t, k) =>
        Object.assign(at(made, t), { start: at(parts, k)[0], end: at(parts, k)[1] }),
      );
    } else if (dels.length > 0) {
      // Deleted words give their time to the words either side.
      const from = at(old, at(dels, 0)).start;
      const to = at(old, at(dels, dels.length - 1)).end;
      const middle = Math.round((from + to) / 2);
      if (prev && next) {
        prev.end = Math.max(prev.end, middle);
        next.start = Math.min(next.start, middle);
      } else if (prev) prev.end = Math.max(prev.end, to);
      else if (next) next.start = Math.min(next.start, from);
    }
  }
  // Every new word is either kept or filled in; with no kept word at all (cannot happen when both
  // lists have words: substitution is cheaper than a deletion plus an insertion) share the span.
  if (!made.some((w) => w.anchored)) {
    const parts = share(
      at(old, 0).start,
      Math.max(...old.map((w) => w.end)),
      tokens.map((t) => weight(t.text)),
    );
    parts.forEach(([start, end], k) => Object.assign(at(made, k), { start, end }));
  }

  return tokens.map((token, k) => {
    const time = at(made, k);
    const br = k === 0 ? firstBr : token.line ? "line" : undefined;
    return {
      start: time.start,
      end: time.end,
      text: token.text,
      ...(time.emphasis ? { emphasis: true as const } : {}),
      ...(br ? { br } : {}),
    };
  });
}

/**
 * `words` with [from, to) replaced by `text`, re-aligned. An empty text removes them. The first
 * word of the list never carries a break.
 */
export function replaceWords(
  words: readonly CaptionWordValue[],
  from: number,
  to: number,
  text: string,
): CaptionWordValue[] {
  const old = words.slice(from, to);
  const made = old.length > 0 ? realign(old, text, old[0]?.br) : [];
  const out = [...words.slice(0, from), ...made, ...words.slice(to)];
  const first = out[0];
  if (first?.br) out[0] = withBreak(first, undefined);
  return out;
}

/** A find-and-replace pattern; null when `find` is empty. */
export function searchPattern(
  find: string,
  options: { matchCase?: boolean; wholeWords?: boolean } = {},
): RegExp | null {
  if (!find) return null;
  const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = options.wholeWords
    ? `(?<![\\p{L}\\p{N}\\p{M}_])${escaped}(?![\\p{L}\\p{N}\\p{M}_])`
    : escaped;
  return new RegExp(body, `gu${options.matchCase ? "" : "i"}`);
}
