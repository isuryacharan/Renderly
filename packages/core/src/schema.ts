// Project schema (version in CURRENT_VERSION). Defined once here: the runtime validator and the generated JSON
// Schema (docs/schema/) both come from it. Field order here is the order in which a project is
// written, so a canonical document round-trips byte for byte.
//
// Times are integer flicks. Rates are exact [numerator, denominator] pairs.

import { z } from "./zod";
import { componentSchema, registryVersion } from "./components";
import { ID_PATTERN } from "./ids";
import { shapeProblems, type GraphShape } from "./shape";
import { textComponentProblems } from "./text";
import { TEXT_ANIMATION_SLOTS } from "./text-schema";
import { LoudnessNormalisation } from "./loudness-schema";
import { AUDIO_EFFECT_TYPES, AudioChain } from "./audio-effects-schema";
import { isMediaRate, isSupportedRate, MEDIA_SAMPLE_RATES, SUPPORTED_SAMPLE_RATES } from "./time";
import { linkProblems } from "./links";
import { referenceProblems } from "./references";
import { remapProblem } from "./remap";

export const CURRENT_VERSION = 37;

/**
 * Colour labels for clips and markers (version 8). Each has a token, `label-<name>`, for drawing;
 * markers may also be "accent", the default.
 */
export const LABEL_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];
export const MARKER_COLORS = ["accent", ...LABEL_COLORS] as const;
export type MarkerColor = (typeof MARKER_COLORS)[number];

export const Id = z.string().regex(ID_PATTERN, "must be a 16-character id");
export const Flicks = z.int().min(0);
const Duration = z.int().positive();

const Rate = z
  .tuple([z.int().positive(), z.int().positive()])
  .refine((rate) => isSupportedRate(rate), "is not a supported frame rate");

const SampleRate = z
  .int()
  .refine((rate) => (SUPPORTED_SAMPLE_RATES as readonly number[]).includes(rate), {
    message: `must be one of ${SUPPORTED_SAMPLE_RATES.join(", ")}`,
  });

/** A source file's own rates: wider than a sequence's (see MEDIA_RATES in time.ts). */
const MediaRate = z
  .tuple([z.int().positive(), z.int().positive()])
  .refine((rate) => isMediaRate(rate), "is not a supported source frame rate");

const MediaSampleRate = z
  .int()
  .refine((rate) => (MEDIA_SAMPLE_RATES as readonly number[]).includes(rate), {
    message: `must be one of ${MEDIA_SAMPLE_RATES.join(", ")}`,
  });

/**
 * A pack the project's effects use (version 9 puts it to use): `id@version` pinned with the
 * pack's content hash, so a project keeps the exact pack it was made with (AGENTS rule 7).
 */
export const PackRef = z.strictObject({
  id: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be a semantic version"),
  hash: z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash"),
});

/** The picture formats an image media item may have. An SVG is kept as the PNG drawn from it. */
export const IMAGE_FORMATS = ["png", "jpeg", "webp", "avif", "gif"] as const;

const mediaObject = z.strictObject({
  id: Id,
  name: z.string().min(1),
  /** "handle": linked by a stored file handle; "copy": a file inside the project folder. */
  link: z.enum(["handle", "copy"]),
  path: z.string().min(1),
  /** Identifies the file when relinking: size, last-modified time and a hash of its head. */
  fingerprint: z.strictObject({
    size: z.int().min(0),
    modified: z.int().min(0),
    head: z.string().min(1),
  }),
  /** The file's length; an image's has none of its own, so it is the length a new clip gets. */
  duration: Duration,
  /**
   * An image (version 33, decision 0064): a still picture, or an animated one that loops. Its
   * clips go on video tracks and read it at any source time. An image has no `video` or `audio`.
   */
  image: z
    .strictObject({
      /** Size as shown: the file's own orientation (EXIF) is applied. */
      width: z.int().positive(),
      height: z.int().positive(),
      format: z.enum(IMAGE_FORMATS),
      /** Frames of an animated picture and how long one loop of them lasts; a still has neither. */
      animation: z.strictObject({ frames: z.int().min(2), loop: Duration }).optional(),
    })
    .optional(),
  video: z
    .strictObject({
      width: z.int().positive(),
      height: z.int().positive(),
      fps: MediaRate,
      codec: z.string().min(1),
      rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
    })
    .optional(),
  audio: z
    .strictObject({
      sampleRate: MediaSampleRate,
      channels: z.int().min(1).max(32),
      codec: z.string().min(1),
      /** Audio streams in the file (version 4); a clip's `audio` component picks one. */
      streams: z.int().min(1).default(1),
    })
    .optional(),
});

export const Media = mediaObject.refine(
  (item) => item.image === undefined || (item.video === undefined && item.audio === undefined),
  { path: ["image"], message: "an image has no `video` or `audio`" },
);

/** One clip, for the component types registered so far (build it when it is needed). */
export function clipSchema() {
  return z
    .strictObject({
      id: Id,
      /**
       * The source: a media item, or another sequence (a compound clip). A clip with neither is an
       * adjustment layer (version 6): it sits on an effect track and grades everything below it.
       */
      media: Id.optional(),
      sequence: Id.optional(),
      /**
       * A sticker (version 12): the clip shows a pack's sticker item instead of media. Its source
       * time runs from `in` as a media clip's does, with no end: an animated sticker loops.
       */
      sticker: StickerRef.optional(),
      start: Flicks,
      duration: Duration,
      /** Source time at the clip's start. */
      in: Flicks,
      /**
       * Source time per timeline time; with a speed curve (the `speed` component, version 5) its
       * average, source span / duration. 0 holds the frame at `in`: a freeze frame.
       */
      speed: z.number().min(0).default(1),
      enabled: z.boolean().default(true),
      /** A colour label (version 8); none when left out. */
      label: z.enum(LABEL_COLORS).optional(),
      /**
       * Clip markers (version 20, S5.5): marks on the clip's own source time (`t`), so they move
       * with the clip and stay on the same moment of its footage through trims, splits and speed
       * changes; a clip shows the ones inside the source it plays. Left out when there are none;
       * kept sorted by `t`; ids are unique within the clip.
       */
      markers: z.array(Marker).optional(),
      components: z.array(componentSchema()).default([]),
    })
    .refine((clip) => clip.media === undefined || clip.sequence === undefined, {
      message: "cannot have both `media` and `sequence`",
    })
    .refine((clip) => clip.sticker === undefined || (!clip.media && !clip.sequence), {
      message: "a sticker has no `media` or `sequence`",
    });
}

/**
 * A sticker clip's picture (version 12, S3.10): a `sticker` item of a pack, named as an effect's
 * item is. A pack other than the app's own (`builtin.`) is pinned in the project's `packs`.
 */
export const StickerRef = z.strictObject({
  pack: z.string().min(1).max(64),
  item: z.string().min(1).max(64),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be a semantic version"),
});

function trackSchema() {
  return z.strictObject({
    id: Id,
    kind: z.enum(["video", "audio", "text", "effect"]),
    name: z.string().default(""),
    locked: z.boolean().default(false),
    hidden: z.boolean().default(false),
    muted: z.boolean().default(false),
    /** When any track of the sequence is soloed, only soloed tracks sound (version 4). */
    solo: z.boolean().default(false),
    /** Clips on a magnetic track stay contiguous (S1.3). */
    magnetic: z.boolean().default(false),
    /**
     * A caption track (version 13, S4.6): a text track whose clips are caption clips (captions.ts).
     * Left out on every other track.
     */
    captions: z.literal(true).optional(),
    /**
     * The track's audio effects (version 26, S8.2): run in order on the sum of its clips' sound,
     * before the master. Audio and video tracks only; absent is none.
     */
    audioEffects: AudioChain.optional(),
    clips: z.array(clipSchema()).default([]),
  });
}

/**
 * A picture kept in the project folder (version 18): `file` is its path there, images/<name>,
 * and `name` the name of the file it was copied from (shown to people).
 */
export const ProjectImage = z.strictObject({
  file: z.string().regex(/^images\/[A-Za-z0-9][A-Za-z0-9._-]*$/, "must be a file in images/"),
  name: z.string().min(1).max(256),
});

/**
 * What fills the canvas behind the clips (schema version 3): a colour, or the bottom clip at the
 * playhead blurred to fill the frame (`blur` 0 to 1 sets how much), or (version 18) a still
 * picture kept in the project folder, magnified to cover the frame (`image`). `color` is
 * `#rrggbb` and is also what shows where there is no clip, under the picture's transparent parts,
 * and while the picture loads; an `image` background without a picture shows the colour.
 */
export const Background = z.strictObject({
  kind: z.enum(["color", "blur", "image"]).default("color"),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "must be a colour like #1a2b3c")
    .default("#000000"),
  blur: z.number().min(0).max(1).default(0.5),
  image: ProjectImage.optional(),
});

/**
 * Motion blur on transforms (version 24, decision 0039): how long the shutter stays open, as an
 * angle in whole degrees (360 is a whole frame; 180, half a frame, is the default), and how many
 * placements an export averages per frame. Preview at Full quality takes as many; lower preview
 * qualities take fewer. Clips blur only when their transform's `motionBlur` is on.
 */
export const MotionBlur = z.strictObject({
  shutter: z.int().min(1).max(720).default(180),
  samples: z.int().min(2).max(16).default(8),
});

/**
 * A colour lookup table the project uses (version 6): a `.cube` file kept in the project folder
 * at `file`, `size` points along each axis. Clips use it through a `lut` component.
 */
export const Lut = z.strictObject({
  id: Id,
  name: z.string().min(1),
  size: z.int().min(2).max(65),
  file: z.string().regex(/^luts\/[^/]+\.cube$/, "must be luts/<name>.cube"),
});

/** Font categories of the catalogue; substitution keeps a missing font's category (S4.2). */
export const FONT_CATEGORIES = [
  "Display",
  "Handwriting",
  "Monospace",
  "Sans Serif",
  "Serif",
] as const;

/**
 * One file of a project font (version 13): sfnt bytes (TrueType or OpenType) kept in the project
 * folder at `file`. A catalogue font is split by script, so one face may have several files, each
 * covering the characters in `unicodeRange` (CSS syntax); a local font is one file, `subset` "all".
 */
export const FontFile = z.strictObject({
  /** Which part of the font: a catalogue subset ("latin", "arabic", "japanese-12") or "all". */
  subset: z.string().regex(/^[a-z0-9-]+$/, "must be lowercase letters, digits and hyphens"),
  unicodeRange: z.string().optional(),
  file: z.string().regex(/^fonts\/[^/]+\.(ttf|otf)$/, "must be fonts/<name>.ttf or .otf"),
  /** SHA-256 of the file, so a copy from anywhere else can be checked against the saved one. */
  hash: z.string().regex(/^sha256-[0-9a-f]{64}$/, "must be sha256-<64 hex digits>"),
});

/**
 * A font face the project uses (version 13): a family in one style, saved in the project folder
 * so the project renders the same offline and years later. A variable face lists its axes'
 * ranges; `weight` is then its default instance.
 */
export const ProjectFontFace = z.strictObject({
  id: Id,
  family: z.string().min(1),
  /** "google": from the font catalogue (its own or a mirror); "local": a file the user added. */
  source: z.enum(["google", "local"]),
  weight: z.int().min(1).max(1000),
  italic: z.boolean(),
  axes: z
    .record(z.string().regex(/^[A-Za-z0-9]{4}$/), z.tuple([z.number(), z.number()]))
    .optional(),
  /** The catalogue's category, which a substitute keeps when the font is missing. */
  category: z.enum(FONT_CATEGORIES).optional(),
  files: z.array(FontFile).min(1),
});

export const Marker = z.strictObject({
  id: Id,
  t: Flicks,
  name: z.string().default(""),
  /** One of MARKER_COLORS (version 8; any string before). */
  color: z.enum(MARKER_COLORS).default("accent"),
  /** Free text (version 8). */
  note: z.string().default(""),
});

/**
 * The sequence's in and out marks (version 8): the part an export renders by default. Either may
 * be left out (from the start, to the end); with both, `in` comes before `out`.
 */
export const Range = z
  .strictObject({ in: Flicks.optional(), out: Flicks.optional() })
  .refine((r) => r.in === undefined || r.out === undefined || r.in < r.out, {
    message: "`in` must come before `out`",
  });

/**
 * A guide over the picture (version 20, S5.5): an `x` guide is a vertical line at `at` of the
 * frame's width from its left edge, a `y` guide a horizontal line at `at` of its height from the
 * top. Fractions, so a new canvas size keeps every guide where it was relative to the frame.
 */
export const Guide = z.strictObject({
  id: Id,
  axis: z.enum(["x", "y"]),
  at: z.number().min(0).max(1),
});

/** One sequence, for the component types registered so far (build it when it is needed). */
export function sequenceSchema() {
  return z.strictObject({
    id: Id,
    name: z.string().min(1),
    width: z.int().min(16).max(16384),
    height: z.int().min(16).max(16384),
    fps: Rate,
    sampleRate: SampleRate.default(48_000),
    background: Background.default(() => ({ kind: "color" as const, color: "#000000", blur: 0.5 })),
    motionBlur: MotionBlur.default(() => ({ shutter: 180, samples: 8 })),
    /** The master's loudness normalisation (version 25, S8.1), set by `loudness.normalizeMaster`. */
    loudness: LoudnessNormalisation.optional(),
    /** The master's audio effects (version 26, S8.2), after the master's loudness gain. */
    masterEffects: AudioChain.optional(),
    tracks: z.array(trackSchema()).default([]),
    markers: z.array(Marker).default([]),
    /** Guides over the picture (version 20, S5.5), in the order they were added. */
    guides: z.array(Guide).default([]),
    range: Range.optional(),
  });
}

function buildProjectSchema() {
  return z
    .strictObject({
      format: z.literal("renderly"),
      version: z.literal(CURRENT_VERSION),
      id: Id,
      name: z.string().min(1),
      /** Increases on every change; the automation contract's `expectedRevision` checks it. */
      revision: z.int().min(0),
      packs: z.array(PackRef).default([]),
      media: z.array(Media).default([]),
      luts: z.array(Lut).default([]),
      /** Fonts the project uses (version 13), kept in its fonts/ folder. */
      fonts: z.array(ProjectFontFace).default([]),
      sequences: z.array(sequenceSchema()).min(1),
    })
    .superRefine((project, ctx) => {
      // What a schema cannot say: ids are unique, and references point at something.
      const seen = new Map<string, string>();
      const claim = (id: string, path: (string | number)[]) => {
        const first = seen.get(id);
        if (first)
          ctx.addIssue({
            code: "custom",
            path: [...path, "id"],
            message: `duplicates the id at ${first}`,
          });
        else seen.set(id, formatPath([...path, "id"]));
      };
      const mediaIds = new Set(project.media.map((m) => m.id));
      const lutIds = new Set(project.luts.map((l) => l.id));
      const packKeys = new Set<string>();
      project.packs.forEach((pack, i) => {
        if (packKeys.has(packKey(pack)))
          ctx.addIssue({
            code: "custom",
            path: ["packs", i],
            message: `lists ${pack.id}@${pack.version} twice`,
          });
        packKeys.add(packKey(pack));
      });
      project.luts.forEach((l, i) => claim(l.id, ["luts", i]));
      const faces = new Map<string, number>();
      const fontFiles = new Set<string>();
      project.fonts.forEach((face, i) => {
        claim(face.id, ["fonts", i]);
        const style = `${face.family.toLowerCase()}/${face.weight}/${face.italic}`;
        if (faces.has(style))
          ctx.addIssue({
            code: "custom",
            path: ["fonts", i],
            message: `repeats the face at fonts[${faces.get(style)}]`,
          });
        else faces.set(style, i);
        const subsets = new Set<string>();
        face.files.forEach((file, f) => {
          if (subsets.has(file.subset) || fontFiles.has(file.file))
            ctx.addIssue({
              code: "custom",
              path: ["fonts", i, "files", f],
              message: "repeats a subset or file",
            });
          subsets.add(file.subset);
          fontFiles.add(file.file);
        });
      });
      const sequenceIds = new Set(project.sequences.map((s) => s.id));
      project.media.forEach((m, i) => claim(m.id, ["media", i]));
      project.sequences.forEach((sequence, s) => {
        claim(sequence.id, ["sequences", s]);
        // Parents, nulls and mattes (S7.3, S7.5, decision 0042).
        for (const problem of referenceProblems(sequence))
          ctx.addIssue({
            code: "custom",
            path: ["sequences", s, ...problem.path],
            message: problem.message,
          });
        // Expressions and links (S7.6, decision 0044).
        for (const problem of linkProblems(sequence))
          ctx.addIssue({
            code: "custom",
            path: ["sequences", s, ...problem.path],
            message: problem.message,
          });
        sequence.markers.forEach((marker, m) => claim(marker.id, ["sequences", s, "markers", m]));
        sequence.guides.forEach((guide, g) => claim(guide.id, ["sequences", s, "guides", g]));
        sequence.tracks.forEach((track, t) => {
          claim(track.id, ["sequences", s, "tracks", t]);
          if (track.captions && track.kind !== "text")
            ctx.addIssue({
              code: "custom",
              path: ["sequences", s, "tracks", t, "captions"],
              message: "only a text track can be a caption track",
            });
          track.clips.forEach((clip, c) => {
            const path = ["sequences", s, "tracks", t, "clips", c];
            claim(clip.id, path);
            // Clip markers' ids are unique within their clip only: a split or a paste copies
            // them with the clip, and each copy shows the ones inside its own source range.
            const markerIds = new Set<string>();
            clip.markers?.forEach((marker, m) => {
              if (markerIds.has(marker.id))
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "markers", m, "id"],
                  message: "repeats a marker id of this clip",
                });
              markerIds.add(marker.id);
            });
            if (clip.media !== undefined && !mediaIds.has(clip.media)) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "media"],
                message: "refers to no media item",
              });
            }
            if (clip.sequence !== undefined && !sequenceIds.has(clip.sequence)) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "sequence"],
                message: "refers to no sequence",
              });
            }
            if (clip.sticker !== undefined) {
              const sticker = clip.sticker;
              if (track.kind !== "video")
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "sticker"],
                  message: "is a sticker: it goes on a video track",
                });
              if (!sticker.pack.startsWith("builtin.") && !packKeys.has(packKey(sticker)))
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "sticker", "pack"],
                  message: `refers to ${sticker.pack}@${sticker.version}, which is not in the project's packs`,
                });
            }
            // A generator clip (version 36): one `generator` component, its only source.
            const generators = (clip.components as { type: string }[]).filter(
              (c) => c.type === "generator",
            ).length;
            const bare =
              clip.media === undefined && clip.sequence === undefined && clip.sticker === undefined;
            if (generators > 0) {
              const problem =
                track.kind !== "video"
                  ? "is a generator clip: it goes on a video track"
                  : !bare
                    ? "is a generator clip: it has no other source"
                    : generators > 1
                      ? "has more than one generator: a clip has one"
                      : null;
              if (problem) ctx.addIssue({ code: "custom", path, message: problem });
            }
            const sourceless = bare && generators === 0;
            // A shape clip (version 37): no source, on a video track.
            const shape = (clip.components as { type: string }[]).some((c) => c.type === "shape");
            if (shape && (!sourceless || track.kind !== "video"))
              ctx.addIssue({
                code: "custom",
                path,
                message: "has a shape: it goes on a video track, without a source",
              });
            const captions = (clip.components as { type: string }[]).some(
              (c) => c.type === "captions",
            );
            if (captions !== (track.captions === true) || (track.captions && !sourceless)) {
              ctx.addIssue({
                code: "custom",
                path,
                message: track.captions
                  ? "is on a caption track: only caption clips go there"
                  : "is a caption clip: it goes on a caption track",
              });
            } else if (track.kind === "text") {
              // A text track holds text clips (version 13): no source.
              if (!sourceless)
                ctx.addIssue({
                  code: "custom",
                  path,
                  message: "is on a text track: only text clips go there",
                });
            } else if (!shape && sourceless !== (track.kind === "effect")) {
              ctx.addIssue({
                code: "custom",
                path,
                message: sourceless
                  ? "is an adjustment layer: it goes on an effect track"
                  : "is on an effect track: only adjustment layers go there",
              });
            }
            const effectIds = new Set<string>();
            const maskIds = new Set<string>();
            const masks = clip.components.filter(
              (c) => (c as { type: string }).type === "mask",
            ).length;
            clip.components.forEach((component, k) => {
              // Several masks (version 28): each names itself, once on the clip.
              if ((component as { type: string }).type === "mask") {
                const id = (component as { id?: string }).id;
                if (id === undefined && masks > 1)
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "id"],
                    message: "needs an id: the clip has more than one mask",
                  });
                else if (id !== undefined && maskIds.has(id))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "id"],
                    message: "names another mask of the clip",
                  });
                if (id !== undefined) maskIds.add(id);
              }
              const lut = (component as { type: string; lut?: string }).lut;
              if ((component as { type: string }).type === "lut" && lut && !lutIds.has(lut))
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "components", k, "lut"],
                  message: "refers to no LUT of the project",
                });
              if ((component as { type: string }).type === "transitionOut") {
                const transition = component as { pack: string; version: string };
                if (!transition.pack.startsWith("builtin.") && !packKeys.has(packKey(transition)))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "pack"],
                    message: `refers to ${transition.pack}@${transition.version}, which is not in the project's packs`,
                  });
              }
              const type = (component as { type: string }).type;
              if (type === "captionStyle") {
                // A caption clip's style (version 16): on caption clips only, its pack pinned.
                const style = component as { pack: string; version: string };
                if (!captions)
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "type"],
                    message: "is a caption style: it goes on a caption clip",
                  });
                if (!style.pack.startsWith("builtin.") && !packKeys.has(packKey(style)))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "pack"],
                    message: `refers to ${style.pack}@${style.version}, which is not in the project's packs`,
                  });
              }
              if (type === "captionLook" && !captions)
                // A caption clip's own look (version 17): on caption clips only.
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "components", k, "type"],
                  message: "is a caption look: it goes on a caption clip",
                });
              if (type === "shape")
                for (const problem of shapeProblems(component as unknown as GraphShape))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, ...problem.path],
                    message: problem.message,
                  });
              if (type === "text" || type === "textAnimation") {
                for (const problem of textComponentProblems(component, track.kind))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, ...problem.path],
                    message: problem.message,
                  });
                if (type === "textAnimation")
                  for (const slot of TEXT_ANIMATION_SLOTS) {
                    const use = (component as Record<string, { pack?: string; version?: string }>)[
                      slot
                    ];
                    if (
                      use?.pack !== undefined &&
                      !use.pack.startsWith("builtin.") &&
                      !packKeys.has(packKey({ pack: use.pack, version: use.version ?? "" }))
                    )
                      ctx.addIssue({
                        code: "custom",
                        path: [...path, "components", k, slot, "pack"],
                        message: `refers to ${use.pack}@${use.version ?? ""}, which is not in the project's packs`,
                      });
                  }
              }
              if ((AUDIO_EFFECT_TYPES as readonly string[]).includes(type)) {
                const id = (component as { id: string }).id;
                if (effectIds.has(id))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "id"],
                    message: "names another effect of the clip",
                  });
                effectIds.add(id);
              }
              if (type === "effect" || type === "generator") {
                const effect = component as { id: string; pack: string; version: string };
                if (effectIds.has(effect.id))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "id"],
                    message: "names another effect of the clip",
                  });
                effectIds.add(effect.id);
                if (!effect.pack.startsWith("builtin.") && !packKeys.has(packKey(effect)))
                  ctx.addIssue({
                    code: "custom",
                    path: [...path, "components", k, "pack"],
                    message: `refers to ${effect.pack}@${effect.version}, which is not in the project's packs`,
                  });
              }
            });
            const remap = remapProblem(clip);
            if (remap) ctx.addIssue({ code: "custom", path, message: remap });
            if (clip.sequence === sequence.id) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "sequence"],
                message: "cannot contain its own sequence",
              });
            }
          });
        });
      });
      const nesting = nestingProblem(project.sequences);
      if (nesting) ctx.addIssue({ code: "custom", path: nesting.path, message: nesting.message });
    });
}

/** Compound clips nest at most this deep (decision 0041). Mirrors `MAX_NESTING` in compound.ts. */
const NESTING_LIMIT = 8;

/**
 * A cycle of compound clips through more than one sequence, or nesting past `NESTING_LIMIT`
 * levels (S7.2); null when there is neither. A sequence holding itself is reported per clip.
 */
export function nestingProblem(
  sequences: readonly {
    id: string;
    tracks: readonly { clips: readonly { sequence?: string | undefined }[] }[];
  }[],
): { path: (string | number)[]; message: string } | null {
  const index = new Map(sequences.map((s, i) => [s.id, i]));
  const children = sequences.map((s) => [
    ...new Set(s.tracks.flatMap((t) => t.clips.flatMap((c) => (c.sequence ? [c.sequence] : [])))),
  ]);
  // Depth: how many levels of compounds a sequence holds below it (0 for none).
  const depth = new Map<number, number>();
  const visiting = new Set<number>();
  let problem: { path: (string | number)[]; message: string } | null = null;
  const visit = (i: number): number => {
    const known = depth.get(i);
    if (known !== undefined) return known;
    if (visiting.has(i)) {
      problem ??= { path: ["sequences", i], message: "is inside itself through compound clips" };
      return 0;
    }
    visiting.add(i);
    let d = 0;
    for (const child of children[i] ?? []) {
      const j = index.get(child);
      if (j === undefined || j === i) continue;
      d = Math.max(d, 1 + visit(j));
    }
    visiting.delete(i);
    depth.set(i, d);
    return d;
  };
  for (let i = 0; i < sequences.length; i++) {
    if (visit(i) > NESTING_LIMIT)
      problem ??= {
        path: ["sequences", i],
        message: `nests compound clips ${depth.get(i)} deep; at most ${NESTING_LIMIT} levels`,
      };
  }
  return problem;
}

/** `id@version` of a pack reference or an effect's pack. */
export const packKey = (ref: { id?: string; pack?: string; version: string }) =>
  `${ref.pack ?? ref.id ?? ""}@${ref.version}`;

let cached: { version: number; schema: ReturnType<typeof buildProjectSchema> } | null = null;

/** The project schema for the component types registered so far. */
export function projectSchema() {
  if (!cached || cached.version !== registryVersion()) {
    cached = { version: registryVersion(), schema: buildProjectSchema() };
  }
  return cached.schema;
}

export type Project = z.infer<ReturnType<typeof buildProjectSchema>>;
export type Sequence = Project["sequences"][number];
export type Track = Sequence["tracks"][number];
export type Clip = Track["clips"][number];
export type MediaItem = z.infer<typeof Media>;
export type BackgroundSettings = z.infer<typeof Background>;
export type MotionBlurSettings = z.infer<typeof MotionBlur>;
export type ProjectLut = z.infer<typeof Lut>;
export type ProjectImage = z.infer<typeof ProjectImage>;
export type ProjectFont = z.infer<typeof ProjectFontFace>;
export type ProjectFontFile = z.infer<typeof FontFile>;
export type FontCategory = (typeof FONT_CATEGORIES)[number];
export type ProjectPack = z.infer<typeof PackRef>;
export type StickerRefValue = z.infer<typeof StickerRef>;
export type SequenceMarker = z.infer<typeof Marker>;
export type SequenceGuide = z.infer<typeof Guide>;
export type SequenceRange = z.infer<typeof Range>;

/** `sequences[0].tracks[1].clips[2].start` from a path array. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path
    .map((part, i) =>
      typeof part === "number" ? `[${part}]` : `${i === 0 ? "" : "."}${String(part)}`,
    )
    .join("");
}
