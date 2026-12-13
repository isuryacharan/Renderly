// The clip clipboard (S2.9). Copy keeps whole clips (components, keys, labels) with their times
// relative to the earliest one and which track each came from; paste turns them into one
// `clip.paste` command at a time, with new ids and new link groups, on the tracks they came from
// (or the nearest free track of the same kind, or new tracks).
//
// The clipboard lives in this tab's memory: clips point at media by id, which only means
// something inside the project they were copied from, and a pasted clip must never reference
// media another project lacks.

import {
  clipEnd,
  createId,
  isRemapped,
  remapReferences,
  type Clip,
  type Command,
  type Project,
  type Sequence,
  type Track,
} from "@renderly/core";

export interface ClipboardItem {
  /** The track the clip was on, and its kind. */
  track: string;
  kind: Track["kind"];
  /** The clip as it was, with `start` relative to the earliest copied clip. */
  clip: Clip;
}

export interface ClipboardData {
  /** The project the clips came from: paste refuses another one (media ids would not match). */
  project: string;
  items: ClipboardItem[];
  /** The sequence as it was when they were copied: links to clips gone since are baked from it. */
  origin: Sequence;
  /** From the earliest start to the latest end. */
  span: number;
}

let current: ClipboardData | null = null;
const listeners = new Set<() => void>();

export const clipboard = {
  get: (): ClipboardData | null => current,
  set(data: ClipboardData | null): void {
    current = data;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const typeOf = (component: unknown) => (component as { type: string }).type;

/** The given clips of a sequence, copied; null when none of them is in it. */
export function copyClips(
  project: Project,
  sequence: Sequence,
  ids: readonly string[],
): ClipboardData | null {
  const wanted = new Set(ids);
  const items: ClipboardItem[] = [];
  for (const track of sequence.tracks)
    for (const clip of track.clips)
      if (wanted.has(clip.id))
        items.push({
          track: track.id,
          kind: track.kind,
          clip: JSON.parse(JSON.stringify(clip)) as Clip,
        });
  if (items.length === 0) return null;
  const from = Math.min(...items.map((i) => i.clip.start));
  const to = Math.max(...items.map((i) => clipEnd(i.clip)));
  for (const item of items) item.clip.start -= from;
  return { project: project.id, items, origin: sequence, span: to - from };
}

export interface PastePlan {
  /** Tracks to create first (in a transaction with the paste). */
  newTracks: { id: string; kind: Track["kind"] }[];
  command: Command;
  /** Ids of the pasted clips, to select them. */
  ids: string[];
}

/**
 * The command that pastes `data` at time `at`. Each source track maps to itself when it is still
 * in the sequence and unlocked; otherwise to another unlocked track of the same kind not already
 * used; otherwise to a new track. `id` and `group` make ids (fresh by default, fixed in tests).
 */
export function planPaste(
  sequence: Sequence,
  data: ClipboardData,
  at: number,
  mode: "overwrite" | "insert",
  id: () => string = createId,
): PastePlan {
  const sources = [...new Set(data.items.map((i) => i.track))];
  const used = new Set<string>();
  const targets = new Map<string, string>();
  const newTracks: PastePlan["newTracks"] = [];
  const kindOf = (source: string) => data.items.find((i) => i.track === source)?.kind ?? "video";
  // Tracks still there take their own clips first; the others take free tracks of their kind.
  for (const source of sources) {
    const same = sequence.tracks.find(
      (t) => t.id === source && !t.locked && t.kind === kindOf(source),
    );
    if (same) {
      used.add(same.id);
      targets.set(source, same.id);
    }
  }
  for (const source of sources) {
    if (targets.has(source)) continue;
    const kind = kindOf(source);
    let target = sequence.tracks.find((t) => t.kind === kind && !t.locked && !used.has(t.id))?.id;
    if (!target) {
      target = id();
      newTracks.push({ id: target, kind });
    }
    used.add(target);
    targets.set(source, target);
  }
  // New link groups, the same for clips that shared one.
  const groups = new Map<string, string>();
  const byTrack = new Map<string, Record<string, unknown>[]>();
  const ids = data.items.map(() => id());
  // Parents, mattes and links between copied clips follow the copies (decisions 0042 and 0044).
  const copies = remapReferences(
    data.items.map((item) => item.clip),
    new Map(data.items.map((item, i) => [item.clip.id, ids[i] as string])),
    sequence,
    data.origin,
  );
  for (const [i, item] of data.items.entries()) {
    const clip = JSON.parse(JSON.stringify(copies[i])) as Clip;
    clip.id = ids[i] as string;
    clip.start += at;
    for (const component of clip.components as Record<string, unknown>[])
      if (typeOf(component) === "link") {
        const old = String(component["group"]);
        let group = groups.get(old);
        if (!group) {
          group = id();
          groups.set(old, group);
        }
        component["group"] = group;
      }
    const target = targets.get(item.track) as string;
    byTrack.set(target, [
      ...(byTrack.get(target) ?? []),
      clip as unknown as Record<string, unknown>,
    ]);
  }
  return {
    newTracks,
    ids,
    command: {
      type: "clip.paste",
      payload: {
        mode,
        tracks: [...byTrack].map(([track, clips]) => ({ track, clips })),
      },
    },
  };
}

/** Component types a copied clip can paste onto others, with their names in the chooser. */
export const ATTRIBUTE_NAMES: Record<string, string> = {
  transform: "Transform",
  shape: "Shape",
  crop: "Crop",
  blend: "Blend mode",
  adjust: "Colour adjustments",
  lut: "Look (LUT)",
  audio: "Volume and pan",
  audioFade: "Audio fades",
  speed: "Speed",
};

/** The components of the clipboard's first clip that can be pasted as attributes. */
export function pastableAttributes(data: ClipboardData | null): string[] {
  const clip = data?.items[0]?.clip;
  if (!clip) return [];
  const types = clip.components
    .map(typeOf)
    .filter((type) => !["link", "speed", "loudness", "reverse", "remap"].includes(type));
  // Speed is the clip's own speed (and its speed component's curve and pitch setting).
  // A time remap (S9.6) belongs to its own source, and is the clip's speed.
  const timed =
    !isRemapped(clip) &&
    clip.speed > 0 &&
    (clip.speed !== 1 || clip.components.some((c) => typeOf(c) === "speed"));
  return timed ? [...types, "speed"] : types;
}

/** The `clip.pasteAttributes` command for the chosen component types. */
export function pasteAttributesCommand(
  data: ClipboardData,
  targets: readonly string[],
  types: readonly string[],
): Command | null {
  const clip = data.items[0]?.clip;
  if (!clip || targets.length === 0) return null;
  const chosen = new Set(types);
  const components: unknown[] = clip.components.filter(
    (c) =>
      chosen.has(typeOf(c)) &&
      typeOf(c) !== "link" &&
      typeOf(c) !== "speed" &&
      typeOf(c) !== "loudness",
  );
  if (chosen.has("speed") && clip.speed > 0)
    components.push(
      clip.components.find((c) => typeOf(c) === "speed") ?? { type: "speed", keepPitch: true },
    );
  if (components.length === 0) return null;
  return {
    type: "clip.pasteAttributes",
    payload: { clips: [...targets], components, speed: clip.speed },
  };
}
