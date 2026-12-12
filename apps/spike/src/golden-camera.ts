// Golden frames of cameras (S7.4, decision 0043). Each case is a project: core lowers it
// (`evaluateSequence`), the engine makes its edit list and the frame's draws (`cutsFromGraph`,
// `frameDraws`), exactly as the editor and export do, and the GPU's picture is compared with the
// CPU reference. Where the same frame can be written without a camera (the picture itself moved
// and enlarged), the reference is that project's, so the view's folding is checked too.

import {
  CURRENT_VERSION,
  evaluateSequence,
  projectSchema,
  type CaptionWordValue,
  type GraphText,
} from "@renderly/core";
import {
  cutsFromGraph,
  FieldAtlases,
  frameDraws,
  runDraw,
  TextLayouts,
  textMaskDraw,
  toTimeline,
  type Image,
  type ReferenceLayer,
  type TextFontData,
  type TextItemData,
} from "@renderly/engine";
import { builtinCaptionStyles, captionText, ENGLISH, timedWords } from "./golden-captions";
import type { EffectPacks } from "./golden-effects";

const S = 705_600_000;
const FRAME = S / 30;
const id = (name: string) => name.padEnd(16, "0");

type Fields = Record<string, unknown>;
interface Pictures {
  base: Image;
  overlay: Image;
  negative: Image;
}
const MEDIA = ["base", "overlay", "negative"] as const;
/** Ids have no "i", "l", "o" or "u". */
const mediaId = (media: string) => id(`m${{ base: "b", overlay: "v", negative: "n" }[media]}`);
type Draws = ReturnType<typeof frameDraws>;

const clipBase = (name: string) => ({
  id: id(`c${name}`),
  start: 0,
  duration: 2 * S,
  in: 0,
  speed: 1,
  enabled: true,
});
const picture = (
  name: string,
  media: keyof Pictures,
  transform: Fields = {},
  more: Fields[] = [],
) => ({
  ...clipBase(name),
  media: mediaId(media),
  components: [{ type: "transform", ...transform }, ...more],
});
const camera = (name: string, fields: Fields) => ({
  ...clipBase(name),
  components: [{ type: "camera", ...fields }],
});
const layerClip = (name: string, components: Fields[]) => ({ ...clipBase(name), components });
const words = (name: string, content: string, size: number, transform: Fields = {}) =>
  layerClip(name, [
    { type: "transform", ...transform },
    {
      type: "text",
      content,
      style: {
        font: { family: "Noto Sans" },
        size,
        fill: { color: "#ffcc33" },
        strokes: [{ color: "#101010", width: 6, position: "outside" }],
      },
    },
  ]);
const compound = (name: string, transform: Fields = {}, more: Fields[] = []) => ({
  ...clipBase(name),
  sequence: id("nest"),
  components: [{ type: "transform", ...transform }, ...more],
});
const track = (name: string, kind: string, clips: object[], more: Fields = {}) => ({
  id: id(`t${name}`),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
  ...more,
});
type Tracks = ReturnType<typeof track>[];

/** Keys running linearly from one value to another over the clip's two seconds. */
const line = (from: unknown, to: unknown) => [
  { t: 0, v: from, ease: "linear" },
  { t: 2 * S, v: to, ease: "linear" },
];

interface Scene {
  tracks: Tracks;
  nested?: Tracks;
  /** The shot's shutter and samples. */
  motionBlur?: { shutter: number; samples: number };
}

export interface CameraGolden {
  cases: Record<string, { layers: ReferenceLayer[]; reference?: ReferenceLayer[] }>;
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
}

export async function cameraGolden(
  pictures: Pictures,
  packs: EffectPacks,
  fonts: TextFontData[],
  textItems: Record<string, TextItemData>,
  width: number,
  height: number,
): Promise<CameraGolden> {
  const size = { width, height };
  const layouts = new TextLayouts();
  layouts.setFonts(fonts);
  for (const [key, item] of Object.entries(textItems)) layouts.setItem(key, item);

  const sequence = (name: string, tracks: Tracks, motionBlur?: Scene["motionBlur"]) => ({
    id: id(name),
    name,
    width: 1920,
    height: 1080,
    fps: [30, 1],
    tracks,
    ...(motionBlur ? { motionBlur } : {}),
  });
  const graphOf = (scene: Scene) => {
    const graph = evaluateSequence(
      projectSchema().parse({
        format: "renderly",
        version: CURRENT_VERSION,
        id: id("pj"),
        name: "Camera",
        revision: 0,
        packs: [
          { id: packs.stripes.pack, version: packs.stripes.version, hash: packs.stripes.hash },
        ],
        media: MEDIA.map((m) => ({
          id: mediaId(m),
          name: m,
          link: "handle",
          path: m,
          fingerprint: { size: 1, modified: 1, head: "x" },
          duration: 60 * S,
          video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        })),
        sequences: [
          sequence("sq", scene.tracks, scene.motionBlur),
          ...(scene.nested ? [sequence("nest", scene.nested)] : []),
        ],
      }),
      id("sq"),
    );
    if (graph.skipped.length > 0) throw new Error(`skipped: ${JSON.stringify(graph.skipped)}`);
    // Captions are drawn in the golden page's fonts (golden-captions.ts); where they sit, and that
    // no camera reaches them, is core's.
    const style = builtinCaptionStyles()["lower-third"] ?? Object.values(builtinCaptionStyles())[0];
    for (const layer of graph.layers)
      for (const clip of layer.clips)
        if (clip.text?.caption && style)
          clip.text = captionText(timedWords(ENGLISH, 0.3, 0.25), style);
    return graph;
  };

  /** The frame at flick `t`, as the engine draws it; texts get the scenes the reference draws. */
  const lower = (scene: Scene) => {
    const timeline = toTimeline(
      cutsFromGraph(graphOf(scene), (m) => MEDIA.findIndex((name) => mediaId(name) === m)),
    );
    return (t: number): Draws => {
      const image = new Map<number, number>();
      const drawn = timeline.layers.flatMap(({ layer, ids }) => {
        const run = ids.map((r) => timeline.runs[r]).find((r) => r && r.start <= t && t < r.end);
        if (!run) return [];
        image.set(layer, run.source);
        return [runDraw(layer, run, t)];
      });
      const draws = frameDraws(timeline, drawn, t);
      const mark = (list: Draws) => {
        for (const d of list) {
          sources.set(d, image.get(d.layer) ?? 0);
          if (d.matte) mark([d.matte.source]);
          if (d.group) mark(d.group.members);
        }
      };
      mark(draws);
      return draws;
    };
  };
  const sources = new WeakMap<object, number>();

  /** Draws as reference layers; without `scenes` the texts are for the GPU only. */
  const asLayers = async (draws: Draws, scenes = true): Promise<ReferenceLayer[]> =>
    Promise.all(
      draws.map(async (d): Promise<ReferenceLayer> => {
        const out: ReferenceLayer = plain(d);
        const mask = d.transform.mask && textMaskDraw(d.transform.mask, d.transform, [1, 1], size);
        if (mask && scenes) out.maskScene = (await sceneOf(mask, mask.text, 0)).scene;
        if (d.text && scenes) out.text = await sceneOf(d, d.text.text, d.text.time);
        if (d.matte)
          out.matte = {
            source: (await asLayers([d.matte.source], scenes))[0] as ReferenceLayer,
            channel: d.matte.channel,
            invert: d.matte.invert,
          };
        if (d.group) {
          out.group = { layers: await asLayers(d.group.members, scenes), depth: d.group.depth };
          out.box = d.group.box;
        }
        return out;
      }),
    );
  const plain = (d: Draws[number]): ReferenceLayer => ({
    image: pictures[MEDIA[sources.get(d) ?? 0] ?? "base"],
    transform: d.transform,
    ...(d.adjustment ? { adjustment: true } : {}),
    ...(d.seed !== undefined ? { seed: d.seed } : {}),
    ...(d.clipTime !== undefined ? { clipTime: d.clipTime } : {}),
    ...(d.motion ? { motion: d.motion } : {}),
    ...(d.text ? { text: { ...d.text, scene: null } } : {}),
  });
  const sceneOf = async (
    d: Pick<Draws[number], "transform" | "motion">,
    text: GraphText,
    time: number,
  ) => {
    await layouts.ready([{ text, time }], size);
    const at = (transform: Draws[number]["transform"]) => {
      const scene = layouts.scene(text, time, transform, size, new FieldAtlases());
      if (!scene || typeof scene === "string") throw new Error(`text is ${scene}`);
      return scene;
    };
    return {
      text,
      time,
      scene: at(d.transform),
      ...(d.motion ? { samples: d.motion.map((p) => at({ ...d.transform, ...p })) } : {}),
    };
  };

  const cases: CameraGolden["cases"] = {};
  const add = async (name: string, scene: Scene, frame = 15, reference?: Scene) => {
    const text =
      JSON.stringify(scene).includes('"type":"text"') || scene.tracks.some((t) => "captions" in t);
    if (text && fonts.length === 0) return;
    cases[`camera: ${name}`] = {
      layers: await asLayers(lower(scene)(frame * FRAME)),
      ...(reference ? { reference: await asLayers(lower(reference)(frame * FRAME)) } : {}),
    };
  };

  // An 800% push-in: the viewfinder shrinks to an eighth of the frame around (0.1, -0.05), so a
  // picture at p with scale s is seen at 8 (p - k) with scale 8 s.
  const K: [number, number] = [0.1, -0.05];
  const push = { position: line([0, 0], K), scale: line([1, 1], [0.125, 0.125]) };
  const seen = (p: [number, number], s: number) => ({
    position: [8 * (p[0] - K[0]), 8 * (p[1] - K[1])],
    scale: [8 * s, 8 * s],
  });
  // The last frame's keys are a little short of the end: hold the end from frame 30 instead.
  const held = {
    keys: Object.fromEntries(Object.entries(push).map(([k, v]) => [k, [v[0], { ...v[1], t: S }]])),
  };
  const still = track("v", "video", [picture("a", "base")]);
  const small = (transform: Fields = {}, more: Fields[] = []) =>
    track("w", "video", [picture("b", "overlay", transform, more)]);
  const cam = (fields: Fields, name = "k") => track(name, "effect", [camera(name, fields)]);
  const TURNED = { position: [0.08, 0.05], scale: [0.6, 0.6], rotation: 25 };
  const MOVING = {
    motionBlur: true,
    keys: {
      position: line([-0.3, 0.1], [0.5, -0.1]),
      rotation: line(0, 60),
      scale: line([1, 1], [0.4, 0.4]),
    },
  };
  const blur = { shutter: 360, samples: 8 };

  await add(
    "an 800% push-in on a picture and a text in a compound, as both un-nested at that size",
    {
      tracks: [still, track("w", "video", [compound("n")]), cam(held)],
      nested: [
        track("x", "video", [
          picture("b", "overlay", { position: [0.08, -0.04], scale: [0.06, 0.06] }),
        ]),
        track("y", "text", [words("c", "Sharp", 20, { position: [0.12, -0.06] })]),
      ],
    },
    45,
    {
      tracks: [
        track("v", "video", [picture("a", "base", seen([0, 0], 1))]),
        track("x", "video", [picture("b", "overlay", seen([0.08, -0.04], 0.06))]),
        track("y", "text", [words("c", "Sharp", 20, seen([0.12, -0.06], 1))]),
      ],
    },
  );
  await add("turned, over a moved and turned picture", {
    tracks: [
      still,
      small({ position: [0.1, 0.05], scale: [0.5, 0.4], rotation: -10 }),
      cam(TURNED),
    ],
  });
  await add("following its parent, a moving null", {
    tracks: [
      still,
      small({ scale: [0.4, 0.4] }),
      track("e", "effect", [
        layerClip("h", [
          {
            type: "transform",
            keys: { position: line([0, 0], [0.4, 0.2]), rotation: line(0, 40) },
          },
          { type: "null" },
        ]),
      ]),
      cam({ ...TURNED, parent: id("ch") }),
    ],
  });
  await add("two stacked, the higher one filming what the lower shows", {
    tracks: [
      still,
      small({ scale: [0.5, 0.5] }),
      cam(TURNED),
      cam({ position: [-0.1, 0], scale: [0.8, 0.8], rotation: -15 }, "q"),
    ],
  });
  const nested: Tracks = [
    track("x", "video", [picture("b", "negative", { scale: [0.8, 0.8] })]),
    track("y", "video", [picture("c", "overlay", { position: [0.15, 0.1], scale: [0.4, 0.4] })]),
    cam({ position: [0.1, 0], scale: [0.7, 0.7], rotation: 12 }, "z"),
  ];
  await add("inside a compound, under a camera outside it", {
    tracks: [
      still,
      track("w", "video", [compound("n", { scale: [0.8, 0.8], rotation: -8 })]),
      cam(TURNED),
    ],
    nested,
  });
  await add("over a compound drawn isolated, with a camera inside it", {
    tracks: [
      still,
      track("w", "video", [compound("n", { scale: [0.7, 0.7], opacity: 0.6, rotation: 10 })]),
      cam(TURNED),
    ],
    nested,
  });
  await add(
    "captions and an adjustment layer stay where they are",
    {
      tracks: [
        still,
        track("f", "effect", [
          layerClip("g", [
            { type: "transform" },
            { type: "adjust", vignette: 0.9, saturation: -0.4 },
          ]),
        ]),
        captionTrack(),
        cam({ position: [0.1, 0.05], scale: [0.5, 0.5] }),
      ],
    },
    12,
    {
      tracks: [
        track("v", "video", [picture("a", "base", { position: [-0.2, -0.1], scale: [2, 2] })]),
        track("f", "effect", [
          layerClip("g", [
            { type: "transform" },
            { type: "adjust", vignette: 0.9, saturation: -0.4 },
          ]),
        ]),
        captionTrack(),
      ],
    },
  );
  const stripes = {
    type: "effect",
    id: id("e"),
    pack: packs.stripes.pack,
    item: packs.stripes.item.id,
    version: packs.stripes.version,
    enabled: true,
    params: {},
  };
  for (const zoom of [1, 4])
    await add(`an effect that reads u_layerScale, at a zoom of ${zoom}`, {
      tracks: [
        still,
        small({ position: [0.05, 0], scale: [0.5, 0.5] }, [stripes]),
        cam({ scale: [1 / zoom, 1 / zoom] }),
      ],
    });
  await add("a parented clip", {
    tracks: [
      still,
      track("w", "video", [
        picture("b", "overlay", { position: [0.2, 0.1], scale: [0.4, 0.5], parent: id("cp") }),
      ]),
      track("x", "video", [
        picture("p", "negative", { position: [-0.1, 0], scale: [0.5, 0.5], rotation: 30 }),
      ]),
      cam(TURNED),
    ],
  });
  await add("a matted clip, its matte filmed with it", {
    tracks: [
      still,
      track("w", "video", [
        picture("b", "negative", { scale: [0.9, 0.9] }, [
          { type: "matte", source: id("cs"), channel: "luma", invert: false },
        ]),
      ]),
      track("x", "video", [
        picture("s", "overlay", { position: [0.05, 0], scale: [0.7, 0.7], rotation: 20 }),
      ]),
      cam(TURNED),
    ],
  });
  await add("a clip with a text mask", {
    tracks: [
      still,
      track("w", "video", [
        picture("b", "negative", { scale: [0.8, 0.8], rotation: 8 }, [
          {
            type: "mask",
            id: id("k"),
            mode: "add",
            shape: "text",
            text: "Mask",
            fontFamily: "Noto Sans",
            fontWeight: 400,
            size: [0.6, 0.5],
          },
        ]),
      ]),
      cam(TURNED),
    ],
  });
  const blurred: Scene = {
    motionBlur: blur,
    tracks: [still, small({ position: [0.1, 0], scale: [0.4, 0.4], rotation: 15 }), cam(MOVING)],
  };
  await add("motion blur: a move over still pictures", blurred);
  await add("motion blur: a clip that moves and blurs too", {
    motionBlur: blur,
    tracks: [
      still,
      small({
        motionBlur: true,
        scale: [0.4, 0.4],
        keys: { position: line([0.4, 0.1], [-0.4, -0.1]) },
      }),
      cam(MOVING),
    ],
  });
  const blurredText: Scene = {
    motionBlur: blur,
    tracks: [still, track("y", "text", [words("c", "Moving", 240)]), cam(MOVING)],
  };
  await add("motion blur: a text", blurredText);
  await add("motion blur: a cropped compound, inlined", {
    motionBlur: blur,
    tracks: [
      still,
      track("w", "video", [
        compound("n", { scale: [0.7, 0.7], rotation: 10 }, [
          { type: "crop", left: 0.2, top: 0.1, right: 0.1, bottom: 0 },
        ]),
      ]),
      cam(MOVING),
    ],
    nested: [track("x", "video", [picture("b", "negative")])],
  });
  await add("motion blur: a compound drawn isolated", {
    motionBlur: blur,
    tracks: [
      still,
      track("w", "video", [compound("n", { scale: [0.6, 0.6], opacity: 0.6, rotation: 10 })]),
      cam(MOVING),
    ],
    nested: nested.slice(0, 2),
  });

  // The determinism check renders frames in turn; texts are drawn by the GPU alone there.
  const timed = (scene: Scene) => {
    const at = lower(scene);
    return (n: number) => {
      const walk = (list: Draws): ReferenceLayer[] => list.map(plain);
      return walk(at(n * FRAME));
    };
  };
  return {
    cases,
    determinism: {
      "camera: motion blur over pictures": timed(blurred),
      ...(fonts.length > 0 ? { "camera: motion blur over a text": timed(blurredText) } : {}),
    },
  };
}

/** A caption track with one caption clip; the words are replaced for the page's fonts. */
function captionTrack() {
  const spoken: CaptionWordValue[] = [{ start: 0, end: S, text: "Captions" }];
  return track(
    "z",
    "text",
    [layerClip("h", [{ type: "transform" }, { type: "captions", words: spoken }])],
    {
      captions: true,
    },
  );
}
