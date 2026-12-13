// Property links (S7.6, decision 0044): a component's `exprs` drive its numbers by expressions
// over other properties. This file is the one place that knows how the stored data turns into
// something to evaluate and what keeps it sound:
//
// - `drivenSequence` gives a sequence whose key lists carry their expressions with copies of
//   everything they read (drive.ts), in dependency order. The evaluator, the mix and the
//   inspector read that sequence, so none of them looks another clip up.
// - `linkProblems` is what the whole-project check refuses: text that does not parse, bindings to
//   nothing, cycles and chains past their limits.
// - `settleLinks` runs after every command and bakes the links whose source it took away.
// - `shiftExpressions`, `sameExpressions` and `remapLinks` are what splits, trims, rejoins and
//   copies need.
//
// Which numbers can be driven comes from the component registry (`drivableRange`), never from a
// list here, so a new component's fields can be linked as soon as it is registered.

import { isDraft, original, type Draft } from "immer";
import { type Node, parseTree, variableProblem } from "@renderly/expr/tree";
import {
  componentDefaults,
  componentTypes,
  drivableRange,
  ITEM_COMPONENTS,
  REPEATABLE_COMPONENTS,
  type Expression,
  type LinkBinding,
} from "./components";
import { CommandError } from "./command-error";
import {
  EXPRESSION_VARIABLES,
  PROPERTY_FUNCTIONS,
  readSource,
  type Drive,
  type DriveSource,
} from "./drive";
import type { Key, KeyValue } from "./keyframes";
import { isSeparated } from "./pairs";
import { getPath, safePath } from "./paths";
import { flicksPerFrame, type Rate } from "./time";
import type { Clip, Project, Sequence } from "./schema";

type Component = Record<string, unknown> & {
  type: string;
  id?: string;
  keys?: Record<string, Key[]>;
  exprs?: Record<string, Expression>;
};
type AnyClip = { id: string; start: number; duration: number; components: readonly unknown[] };
type AnySequence = {
  fps?: readonly number[] | Rate;
  tracks: readonly { clips: readonly AnyClip[] }[];
};
type LiveBinding = Exclude<LinkBinding, { baked: unknown }>;

/** The longest chain of linked properties. */
export const MAX_LINK_CHAIN = 32;
/**
 * The most properties one property may read, counting each as often as it is read (a property
 * reading another twice costs it twice): a chain doubling at every step would never finish.
 */
export const MAX_LINK_READS = 256;

const componentsOf = (clip: { components: readonly unknown[] }) =>
  clip.components as readonly Component[];

export const isLive = (binding: LinkBinding): binding is LiveBinding => !("baked" in binding);

/** True when a clip holds an expression. */
export const hasExpressions = (clip: { components: readonly unknown[] }): boolean =>
  componentsOf(clip).some((c) => c.exprs !== undefined && Object.keys(c.exprs).length > 0);

const anyExpressions = (sequence: AnySequence) =>
  sequence.tracks.some((track) => track.clips.some(hasExpressions));

/** Every live binding a clip holds. */
export function bindingsOf(clip: { components: readonly unknown[] }): LiveBinding[] {
  const out: LiveBinding[] = [];
  for (const c of componentsOf(clip))
    for (const expr of Object.values(c.exprs ?? {}))
      for (const binding of Object.values(expr.links)) if (isLive(binding)) out.push(binding);
  return out;
}

// --- one number of a component ---

/** Where a path's number is: the key list it moves by, the element in it, and its own value. */
interface Property {
  list: string;
  axis?: 0 | 1;
  value: number;
  /** What a key of the list holds: the number, or its whole pair. */
  base: KeyValue;
}

/** Keys of an effect's (or a generator's) parameter sit under the parameter's name, not its path. */
const listName = (component: Component, path: string) =>
  ITEM_COMPONENTS.includes(component.type) ? path.replace(/^params\./, "") : path;

/** The number `path` names in a component, or null when it names none that can be driven. */
export function propertyOf(component: Component, path: string): Property | null {
  if (!safePath(path) || drivableRange(component.type, path) === null) return null;
  const axis = /^(.+)\.([xy])$/.exec(path);
  if (axis) {
    const pair = getPath(component, axis[1] as string);
    if (Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === "number")) {
      const index = axis[2] === "x" ? 0 : 1;
      const value = pair[index] as number;
      if (isSeparated(component, axis[1] as string)) return { list: path, value, base: value };
      return {
        list: listName(component, axis[1] as string),
        axis: index,
        value,
        base: [...(pair as number[])],
      };
    }
  }
  const value = getPath(component, path);
  if (typeof value !== "number") return null;
  return { list: listName(component, path), value, base: value };
}

/**
 * The component a binding or a command names on a clip: a repeatable one or a mask by its id (a
 * mask without one is the first), any other by its type. One of those the clip does not hold
 * reads as its defaults, as the evaluator takes it.
 */
export function namedComponent(
  clip: { components: readonly unknown[] },
  type: string,
  id: string | undefined,
): Component | null {
  const found = componentsOf(clip).find(
    (c) => c.type === type && (id === undefined || c.id === id),
  );
  if (found) return found;
  if (id !== undefined || type === "mask" || REPEATABLE_COMPONENTS.includes(type)) return null;
  if (!componentTypes().includes(type)) return null;
  try {
    return componentDefaults(type) as Component;
  } catch {
    return null; // a component whose fields have no defaults (a matte)
  }
}

// --- parsing ---

const parsed = new WeakMap<Expression, ReturnType<typeof parseTree>>();

/** An expression's tree, or what is wrong with its text (with the offset). */
export function parseProperty(expr: Pick<Expression, "source" | "links">) {
  const known = isDraft(expr) ? undefined : parsed.get(expr as Expression);
  if (known) return known;
  const result = parseTree(
    expr.source,
    [...EXPRESSION_VARIABLES, ...Object.keys(expr.links)],
    PROPERTY_FUNCTIONS,
  );
  // Only what cannot change is remembered: the store freezes a project's objects.
  if (!isDraft(expr) && Object.isFrozen(expr)) parsed.set(expr as Expression, result);
  return result;
}

/** What is wrong with a link's name, or null. */
export function linkNameProblem(name: string): string | null {
  if ((EXPRESSION_VARIABLES as readonly string[]).includes(name))
    return `The name '${name}' already means the property's own ${name}`;
  return variableProblem(name, PROPERTY_FUNCTIONS) ?? null;
}

// --- building drives ---

const fnv32 = (text: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
};

const keyOf = (clip: string, component: Component, path: string) =>
  `${clip}/${component.type}/${component.id ?? ""}/${path}`;

/** Builds the drives of one sequence, each property once, sources before their readers. */
class Builder {
  private readonly byId = new Map<string, AnyClip>();
  private readonly drives = new Map<string, Drive | null>();
  private readonly frame: number;

  constructor(sequence: AnySequence) {
    this.frame = flicksPerFrame((sequence.fps ?? [30, 1]) as Rate);
    for (const track of sequence.tracks)
      for (const clip of track.clips) this.byId.set(clip.id, clip);
  }

  /** The drive of a property with an expression; null when it has none or cannot run. */
  drive(clip: AnyClip, component: Component, path: string): Drive | null {
    const expr = component.exprs?.[path];
    if (!expr) return null;
    const key = keyOf(clip.id, component, path);
    const known = this.drives.get(key);
    if (known !== undefined) return known;
    // A cycle (a stored project has none) reads the property's own value.
    this.drives.set(key, null);
    const result = parseProperty(expr);
    const range = drivableRange(component.type, path);
    if (!result.ok || !range) return null;
    const links: Record<string, DriveSource> = {};
    for (const [name, binding] of Object.entries(expr.links)) {
      const source = this.source(clip, binding);
      if (source) links[name] = source;
    }
    const drive: Drive = {
      tree: result.node as Node,
      links,
      frame: this.frame,
      offset: expr.offset ?? 0,
      seed: fnv32(keyOf(expr.seed ?? clip.id, component, path)),
      ...range,
    };
    this.drives.set(key, drive);
    return drive;
  }

  /** What a binding of `reader` reads; null when its source is not there. */
  source(reader: Pick<AnyClip, "start">, binding: LinkBinding): DriveSource | null {
    if (!isLive(binding)) return { ...binding.baked, shift: 0 } as DriveSource;
    const clip = this.byId.get(binding.clip);
    const component = clip && namedComponent(clip, binding.component, binding.effect);
    const property = component && propertyOf(component, binding.path);
    if (!clip || !component || !property) return null;
    const keys = this.keys(clip, component, property, [binding.path]);
    return {
      ...(keys ? { keys } : {}),
      ...(property.axis !== undefined ? { axis: property.axis } : {}),
      value: property.value,
      shift: reader.start - binding.delay - clip.start,
      from: 0,
      to: clip.duration,
    };
  }

  /** A property's key list, its first key carrying the drives of `paths`. */
  keys(
    clip: AnyClip,
    component: Component,
    property: Property,
    paths: readonly string[],
  ): Key[] | undefined {
    const own = component.keys?.[property.list];
    const keys = own && own.length > 0 ? own : undefined;
    const drives: (Drive | null)[] = Array.isArray(property.base) ? [null, null] : [null];
    for (const path of paths)
      drives[propertyOf(component, path)?.axis ?? 0] = this.drive(clip, component, path);
    if (drives.every((d) => d === null)) return keys;
    const [first, ...rest] = keys ?? [{ t: 0, v: property.base, ease: "linear" } as Key];
    return [{ ...(first as Key), drive: drives }, ...rest];
  }

  /** A clip whose key lists carry its expressions (and which holds no `exprs` any more). */
  clip<C extends AnyClip>(clip: C): C {
    if (!hasExpressions(clip)) return clip;
    const components = componentsOf(clip).map((component) => {
      if (!component.exprs) return component;
      const { exprs, ...rest } = component;
      const lists = new Map<string, { property: Property; paths: string[] }>();
      for (const path of Object.keys(exprs)) {
        const property = propertyOf(component, path);
        if (!property) continue;
        const at = lists.get(property.list);
        if (at) at.paths.push(path);
        else lists.set(property.list, { property, paths: [path] });
      }
      const keys = { ...rest.keys };
      for (const [list, { property, paths }] of lists) {
        const next = this.keys(clip, component, property, paths);
        if (next) keys[list] = next;
      }
      return { ...rest, ...(Object.keys(keys).length > 0 ? { keys } : {}) };
    });
    return { ...clip, components } as C;
  }
}

const driven = new WeakMap<object, unknown>();

/**
 * The sequence with every expression turned into data its key lists carry (drive.ts): what
 * everything that evaluates reads. The sequence itself when it has none. Remembered per sequence.
 */
export function drivenSequence<S extends AnySequence>(sequence: S): S {
  const draft = isDraft(sequence);
  const known = draft ? undefined : driven.get(sequence);
  if (known) return known as S;
  if (!anyExpressions(sequence)) return sequence;
  const builder = new Builder(sequence);
  const result = {
    ...sequence,
    tracks: sequence.tracks.map((track) =>
      track.clips.some(hasExpressions)
        ? { ...track, clips: track.clips.map((clip) => builder.clip(clip)) }
        : track,
    ),
  };
  // Only a frozen sequence (the store's) is sure not to change under the same identity.
  if (!draft && Object.isFrozen(sequence)) driven.set(sequence, result);
  return result;
}

/** A clip of `sequence` with its expressions as `drivenSequence` gives them. */
export function drivenClip<C extends { id: string }>(sequence: AnySequence, id: string): C | null {
  for (const track of drivenSequence(sequence).tracks)
    for (const clip of track.clips) if (clip.id === id) return clip as unknown as C;
  return null;
}

// --- what is refused ---

export interface LinkProblem {
  /** Below the sequence: `["tracks", t, "clips", c, ...]`. */
  path: (string | number)[];
  message: string;
  /** Where in the expression's text, when the text is what is wrong. */
  offset?: number;
}

interface Linked {
  at: (string | number)[];
  name: string;
  clip: AnyClip;
  reads: { key: string; name: string }[];
}

/** What a clip's parent and matte read (references.ts), as edges without a delay. */
function clipReferences(clip: AnyClip): string[] {
  const out: string[] = [];
  for (const c of componentsOf(clip)) {
    if (c.type === "transform" && typeof c["parent"] === "string") out.push(c["parent"]);
    if (c.type === "matte" && typeof c["source"] === "string") out.push(c["source"]);
  }
  return out;
}

/** What the whole-project check refuses about a sequence's expressions. */
export function linkProblems(sequence: AnySequence): LinkProblem[] {
  if (!anyExpressions(sequence)) return [];
  const problems: LinkProblem[] = [];
  const byId = new Map<string, AnyClip>();
  for (const track of sequence.tracks) for (const clip of track.clips) byId.set(clip.id, clip);
  const linked = new Map<string, Linked>();
  sequence.tracks.forEach((track, t) =>
    track.clips.forEach((clip, c) =>
      componentsOf(clip).forEach((component, k) => {
        for (const [path, expr] of Object.entries(component.exprs ?? {})) {
          const at = ["tracks", t, "clips", c, "components", k, "exprs", path];
          if (!propertyOf(component, path)) {
            problems.push({ path: at, message: "names no number an expression can drive" });
            continue;
          }
          const reads: Linked["reads"] = [];
          for (const [name, binding] of Object.entries(expr.links)) {
            const where = [...at, "links", name];
            const bad = linkNameProblem(name);
            if (bad) problems.push({ path: where, message: bad });
            if (!isLive(binding)) continue;
            const source = byId.get(binding.clip);
            const from = source && namedComponent(source, binding.component, binding.effect);
            if (!source)
              problems.push({ path: where, message: "refers to no clip of this sequence" });
            else if (!from || !propertyOf(from, binding.path))
              problems.push({
                path: where,
                message: `names no number of that clip (${binding.component}.${binding.path})`,
              });
            else
              reads.push({
                key: keyOf(source.id, from, binding.path),
                name: `${source.id}.${binding.component}.${binding.path}`,
              });
          }
          const result = parseProperty(expr);
          if (!result.ok)
            problems.push({
              path: [...at, "source"],
              message: `${result.error.message} (at character ${result.error.offset + 1})`,
              offset: result.error.offset,
            });
          linked.set(keyOf(clip.id, component, path), {
            at,
            name: `${clip.id}.${component.type}.${path}`,
            clip,
            reads,
          });
        }
      }),
    ),
  );
  problems.push(...chainProblems(linked), ...delayProblems(byId));
  return problems;
}

/** Cycles of properties, and chains past their limits. */
function chainProblems(linked: ReadonlyMap<string, Linked>): LinkProblem[] {
  const problems: LinkProblem[] = [];
  const done = new Map<string, { depth: number; reads: number }>();
  const open: string[] = [];
  const visit = (key: string): { depth: number; reads: number } => {
    const at = linked.get(key);
    if (!at) return { depth: 0, reads: 1 };
    const known = done.get(key);
    if (known) return known;
    const from = open.indexOf(key);
    if (from >= 0) {
      const names = [...open.slice(from), key].map((k) => linked.get(k)?.name ?? k);
      problems.push({ path: at.at, message: `makes a cycle of links: ${names.join(" → ")}` });
      return { depth: 0, reads: 0 };
    }
    open.push(key);
    let depth = 0;
    let reads = 1;
    for (const read of at.reads) {
      const below = visit(read.key);
      depth = Math.max(depth, below.depth);
      reads += below.reads;
    }
    open.pop();
    const result = { depth: depth + 1, reads };
    done.set(key, result);
    if (depth === MAX_LINK_CHAIN)
      problems.push({
        path: at.at,
        message: `ends a chain of ${depth + 1} linked properties (at most ${MAX_LINK_CHAIN})`,
      });
    if (
      reads > MAX_LINK_READS &&
      at.reads.every((r) => (done.get(r.key)?.reads ?? 1) <= MAX_LINK_READS)
    )
      problems.push({
        path: at.at,
        message: `reads ${reads} properties through its links (at most ${MAX_LINK_READS})`,
      });
    return result;
  };
  for (const key of linked.keys()) visit(key);
  return problems;
}

/**
 * A delayed link in a loop of clips (A follows B a little later while B reads A, through other
 * properties, its parent or its matte) is refused: cutting one clip would cut the other a delay
 * later, which would cut the first again, without end (a split keeps every frame, 0042).
 */
function delayProblems(byId: ReadonlyMap<string, AnyClip>): LinkProblem[] {
  const edges = new Map<string, string[]>();
  for (const clip of byId.values())
    edges.set(clip.id, [...clipReferences(clip), ...bindingsOf(clip).map((b) => b.clip)]);
  const reaches = (from: string, to: string) => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(edges.get(id) ?? []));
    }
    return false;
  };
  const problems: LinkProblem[] = [];
  for (const clip of byId.values())
    for (const binding of bindingsOf(clip))
      if (binding.delay !== 0 && reaches(binding.clip, clip.id))
        problems.push({
          path: [],
          message:
            binding.clip === clip.id
              ? `A delayed link cannot read its own clip (${clip.id})`
              : `A delayed link cannot go round in a circle: ${clip.id} reads ${binding.clip}, which depends on ${clip.id}`,
        });
  return problems;
}

/** Refuses what a command made of the links of a sequence, when it is not sound. */
export function assertLinks(sequence: AnySequence): void {
  const problem = linkProblems(sequence)[0];
  if (problem) throw new CommandError("rejected", problem.message, "links");
}

// --- baking ---

const copyKeys = (keys: readonly Key[], by: number): Key[] =>
  keys.map((key) => {
    const copy = JSON.parse(JSON.stringify({ ...key, drive: undefined })) as Key;
    copy.t += by;
    return copy;
  });

/**
 * What `binding` was reading, as a baked one: an exact copy of a plain source's keys in the
 * reader's clip time; a source that is an expression itself, sampled at every frame of the
 * reader's span. Null when the source is not in `sequence`.
 */
export function bakeBinding(
  sequence: AnySequence,
  reader: Pick<AnyClip, "start" | "duration">,
  binding: LinkBinding,
): LinkBinding | null {
  if (!isLive(binding)) return binding;
  const builder = new Builder(sequence);
  const source = builder.source(reader, binding);
  if (!source) return null;
  const { keys, axis, value, shift } = source;
  if (!keys) return { baked: { value } };
  if (keys[0]?.drive?.[axis ?? 0]) {
    const frame = flicksPerFrame((sequence.fps ?? [30, 1]) as Rate);
    const samples: Key[] = [];
    for (let t = 0; ; t = Math.min(t + frame, reader.duration)) {
      const v = readSource(source, t);
      const n = samples.length;
      // A run of the same value needs its ends only.
      if (n > 1 && samples[n - 1]?.v === v && samples[n - 2]?.v === v)
        (samples[n - 1] as Key).t = t;
      else samples.push({ t, v, ease: "linear" });
      if (t >= reader.duration) break;
    }
    return { baked: { value: samples[0]?.v as number, keys: samples } };
  }
  return {
    baked: {
      value,
      keys: copyKeys(keys, -shift),
      ...(axis !== undefined ? { axis } : {}),
      from: (source.from as number) - shift,
      to: (source.to as number) - shift,
    },
  };
}

/**
 * Bakes every live link whose source a command took away (the clip deleted or in another
 * sequence now, its effect or mask removed), from the project as it was before, so the values it
 * reads do not change. Runs on the draft after every command, as `settleReferences` does; then
 * refuses cycles the command made.
 */
export function settleLinks(project: Draft<Project>): void {
  let before: Project | undefined;
  for (const sequence of project.sequences) {
    if (!anyExpressions(sequence as AnySequence)) continue;
    const byId = new Map<string, AnyClip>();
    for (const track of sequence.tracks)
      for (const clip of track.clips) byId.set(clip.id, clip as AnyClip);
    for (const clip of byId.values())
      for (const component of componentsOf(clip)) {
        const exprs = component.exprs;
        if (!exprs) continue;
        for (const [path, expr] of Object.entries(exprs)) {
          // The number it drove is gone (a text's stroke removed, an effect's parameter renamed).
          if (!propertyOf(component, path)) {
            Reflect.deleteProperty(exprs, path);
            continue;
          }
          for (const [name, binding] of Object.entries(expr.links)) {
            if (!isLive(binding)) continue;
            const source = byId.get(binding.clip);
            const held = source && namedComponent(source, binding.component, binding.effect);
            const there = held !== null && held !== undefined && propertyOf(held, binding.path);
            if (there && source && holds(source, binding)) continue;
            before ??= isDraft(project) ? (original(project) as Project) : undefined;
            const was = before && placeOf(before, binding.clip);
            // Not gone: a component it never had, read as its defaults. One the source had and
            // lost is baked, as its defaults are not what it read.
            if (there && !(was && holds(was.clip, binding))) continue;
            const baked = was && bakeBinding(was.sequence, readerBefore(before, clip), binding);
            if (baked) expr.links[name] = baked;
            else {
              Reflect.deleteProperty(exprs, path);
              break;
            }
          }
        }
        if (Object.keys(exprs).length === 0) delete component.exprs;
      }
    assertLinks(sequence as AnySequence);
  }
}

const holds = (clip: AnyClip, b: LiveBinding) =>
  componentsOf(clip).some((c) => c.type === b.component && (!b.effect || c.id === b.effect));

/** A clip by id in any sequence of a project. */
function placeOf(project: Project, id: string): { clip: AnyClip; sequence: Sequence } | null {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks)
      for (const clip of track.clips) if (clip.id === id) return { clip, sequence };
  return null;
}

/**
 * Where a reader stood when it last read its source: where it was before the command when it is
 * the same stretch of clip (it may have moved into another sequence with the command), else here.
 */
function readerBefore(before: Project | undefined, clip: AnyClip): AnyClip {
  const old = before && placeOf(before, clip.id)?.clip;
  const same = old && old.duration === clip.duration && (old as Clip).in === (clip as Clip).in;
  return same ? old : clip;
}

// --- splits, trims and copies ---

/** Where a live binding's reader is cut when its source is cut at `t`, on the frame grid. */
export const readerCut = (t: number, delay: number, frame: number) =>
  delay === 0 ? t : Math.ceil((t + delay) / frame) * frame;

/** Points a clip's links to `from` at `to` when the clip starts at or after their cut. */
export function repointLinks(
  clip: AnyClip,
  from: string,
  to: string,
  cut?: (delay: number) => number,
) {
  for (const binding of bindingsOf(clip))
    if (binding.clip === from && (!cut || clip.start >= cut(binding.delay))) binding.clip = to;
}

/**
 * Keeps the motion of a clip whose start moved `by` flicks later over the same footage (the right
 * half of a split, a trimmed start): its expressions go on counting time, and seeding `wiggle`,
 * from where they did, and baked curves stay where they were. `seed` is the clip it came from.
 */
export function shiftExpressions(
  clip: { components: readonly unknown[] },
  by: number,
  seed?: string,
): void {
  if (by === 0 && seed === undefined) return;
  for (const component of componentsOf(clip))
    for (const expr of Object.values(component.exprs ?? {})) {
      const offset = (expr.offset ?? 0) + by;
      if (offset === 0) delete expr.offset;
      else expr.offset = offset;
      if (seed !== undefined) expr.seed ??= seed;
      for (const binding of Object.values(expr.links)) {
        if (isLive(binding)) continue;
        const { baked } = binding;
        for (const key of baked.keys ?? []) key.t -= by;
        if (baked.from !== undefined) baked.from -= by;
        if (baked.to !== undefined) baked.to -= by;
      }
    }
}

/**
 * Whether a clip's expression and the next clip's are the two halves of one: the same once the
 * second is counted from the first's start (`length` is the first's duration).
 */
export function sameExpressions(
  left: { id: string },
  a: Record<string, Expression> | undefined,
  right: { id: string },
  b: Record<string, Expression> | undefined,
  length: number,
): boolean {
  const plain = (id: string, exprs: Record<string, Expression> | undefined, by: number) => {
    const copy = JSON.parse(JSON.stringify({ exprs: exprs ?? {} })) as Component;
    shiftExpressions({ components: [copy] }, by, id);
    for (const binding of bindingsOf({ components: [copy] }))
      if (binding.clip === id) binding.clip = "self";
    return JSON.stringify(
      Object.entries(copy.exprs ?? {})
        .sort(([x], [y]) => (x < y ? -1 : 1))
        .map(([path, e]) => [path, e.source, e.offset ?? 0, e.seed, e.links]),
    );
  };
  return plain(left.id, a, 0) === plain(right.id, b, -length);
}

/**
 * The expressions of copied clips (decision 0042): links inside the copied set (`ids`: old id to
 * new) point at the copies, links to a clip `there` (the sequence pasted into) are kept, and any
 * other is baked from `origin`, the sequence the clips were copied from (without it, the
 * expression is dropped). Effects and masks keep their ids in a copy. Pure.
 */
export function remapLinks<C extends { components: readonly unknown[] }>(
  clip: C,
  ids: ReadonlyMap<string, string>,
  there: ReadonlySet<string>,
  origin: AnySequence | null,
): C {
  if (!hasExpressions(clip)) return clip;
  const reader = clip as unknown as AnyClip;
  const was = origin?.tracks.flatMap((t) => t.clips).find((c) => c.id === reader.id) ?? reader;
  const components = componentsOf(clip).map((component) => {
    if (!component.exprs) return component;
    const exprs: Record<string, Expression> = {};
    for (const [path, expr] of Object.entries(component.exprs)) {
      const links: Record<string, LinkBinding> = {};
      let whole = true;
      for (const [name, binding] of Object.entries(expr.links)) {
        const inside = isLive(binding) ? ids.get(binding.clip) : undefined;
        const next =
          isLive(binding) && inside !== undefined
            ? { ...binding, clip: inside }
            : !isLive(binding) || there.has(binding.clip)
              ? binding
              : origin && bakeBinding(origin, was, binding);
        if (next) links[name] = next;
        else whole = false;
      }
      if (!whole) continue;
      const seed = expr.seed === undefined ? undefined : (ids.get(expr.seed) ?? expr.seed);
      exprs[path] = { ...expr, links, ...(seed !== undefined ? { seed } : {}) };
    }
    const copy = { ...component, exprs };
    if (Object.keys(exprs).length === 0) delete (copy as { exprs?: unknown }).exprs;
    return copy;
  });
  return { ...clip, components } as C;
}

// --- for the editor ---

/** Every path of a component an expression can drive or a link can read, in field order. */
export function drivablePaths(component: Component): string[] {
  const out: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value === "number") {
      if (propertyOf(component, path)) out.push(path);
    } else if (Array.isArray(value)) {
      const pair = value.length === 2 && value.every((v) => typeof v === "number");
      value.forEach((v, i) => walk(v, pair ? `${path}.${i === 0 ? "x" : "y"}` : `${path}.${i}`));
    } else if (value && typeof value === "object")
      for (const [name, v] of Object.entries(value)) walk(v, `${path}.${name}`);
  };
  for (const [name, value] of Object.entries(component))
    if (name !== "keys" && name !== "exprs") walk(value, name);
  return out;
}

export interface ExpressionTarget {
  clip: string;
  component: string;
  effect?: string | undefined;
  path: string;
}

/** What an expression would give at timeline time `time`, and each of its links, or why not. */
export type ExpressionTrial =
  | { ok: true; value: number; links: Record<string, number> }
  | { ok: false; message: string; offset?: number };

/**
 * Tries an expression on a property without changing anything: what the whole-project check would
 * say of it, else its value. Nothing the sequence already holds is blamed on it.
 */
export function tryExpression(
  sequence: AnySequence,
  target: ExpressionTarget,
  expr: Expression,
  time: number,
): ExpressionTrial {
  let reader: AnyClip | undefined;
  let component: Component | undefined;
  const tracks = sequence.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      if (clip.id !== target.clip) return clip;
      const held = namedComponent(clip, target.component, target.effect);
      if (!held) return clip;
      component = { ...held, exprs: { ...held.exprs, [target.path]: expr } };
      const components = componentsOf(clip).includes(held)
        ? componentsOf(clip).map((c) => (c === held ? (component as Component) : c))
        : [...componentsOf(clip), component];
      reader = { ...clip, components };
      return reader;
    }),
  }));
  if (!reader || !component || !propertyOf(component, target.path))
    return { ok: false, message: "The clip has no such number" };
  for (const name of Object.keys(expr.links)) {
    const message = linkNameProblem(name);
    if (message) return { ok: false, message };
  }
  const parsedText = parseProperty(expr);
  if (!parsedText.ok) return { ok: false, ...parsedText.error };
  const tried = { ...sequence, tracks };
  const problem = linkProblems(tried)[0];
  if (problem) return { ok: false, message: problem.message };
  const builder = new Builder(tried);
  const local = Math.min(reader.duration, Math.max(0, time - reader.start));
  const links: Record<string, number> = {};
  for (const [name, binding] of Object.entries(expr.links)) {
    const source = builder.source(reader, binding);
    if (source) links[name] = readSource(source, local);
  }
  const self = builder.source(reader, {
    clip: target.clip,
    component: target.component,
    ...(target.effect === undefined ? {} : { effect: target.effect }),
    path: target.path,
    delay: 0,
  });
  return self
    ? { ok: true, value: readSource(self, local), links }
    : { ok: false, message: "The clip has no such number" };
}
