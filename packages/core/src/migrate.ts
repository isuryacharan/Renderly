// Loading a stored project: check the format, refuse newer versions, upgrade older ones step by
// step, then validate. Never half-loads: the result is a valid current project or a list of
// problems, each with a path and a reason.

import { deriveId } from "./ids";
import { CURRENT_VERSION, formatPath, MARKER_COLORS, projectSchema, type Project } from "./schema";

export interface Problem {
  /** Where in the document, e.g. `sequences[0].tracks[1].clips[2].start`; empty for the root. */
  path: string;
  message: string;
}

export type MigrateResult =
  | { ok: true; project: Project }
  | { ok: false; reason: "invalid"; problems: Problem[] }
  /** Made by a newer version of the app: refused, never half-loaded. */
  | { ok: false; reason: "newer"; version: number };

/**
 * One pure function per stored version: upgrades a version-N document to version N + 1.
 * Each must be small and tested. They never change their input.
 */
type Upgrade = (document: Record<string, unknown>) => Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Applies `change` to every component of every clip, returning a new document. */
function mapComponents(
  document: Record<string, unknown>,
  change: (
    component: Record<string, unknown>,
    clip: Record<string, unknown>,
    index: number,
  ) => Record<string, unknown>,
): Record<string, unknown> {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...document,
    sequences: list(document["sequences"]).map((sequence: unknown) =>
      !isObject(sequence)
        ? sequence
        : {
            ...sequence,
            tracks: list(sequence["tracks"]).map((track: unknown) =>
              !isObject(track)
                ? track
                : {
                    ...track,
                    clips: list(track["clips"]).map((clip: unknown) =>
                      !isObject(clip)
                        ? clip
                        : {
                            ...clip,
                            components: list(clip["components"]).map((c: unknown, k: number) =>
                              isObject(c) ? change(c, clip, k) : c,
                            ),
                          },
                    ),
                  },
            ),
          },
    ),
  };
}

const pair = (value: unknown) => (typeof value === "number" ? [value, value] : value);

/** 1 → 2: the transform's `scale` becomes per axis, [s, s], and so do its scale keyframes. */
export function upgrade1to2(document: Record<string, unknown>): Record<string, unknown> {
  return mapComponents(document, (component) => {
    if (component["type"] !== "transform") return component;
    const next: Record<string, unknown> = { ...component };
    if ("scale" in component) next["scale"] = pair(component["scale"]);
    const keys = component["keys"];
    if (isObject(keys) && Array.isArray(keys["scale"]))
      next["keys"] = {
        ...keys,
        scale: keys["scale"].map((key: unknown) =>
          isObject(key) ? { ...key, v: pair(key["v"]) } : key,
        ),
      };
    return next;
  });
}

/**
 * 2 → 3: every transform says how it fits (`fit`, "fit" as before), and every sequence has a
 * background (black, as before). Blend and crop components and speed 0 are new, not changed.
 */
export function upgrade2to3(document: Record<string, unknown>): Record<string, unknown> {
  const next = mapComponents(document, (component) =>
    component["type"] === "transform" && !("fit" in component)
      ? { ...component, fit: "fit" }
      : component,
  );
  const sequences = next["sequences"];
  return {
    ...next,
    sequences: Array.isArray(sequences)
      ? sequences.map((sequence: unknown) =>
          isObject(sequence) && !("background" in sequence)
            ? { ...sequence, background: { kind: "color", color: "#000000", blur: 0.5 } }
            : sequence,
        )
      : sequences,
  };
}

/**
 * 3 → 4: every track has a `solo` flag (off) and every media item's audio says how many streams
 * it has (one). Audio, fade and link components are new, not changed.
 */
export function upgrade3to4(document: Record<string, unknown>): Record<string, unknown> {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...document,
    media: list(document["media"]).map((media: unknown) =>
      isObject(media) && isObject(media["audio"]) && !("streams" in media["audio"])
        ? { ...media, audio: { ...media["audio"], streams: 1 } }
        : media,
    ),
    sequences: list(document["sequences"]).map((sequence: unknown) =>
      !isObject(sequence)
        ? sequence
        : {
            ...sequence,
            tracks: list(sequence["tracks"]).map((track: unknown) =>
              isObject(track) && !("solo" in track) ? { ...track, solo: false } : track,
            ),
          },
    ),
  };
}

/**
 * 4 → 5: nothing stored changes. The `speed` component (keep pitch, speed curves) is new, and
 * clips at speeds other than 0 and 1, which played nothing before, now play.
 */
export function upgrade4to5(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 5 → 6: every project lists the colour lookup tables it uses (none yet), after its media. The
 * `adjust` and `lut` components and adjustment layers are new, not changed.
 */
export function upgrade5to6(document: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    next[key] = value;
    if (key === "media" && !("luts" in document)) next["luts"] = [];
  }
  if (!("luts" in next)) next["luts"] = [];
  return next;
}

/**
 * 6 → 7: nothing stored changes. The `mask` and `chromaKey` components are new; clips without
 * them look as before.
 */
export function upgrade6to7(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 7 → 8 (S2.9, editing depth): every marker has a `note` (empty), and a marker colour that is not
 * one of MARKER_COLORS becomes "accent" (only "accent" was ever written). Clip colour labels and a
 * sequence's in and out marks (`range`) are new and optional, not changed.
 */
export function upgrade7to8(document: Record<string, unknown>): Record<string, unknown> {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const colors: readonly unknown[] = MARKER_COLORS;
  return {
    ...document,
    sequences: list(document["sequences"]).map((sequence: unknown) =>
      !isObject(sequence)
        ? sequence
        : {
            ...sequence,
            markers: list(sequence["markers"]).map((marker: unknown) =>
              !isObject(marker)
                ? marker
                : {
                    ...marker,
                    color: colors.includes(marker["color"] ?? "accent")
                      ? (marker["color"] ?? "accent")
                      : "accent",
                    note: typeof marker["note"] === "string" ? marker["note"] : "",
                  },
            ),
          },
    ),
  };
}

/**
 * 8 → 9 (S3.2, the pack runtime): nothing stored changes. The `effect` component is new, and the
 * project's `packs` list (always there, always empty until now) starts to hold the packs effects
 * use.
 */
export function upgrade8to9(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 9 → 10 (S3.3, transitions): nothing stored changes. The `transitionOut` component is new; the
 * packs a transition uses are pinned in the project's `packs` like an effect's.
 */
export function upgrade9to10(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 10 → 11 (masks get a circle): nothing stored changes. `circle` is a new mask shape, round in
 * pixels on a picture of any shape; older projects have none.
 */
export function upgrade10to11(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 11 → 12 (S3.10, more item types): nothing stored changes. Clips may now be stickers (a
 * `sticker` naming a pack item, on a video track); older projects have none.
 */
export function upgrade11to12(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 12 → 13 (S4.3, S4.5, text): nothing stored changes. Text tracks may now hold text clips (no
 * source, a `text` component and optionally a `textAnimation` component); older projects have
 * none, and their text tracks were always empty.
 */
export function upgrade12to13(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 13 → 14 (S4.6, captions): nothing stored changes. Text tracks may now be caption tracks
 * (`captions: true`) holding caption clips (a `captions` component); older projects have none.
 */
export function upgrade13to14(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 14 → 15 (S4.2, fonts): projects gain a `fonts` list, the faces kept in the project's fonts/
 * folder. Older projects have none.
 */
export function upgrade14to15(document: Record<string, unknown>): Record<string, unknown> {
  return "fonts" in document ? { ...document } : { ...document, fonts: [] };
}

/**
 * 15 → 16 (S4.8, caption styles): nothing stored changes. A caption clip may now name its style
 * (a `captionStyle` component: a pack item, pinned unless `builtin.`); older caption clips have
 * none and draw in the default caption style.
 */
export function upgrade15to16(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 16 → 17 (caption looks): nothing stored changes. A caption clip may now hold a `captionLook`
 * component, its own text style and placement changes over its caption style; older caption clips
 * have none and draw exactly as their style says.
 */
export function upgrade16to17(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 17 → 18 (image backgrounds, mask shapes, strokes and shadows): nothing stored changes. A
 * sequence's background may now be a picture in the project's images/ folder, and a mask gains
 * star, heart, polygon and text shapes, a stroke and a shadow; older masks get them at their
 * defaults (none), so they draw exactly as before.
 */
export function upgrade17to18(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 18 → 19 (key behaviours, S5.2): nothing stored changes. A key list's first key may now carry
 * `before` and its last key `after` (loop, ping-pong or continue), and a key may lie before its
 * clip's start; older lists have neither and hold their end values exactly as before.
 */
export function upgrade18to19(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 19 → 20 (layout tools, S5.5): every sequence gains an empty list of guides. Clips may now hold
 * markers on their own source time; older clips have none (the field is left out).
 */
export function upgrade19to20(document: Record<string, unknown>): Record<string, unknown> {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...document,
    sequences: list(document["sequences"]).map((sequence: unknown) =>
      isObject(sequence) && !("guides" in sequence) ? { ...sequence, guides: [] } : sequence,
    ),
  };
}

/**
 * 20 → 21 (curves, HSL and colour wheels, S6.1-S6.3): nothing stored changes. A picture clip or
 * an adjustment layer may now hold `curves`, `hsl` and `wheels` components; older clips have none
 * and grade exactly as before.
 */
export function upgrade20to21(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 21 → 22 (separated pairs, S5.3): nothing stored changes. A transform may now name pairs keyed
 * per axis in `separated`; older transforms have none, so every pair stays keyed whole.
 */
export function upgrade21to22(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 22 → 23 (motion paths, S5.4): nothing stored changes. Keys may now carry spatial tangents
 * (`pathIn`, `pathOut`) and a transform `autoOrient`; older projects have neither, so every path
 * stays straight and no layer turns with its motion.
 */
export function upgrade22to23(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 23 → 24 (S5.6, motion blur): every sequence gains `motionBlur`, a shutter of 180° and 8 samples.
 * Clips' transforms gain `motionBlur`, off, so every clip draws exactly as before.
 */
export function upgrade23to24(document: Record<string, unknown>): Record<string, unknown> {
  const sequences = document["sequences"];
  if (!Array.isArray(sequences)) return { ...document };
  return {
    ...document,
    sequences: sequences.map((sequence: unknown) =>
      isObject(sequence) && !("motionBlur" in sequence)
        ? { ...sequence, motionBlur: { shutter: 180, samples: 8 } }
        : sequence,
    ),
  };
}

/**
 * 24 → 25 (loudness, S8.1): nothing stored changes. A clip may now hold a `loudness` component and
 * a sequence a `loudness` normalisation of its master; older projects have neither, so every mix
 * plays exactly as before.
 */
export function upgrade24to25(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 25 → 26 (audio effect chains, S8.2): nothing stored changes. Clips may now hold `audioEq`,
 * `audioCompressor` and `audioLimiter` components, tracks `audioEffects` and sequences
 * `masterEffects`; older projects have none, so every mix plays exactly as before.
 */
export function upgrade25to26(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 26 → 27 (parenting and nulls, S7.3, decision 0042): nothing stored changes. A transform may now
 * name a `parent` and an effect-track clip may be a null; older projects have neither, so every
 * frame is as before.
 */
export function upgrade26to27(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/** The id version 28 gives a clip's `n`th mask (from 0), derived from the clip's id. */
export const upgradedMaskId = (clip: string, n: number) => deriveId(`${clip}mask${n}`);

/**
 * Version 27 → 28 (S7.5, decision 0042): masks get ids and a combining mode, and a clip may hold
 * several and a `matte`. Each existing mask gets an id derived from its clip's and the mode
 * `add`; one mask added over nothing is that mask, so every picture is as before.
 */
export function upgrade27to28(document: Record<string, unknown>): Record<string, unknown> {
  return mapComponents(document, (component, clip, k) => {
    if (component["type"] !== "mask") return component;
    const list = Array.isArray(clip["components"]) ? (clip["components"] as unknown[]) : [];
    const n = list.slice(0, k).filter((c) => isObject(c) && c["type"] === "mask").length;
    return {
      ...component,
      id: component["id"] ?? upgradedMaskId(String(clip["id"]), n),
      mode: component["mode"] ?? "add",
    };
  });
}

/**
 * 28 → 29 (camera layer, S7.4, decision 0043): nothing stored changes. An effect-track clip may
 * now be a camera; older projects have none, so every frame is as before.
 */
export function upgrade28to29(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 29 → 30 (property links, S7.6, decision 0044): nothing stored changes. A component may now hold
 * `exprs` beside its `keys`, and a text clip a `counter`; older projects have neither, so every
 * frame and every mix is as before.
 */
export function upgrade29to30(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 30 → 31 (reverse and retime, S9.5, decision 0052): nothing stored changes. Clips may now hold a
 * `reverse` and a `retime` component; older clips have neither, so every frame is as before.
 */
export function upgrade30to31(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 31 → 32 (time remap, S9.6, decision 0056): nothing stored changes. Clips may now hold a `remap`
 * component; older clips have none, so every frame is as before.
 */
export function upgrade31to32(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 32 → 33 (images as media, decision 0064): nothing stored changes. A media item may now be an
 * `image`; older projects have none, so every frame is as before.
 */
export function upgrade32to33(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 33 → 34 (noise reduction and ducking, S8.3, decision 0053): nothing stored changes. Audio chains
 * may now hold an `audioNoise` node and an `audio` component an `unducked` volume; older projects
 * have neither, so every mix is as before.
 */
export function upgrade33to34(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 34 → 35 (cut-outs, S11.1, decision 0059): nothing stored changes. Clips may now hold a `cutout`
 * component; older clips have none, so every frame is as before.
 */
export function upgrade34to35(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 35 → 36 (generators, S12.1, decision 0061): nothing stored changes. Clips may now hold a
 * `generator` component; older clips have none, so every frame is as before.
 */
export function upgrade35to36(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

/**
 * 36 → 37 (shapes, S10.3, decision 0058): nothing stored changes. Clips may now hold a `shape`
 * component; older clips have none, so every frame is as before.
 */
export function upgrade36to37(document: Record<string, unknown>): Record<string, unknown> {
  return { ...document };
}

const UPGRADES: Record<number, Upgrade> = {
  1: upgrade1to2,
  2: upgrade2to3,
  3: upgrade3to4,
  4: upgrade4to5,
  5: upgrade5to6,
  6: upgrade6to7,
  7: upgrade7to8,
  8: upgrade8to9,
  9: upgrade9to10,
  10: upgrade10to11,
  11: upgrade11to12,
  12: upgrade12to13,
  13: upgrade13to14,
  14: upgrade14to15,
  15: upgrade15to16,
  16: upgrade16to17,
  17: upgrade17to18,
  18: upgrade18to19,
  19: upgrade19to20,
  20: upgrade20to21,
  21: upgrade21to22,
  22: upgrade22to23,
  23: upgrade23to24,
  24: upgrade24to25,
  25: upgrade25to26,
  26: upgrade26to27,
  27: upgrade27to28,
  28: upgrade28to29,
  29: upgrade29to30,
  30: upgrade30to31,
  31: upgrade31to32,
  32: upgrade32to33,
  33: upgrade33to34,
  34: upgrade34to35,
  35: upgrade35to36,
  36: upgrade36to37,
};

export function migrate(raw: unknown): MigrateResult {
  const invalid = (path: string, message: string): MigrateResult => ({
    ok: false,
    reason: "invalid",
    problems: [{ path, message }],
  });
  if (!isObject(raw)) return invalid("", "must be a JSON object");
  if (raw["format"] !== "renderly") return invalid("format", 'must be "renderly"');
  const version = raw["version"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return invalid("version", "must be a whole number from 1");
  }
  if (version > CURRENT_VERSION) return { ok: false, reason: "newer", version };

  let document = raw;
  for (let v = version; v < CURRENT_VERSION; v++) {
    const upgrade = UPGRADES[v];
    if (!upgrade) return invalid("version", `has no upgrade from version ${v}`);
    document = { ...upgrade(document), version: v + 1 };
  }

  const result = projectSchema().safeParse(document);
  if (!result.success) {
    return {
      ok: false,
      reason: "invalid",
      problems: result.error.issues.map((issue) => ({
        path: formatPath(issue.path),
        message: issue.message,
      })),
    };
  }
  return { ok: true, project: result.data };
}

/** Parses project.json text. JSON syntax errors come back as a problem at the root. */
export function parseProject(text: string): MigrateResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      reason: "invalid",
      problems: [
        {
          path: "",
          message: `is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return migrate(raw);
}

/**
 * Project → project.json text: two-space indentation, fields in schema order, a final newline.
 * A document that came out of `parseProject` serialises to the same bytes it was read from, as
 * long as it was written this way and every default was present.
 */
export function serialiseProject(project: Project): string {
  return `${JSON.stringify(project, null, 2)}\n`;
}
