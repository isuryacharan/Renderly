// Text animators (S4.5): per-glyph transforms and colours as a pure function of time. The core
// does no layout: the text engine gives the glyphs (`TextUnits`) at render time, and this turns
// them, with the clip's animation slots at a clip time, into one `GlyphState` per glyph. Same
// inputs, same outputs: nothing is kept between calls, so frame N evaluated cold equals frame N
// after frames 0..N-1 (AGENTS rule 4).
//
// Order of units: logical (reading) order. A glyph's `character` is the index of its grapheme
// cluster in the content, `word` of its word, `line` of its line from the top. So "forward" runs
// in the order the text is read: right to left on screen in a right-to-left script, and line by
// line from the top in a paragraph.
//
// How an animator runs (text-schema.ts `Animator`): over the slot's progress p (0..1), the
// animator's own stretch is q = (p - start) / (end - start). With N units, each unit's window is
// w = 1 - spread × (1 - 1/N) long and starts at x × (1 - w), where x (0..1) is the unit's place
// in the order: i/(N-1) forward, the reverse backward, the distance from the middle (scaled to
// 0..1) for "center" and its reverse for "edges", a seeded shuffle for "random". A unit's
// progress is u = (q - its start) / w, clamped to 0..1 in an in or out slot; in a loop the
// window repeats every cycle (u runs 0..1 inside it and stays 1 outside, so a loop's keys
// should end where they start). The properties' keys are evaluated at u.

import { curveProgress, keyToColour, colourToKey, isHexColour, NAMED_EASINGS } from "./keyframes";
import type { CaptionAnimatorValue, CaptionPlacementValue } from "./caption-style";
import type {
  AnimatorEaseValue,
  AnimatorValue,
  TextAnimationSlot,
  TextAnimationUseValue,
} from "./text-schema";

/** One glyph as the text engine laid it out (layout pixels, y down). */
export interface GlyphUnit {
  /** Index of the glyph's grapheme cluster in the content, in logical order. */
  character: number;
  /** Index of its word in logical order (spaces may take the word before them). */
  word: number;
  /** Index of its line, from the top. */
  line: number;
  /** Its box: left, top, width and height in layout pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Its font size in layout pixels: what an animator's em are of. */
  size: number;
  /**
   * The UTF-16 offset of its cluster in the content, when the layout gives it: caption animators
   * (S4.8) find a glyph's caption word by it.
   */
  offset?: number;
}

/** The glyphs of a laid-out text and how many units of each kind it has. */
export interface TextUnits {
  glyphs: readonly GlyphUnit[];
  characters: number;
  words: number;
  lines: number;
}

/** A 2D affine transform [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [number, number, number, number, number, number];

/** How one glyph is drawn at the time asked. */
export interface GlyphState {
  /** Maps the glyph's laid-out position to where it is drawn (layout pixels). */
  matrix: Matrix;
  /** Multiplies the glyph's opacity. */
  opacity: number;
  /**
   * Colours to mix the glyph's fill, strokes and shadow toward, as "#rrggbbaa" where the alpha is
   * how far (null: unchanged).
   */
  fill: string | null;
  stroke: string | null;
  shadow: string | null;
  /** A box behind the glyph, "#rrggbbaa" (null: none). Boxes of a unit's glyphs join. */
  box: string | null;
  /** Blur radius in layout pixels. */
  blur: number;
}

/** A slot's animation that is running at a time, as `activeTextAnimations` finds it. */
export interface ActiveTextAnimation {
  slot: TextAnimationSlot;
  /** 0..1 over the slot's time (one cycle of a loop). */
  progress: number;
  /** The slot's own animators, when it has them. */
  animators?: AnimatorValue[];
  /** A pack item, `pack/item@version`, and its pinned content hash ("" for `builtin.` packs). */
  item?: string;
  hash?: string;
}

/** A caption word as a frame shows it (S4.8). */
export interface FrameCaptionWord {
  /** Its UTF-16 range in the frame's content. */
  start: number;
  end: number;
  /** Its time, in the caption clip's source time (flicks). */
  from: number;
  to: number;
  emphasis: boolean;
}

/**
 * A caption page at a time (S4.8): its words, where the spoken word is, the style's word-timing
 * animators and its placement. `time` is the source time now (0 when no animator reads it, so a
 * still caption's frames hash alike).
 */
export interface FrameCaption {
  words: FrameCaptionWord[];
  time: number;
  /** Index into `words` of the active word: the last one that has started. */
  active: number;
  animators: CaptionAnimatorValue[];
  placement: CaptionPlacementValue;
  /** The style's item and hash (so a frame's hash follows the style even where it is not given). */
  item?: string;
}

export const IDENTITY_MATRIX: Matrix = [1, 0, 0, 1, 0, 0];

/** The `textAnimation` component's slots. */
export interface TextAnimationSlots {
  in?: TextAnimationUseValue;
  out?: TextAnimationUseValue;
  loop?: TextAnimationUseValue;
}

/**
 * The slots running at clip time `t` of a clip `duration` long, in the order in, loop, out (the
 * order their effects combine in). The in animation runs over the clip's first `in.duration`, the
 * out animation over its last `out.duration` (both shortened in proportion when together they are
 * longer than the clip), the loop over the whole clip, a cycle every `loop.duration`.
 */
export function activeTextAnimations(
  slots: TextAnimationSlots | undefined,
  t: number,
  duration: number,
  packs: readonly { id: string; version: string; hash: string }[] = [],
): ActiveTextAnimation[] {
  if (!slots || t < 0 || t >= duration) return [];
  let din = slots.in?.duration ?? 0;
  let dout = slots.out?.duration ?? 0;
  if (din + dout > duration) {
    const share = Math.floor((duration * din) / (din + dout));
    dout = duration - share;
    din = share;
  }
  const out: ActiveTextAnimation[] = [];
  const use = (slot: TextAnimationSlot, u: TextAnimationUseValue, progress: number) => {
    const entry: ActiveTextAnimation = { slot, progress };
    if (u.animators) entry.animators = u.animators;
    else {
      entry.item = `${u.pack}/${u.item}@${u.version}`;
      entry.hash = packs.find((p) => p.id === u.pack && p.version === u.version)?.hash ?? "";
    }
    out.push(entry);
  };
  if (slots.in && din > 0 && t < din) use("in", slots.in, t / din);
  if (slots.loop) use("loop", slots.loop, (t % slots.loop.duration) / slots.loop.duration);
  const outStart = duration - dout;
  if (slots.out && dout > 0 && t >= outStart) use("out", slots.out, (t - outStart) / dout);
  return out;
}

// --- evaluating animators ---

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** lowbias32 (as the pack prelude's hash): a well-mixed 32-bit integer hash. */
function hash32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Each unit's place in the order, 0..1 (0 starts first). */
export function unitOrder(order: AnimatorValue["order"], count: number, seed: number): number[] {
  if (count <= 1) return new Array<number>(Math.max(count, 0)).fill(0);
  const last = count - 1;
  const middle = last / 2;
  switch (order) {
    case "forward":
      return Array.from({ length: count }, (_, i) => i / last);
    case "backward":
      return Array.from({ length: count }, (_, i) => 1 - i / last);
    case "center":
      return Array.from({ length: count }, (_, i) => Math.abs(i - middle) / middle);
    case "edges":
      return Array.from({ length: count }, (_, i) => 1 - Math.abs(i - middle) / middle);
    case "random": {
      const ranked = Array.from({ length: count }, (_, i) => i).sort(
        (a, b) => hash32(hash32(seed) ^ a) - hash32(hash32(seed) ^ b) || a - b,
      );
      const place = new Array<number>(count).fill(0);
      ranked.forEach((unit, rank) => (place[unit] = rank / last));
      return place;
    }
  }
}

/** A unit's progress (0..1) for an animator at slot progress `p`. */
export function unitProgress(
  animator: Pick<AnimatorValue, "start" | "end" | "spread">,
  place: number,
  count: number,
  p: number,
  loop: boolean,
): number {
  const n = Math.max(1, count);
  const w = 1 - animator.spread * (1 - 1 / n);
  const begin = place * (1 - w);
  const span = animator.end - animator.start;
  if (!loop) return clamp01((clamp01((p - animator.start) / span) - begin) / w);
  if (p < animator.start || p >= animator.end) return 1;
  const q = (p - animator.start) / span;
  const d = (((q - begin) % 1) + 1) % 1;
  return d < w ? d / w : 1;
}

type KeyList = { t: number; v: unknown; ease: AnimatorEaseValue }[];

function eased(ease: AnimatorEaseValue, s: number): number {
  if (ease === "hold") return 0;
  if (ease === "linear") return s;
  const curve = typeof ease === "string" ? NAMED_EASINGS[ease] : ease;
  if (!curve) return s;
  return curveProgress({ x1: curve[0], y1: curve[1], x2: curve[2], y2: curve[3] }, s);
}

/** Numbers (a colour as its 4 components, alpha 1 when it has none). */
function numbers(v: unknown): number[] {
  if (typeof v === "number") return [v];
  if (isHexColour(v)) {
    const c = colourToKey(v);
    return c.length === 3 ? [...c, 1] : c;
  }
  return Array.isArray(v) ? (v as number[]) : [0];
}

/** A key list's value at progress `u`, as numbers. */
export function animatorValue(keys: KeyList, u: number): number[] {
  const first = keys[0];
  if (!first) return [0];
  if (u <= first.t || keys.length === 1) return numbers(first.v);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i] as KeyList[number];
    const b = keys[i + 1] as KeyList[number];
    if (u >= b.t) continue;
    const s = b.t > a.t ? (u - a.t) / (b.t - a.t) : 1;
    const p = eased(a.ease, s);
    const x = numbers(a.v);
    const y = numbers(b.v);
    return x.map((value, j) => value + ((y[j] ?? value) - value) * p);
  }
  return numbers((keys[keys.length - 1] as KeyList[number]).v);
}

/** Mixing toward `c` (alpha: how far) after mixing toward `prev`: one equivalent mix. */
function over(prev: number[] | null, c: number[]): number[] {
  const a2 = clamp01(c[3] ?? 1);
  if (!prev) return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, a2];
  const a1 = prev[3] ?? 0;
  const a = 1 - (1 - a1) * (1 - a2);
  if (a <= 0) return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, 0];
  const mixed = [0, 1, 2].map((j) => ((prev[j] ?? 0) * a1 * (1 - a2) + (c[j] ?? 0) * a2) / a);
  return [...mixed, a];
}

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

interface UnitGeometry {
  cx: number;
  cy: number;
  size: number;
}

/** Each unit's centre (of the union of its glyphs' boxes) and largest font size. */
function geometry(units: TextUnits, unit: AnimatorValue["unit"], count: number): UnitGeometry[] {
  const box = Array.from({ length: count }, () => ({
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity,
    size: 0,
  }));
  for (const g of units.glyphs) {
    const b = box[unitIndex(g, unit, count)];
    if (!b) continue;
    b.left = Math.min(b.left, g.x);
    b.top = Math.min(b.top, g.y);
    b.right = Math.max(b.right, g.x + g.width);
    b.bottom = Math.max(b.bottom, g.y + g.height);
    b.size = Math.max(b.size, g.size);
  }
  return box.map((b) =>
    b.left === Infinity
      ? { cx: 0, cy: 0, size: 0 }
      : { cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2, size: b.size },
  );
}

function unitCount(units: TextUnits, unit: AnimatorValue["unit"]): number {
  switch (unit) {
    case "character":
      return Math.max(1, units.characters);
    case "word":
      return Math.max(1, units.words);
    case "line":
      return Math.max(1, units.lines);
    case "all":
      return 1;
  }
}

function unitIndex(g: GlyphUnit, unit: AnimatorValue["unit"], count: number): number {
  const i =
    unit === "all" ? 0 : unit === "character" ? g.character : unit === "word" ? g.word : g.line;
  return Math.min(count - 1, Math.max(0, Math.floor(Number.isFinite(i) ? i : 0)));
}

/** What one animator does to a unit at its progress. */
interface UnitEffect {
  matrix: Matrix | null;
  opacity: number;
  fill: number[] | null;
  stroke: number[] | null;
  shadow: number[] | null;
  box: number[] | null;
  blur: number;
}

function unitEffect(animator: AnimatorValue, u: number, geo: UnitGeometry): UnitEffect {
  const p = animator.properties;
  const at = (keys: KeyList | undefined) => (keys ? animatorValue(keys, u) : null);
  const position = at(p.position as KeyList | undefined);
  const scale = at(p.scale as KeyList | undefined);
  const rotation = at(p.rotation as KeyList | undefined);
  let matrix: Matrix | null = null;
  if (position || scale || rotation) {
    const sx = scale ? (scale[0] ?? 1) : 1;
    const sy = scale ? (scale[1] ?? scale[0] ?? 1) : 1;
    const angle = rotation ? ((rotation[0] ?? 0) * Math.PI) / 180 : 0;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const dx = position ? (position[0] ?? 0) * geo.size : 0;
    const dy = position ? (position[1] ?? 0) * geo.size : 0;
    // Translate by the offset, then turn and scale about the unit's centre.
    const a = cos * sx;
    const b = sin * sx;
    const c = -sin * sy;
    const d = cos * sy;
    matrix = [
      a,
      b,
      c,
      d,
      geo.cx + dx - a * geo.cx - c * geo.cy,
      geo.cy + dy - b * geo.cx - d * geo.cy,
    ];
  }
  const opacity = at(p.opacity as KeyList | undefined);
  const blur = at(p.blur as KeyList | undefined);
  return {
    matrix,
    opacity: opacity ? clamp01(opacity[0] ?? 1) : 1,
    fill: at(p.fill as KeyList | undefined),
    stroke: at(p.stroke as KeyList | undefined),
    shadow: at(p.shadow as KeyList | undefined),
    box: at(p.box as KeyList | undefined),
    blur: blur ? Math.max(0, (blur[0] ?? 0) * geo.size) : 0,
  };
}

/**
 * Every glyph's state for the animations running at a time (`activeTextAnimations`). A slot that
 * names a pack item is drawn through `resolve`, which gives the item's animators when that exact
 * copy (its hash) is at hand; one that cannot be resolved is left out, so the text draws as
 * without it. Animators combine in order: offsets add up, scales and turns compose, opacities
 * multiply, colours mix one after another, blurs add.
 */
export function textGlyphStates(
  units: TextUnits,
  active: readonly ActiveTextAnimation[],
  resolve?: (item: string, hash: string) => readonly AnimatorValue[] | undefined,
  caption?: FrameCaption,
): GlyphState[] {
  const states: GlyphState[] = units.glyphs.map(() => ({
    matrix: [...IDENTITY_MATRIX] as Matrix,
    opacity: 1,
    fill: null,
    stroke: null,
    shadow: null,
    box: null,
    blur: 0,
  }));
  // Colours are combined as numbers and written once at the end.
  const colours = units.glyphs.map(() => ({
    fill: null as number[] | null,
    stroke: null as number[] | null,
    shadow: null as number[] | null,
    box: null as number[] | null,
  }));
  const apply = (g: number, effect: UnitEffect) => {
    const state = states[g] as GlyphState;
    const colour = colours[g] as (typeof colours)[number];
    if (effect.matrix) state.matrix = multiply(effect.matrix, state.matrix);
    state.opacity *= effect.opacity;
    state.blur += effect.blur;
    for (const field of ["fill", "stroke", "shadow", "box"] as const) {
      const value = effect[field];
      if (value) colour[field] = over(colour[field], value);
    }
  };
  for (const animation of active) {
    const animators =
      animation.animators ??
      (animation.item ? resolve?.(animation.item, animation.hash ?? "") : undefined);
    if (!animators) continue;
    const loop = animation.slot === "loop";
    const progress = clamp01(animation.progress);
    for (const animator of animators) {
      const count = unitCount(units, animator.unit);
      const places = unitOrder(animator.order, count, animator.seed);
      const geo = geometry(units, animator.unit, count);
      const effects = places.map((place, i) =>
        unitEffect(
          animator,
          unitProgress(animator, place, count, progress, loop),
          geo[i] as UnitGeometry,
        ),
      );
      units.glyphs.forEach((glyph, g) =>
        apply(g, effects[unitIndex(glyph, animator.unit, count)] as UnitEffect),
      );
    }
  }
  // Caption animators (S4.8) after the page's in and out animations.
  for (const animator of caption?.animators ?? [])
    captionEffects(units, caption as FrameCaption, animator, apply);
  states.forEach((state, g) => {
    const colour = colours[g] as (typeof colours)[number];
    for (const field of ["fill", "stroke", "shadow", "box"] as const) {
      const value = colour[field];
      state[field] = value ? keyToColour([...value.slice(0, 3), value[3] ?? 1]) : null;
    }
  });
  return states;
}

// --- caption animators (S4.8) ---

/** The caption word a glyph belongs to (by its content offset), or -1 (a space between words). */
function captionWordOf(glyph: GlyphUnit, words: readonly FrameCaptionWord[]): number {
  if (glyph.offset === undefined) return Math.min(words.length - 1, Math.max(0, glyph.word));
  let lo = 0;
  let hi = words.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const word = words[mid] as FrameCaptionWord;
    if (glyph.offset < word.start) hi = mid - 1;
    else if (glyph.offset >= word.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Whether a caption animator acts on word `w` (by where the active word is, and emphasis). */
function selects(animator: CaptionAnimatorValue, caption: FrameCaption, w: number): boolean {
  const word = caption.words[w];
  if (!word) return false;
  if (animator.emphasis === "only" && !word.emphasis) return false;
  if (animator.emphasis === "none" && word.emphasis) return false;
  switch (animator.select) {
    case "all":
      return true;
    case "active":
      return w === caption.active;
    case "spoken":
      return w < caption.active;
    case "upcoming":
      return w > caption.active;
    case "notActive":
      return w !== caption.active;
  }
}

/**
 * A unit's progress for a caption animator: over its word's own time ("word"; a character takes
 * its share of the word in reading order, `rank` of `count`), or over `duration` from its word's
 * start ("enter"). 0 before the word starts.
 */
export function captionUnitProgress(
  animator: Pick<CaptionAnimatorValue, "drive" | "duration">,
  word: Pick<FrameCaptionWord, "from" | "to">,
  time: number,
  rank = 0,
  count = 1,
): number {
  if (animator.drive === "enter") return clamp01((time - word.from) / animator.duration);
  const p =
    word.to > word.from
      ? clamp01((time - word.from) / (word.to - word.from))
      : time >= word.from
        ? 1
        : 0;
  return count > 1 ? clamp01(p * count - rank) : p;
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  size: number;
}

/**
 * A word-timing animator's effect on every glyph it selects (caption-style.ts `CaptionAnimator`):
 * a pure function of the caption's time and its words' times.
 */
function captionEffects(
  units: TextUnits,
  caption: FrameCaption,
  animator: CaptionAnimatorValue,
  apply: (g: number, effect: UnitEffect) => void,
): void {
  const words = caption.words;
  if (words.length === 0) return;
  const owner = units.glyphs.map((g) => captionWordOf(g, words));
  // Each word's characters (grapheme indices), for a character's share of its word.
  const first = words.map(() => Infinity);
  const last = words.map(() => -Infinity);
  units.glyphs.forEach((g, i) => {
    const w = owner[i] as number;
    if (w < 0) return;
    first[w] = Math.min(first[w] as number, g.character);
    last[w] = Math.max(last[w] as number, g.character);
  });
  // Geometry per unit: per word, or per character.
  const unitKey = (g: GlyphUnit, w: number) => (animator.unit === "word" ? w : g.character);
  const boxes = new Map<number, Bounds>();
  units.glyphs.forEach((g, i) => {
    const w = owner[i] as number;
    if (w < 0) return;
    const k = unitKey(g, w);
    const b = boxes.get(k) ?? {
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
      size: 0,
    };
    b.left = Math.min(b.left, g.x);
    b.top = Math.min(b.top, g.y);
    b.right = Math.max(b.right, g.x + g.width);
    b.bottom = Math.max(b.bottom, g.y + g.height);
    b.size = Math.max(b.size, g.size);
    boxes.set(k, b);
  });
  const effects = new Map<number, UnitEffect>();
  const properties = { properties: animator.properties } as AnimatorValue;
  units.glyphs.forEach((g, i) => {
    const w = owner[i] as number;
    if (w < 0 || !selects(animator, caption, w)) return;
    const k = unitKey(g, w);
    let effect = effects.get(k);
    if (!effect) {
      const b = boxes.get(k) as Bounds;
      const geo = { cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2, size: b.size };
      const character = animator.unit === "character";
      const count = character ? (last[w] as number) - (first[w] as number) + 1 : 1;
      const rank = character ? g.character - (first[w] as number) : 0;
      const u = captionUnitProgress(
        animator,
        words[w] as FrameCaptionWord,
        caption.time,
        rank,
        count,
      );
      effect = unitEffect(properties, u, geo);
      effects.set(k, effect);
    }
    apply(i, effect);
  });
}
