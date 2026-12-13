// Golden frames of shape clips (S10.3, decisions 0057 and 0058). As golden-camera.ts does, each
// case is a project that core lowers and the engine turns into draws, so what is compared is what
// the editor and export draw. The CPU reference fills the same outlines in its own way
// (reference.ts `shapePicture`, area by area); the outlines themselves have unit tests
// (packages/vector, packages/engine/src/shape-layout.test.ts).

import { CURRENT_VERSION, evaluateSequence, projectSchema } from "@renderly/core";
import {
  cutsFromGraph,
  frameDraws,
  runDraw,
  toTimeline,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";
import type { EffectPacks } from "./golden-effects";

const S = 705_600_000;
const FRAME = S / 30;
/** Ids have no "i", "l", "o" or "u". */
const id = (name: string) => name.padEnd(16, "0");

type Fields = Record<string, unknown>;
type Nodes = Record<string, Fields>;
interface Pictures {
  base: Image;
  overlay: Image;
  negative: Image;
}
const MEDIA = ["base", "overlay", "negative"] as const;
const mediaId = (media: string) => id(`m${{ base: "b", overlay: "v", negative: "n" }[media]}`);
type Draws = ReturnType<typeof frameDraws>;

const clip = (name: string, components: Fields[], more: Fields = {}) => ({
  id: id(`c${name}`),
  start: 0,
  duration: 2 * S,
  in: 0,
  speed: 1,
  enabled: true,
  ...more,
  components,
});
const picture = (
  name: string,
  media: keyof Pictures,
  transform: Fields = {},
  more: Fields[] = [],
) => clip(name, [{ type: "transform", ...transform }, ...more], { media: mediaId(media) });
/** `nodes` are named shortly: names become ids here, in `children`, `root` and key paths. */
function shape(
  name: string,
  root: string[],
  nodes: Nodes,
  {
    transform = {},
    more = [],
    keys,
  }: { transform?: Fields; more?: Fields[]; keys?: Record<string, unknown> } = {},
) {
  const entries = Object.entries(nodes).map(([key, node]) => [
    id(key),
    "children" in node ? { ...node, children: (node["children"] as string[]).map(id) } : node,
  ]);
  return clip(name, [
    { type: "transform", ...transform },
    {
      type: "shape",
      root: root.map(id),
      nodes: Object.fromEntries(entries) as Nodes,
      ...(keys
        ? {
            keys: Object.fromEntries(
              Object.entries(keys).map(([path, list]) => {
                const [node = "", field] = path.split(".");
                return [`nodes.${id(node)}.${field}`, list];
              }),
            ),
          }
        : {}),
    },
    ...more,
  ]);
}
const track = (name: string, kind: string, clips: object[]) => ({
  id: id(`t${name}`),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
});
type Tracks = ReturnType<typeof track>[];
interface Scene {
  tracks: Tracks;
  nested?: Tracks;
  motionBlur?: { shutter: number; samples: number };
}

/** Keys running linearly from one value to another over the clip's two seconds. */
const line = (from: unknown, to: unknown) => [
  { t: 0, v: from, ease: "linear" },
  { t: 2 * S, v: to, ease: "linear" },
];

const RAINBOW = [
  { at: 0, color: "#ffd000" },
  { at: 0.4, color: "#ff2060" },
  { at: 1, color: "#2040ff80" },
];

/** A ring of sources, a badge with everything, used by several cases. */
const BADGE: Nodes = {
  g: { kind: "group", children: ["r", "f", "s"], rotation: 12, position: [0, 20] },
  r: { kind: "rectangle", size: [620, 360], radius: 90 },
  s: { kind: "stroke", color: "#ffffff", width: 22 },
  f: { kind: "fill", paint: "linear", stops: RAINBOW, start: [-300, -100], end: [300, 100] },
  h: { kind: "group", children: ["p", "q"], scale: [0.9, -0.7], skew: 20 },
  p: { kind: "polystar", points: 6, outerRadius: 210, innerRadius: 120, innerRoundness: 0.6 },
  q: { kind: "fill", color: "#102040cc" },
};
const badge = (name: string, options: Parameters<typeof shape>[3] = {}) =>
  shape(name, ["h", "g"], BADGE, options);

export interface ShapeGolden {
  cases: Record<string, { layers: ReferenceLayer[] }>;
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
}

export function shapeGolden(pictures: Pictures, packs: EffectPacks): ShapeGolden {
  const sequence = (name: string, tracks: Tracks, motionBlur?: Scene["motionBlur"]) => ({
    id: id(name),
    name,
    width: 1920,
    height: 1080,
    fps: [30, 1],
    tracks,
    ...(motionBlur ? { motionBlur } : {}),
  });
  const lower = (scene: Scene) => {
    const graph = evaluateSequence(
      projectSchema().parse({
        format: "renderly",
        version: CURRENT_VERSION,
        id: id("pj"),
        name: "Shapes",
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
    const timeline = toTimeline(
      cutsFromGraph(graph, (m) => MEDIA.findIndex((name) => mediaId(name) === m)),
    );
    return (n: number): ReferenceLayer[] => {
      const t = n * FRAME;
      const source = new Map<number, number>();
      const drawn = timeline.layers.flatMap(({ layer, ids }) => {
        const run = ids.map((r) => timeline.runs[r]).find((r) => r && r.start <= t && t < r.end);
        if (!run) return [];
        source.set(layer, run.source);
        return [runDraw(layer, run, t)];
      });
      const asLayer = (d: Draws[number]): ReferenceLayer => ({
        image: pictures[MEDIA[source.get(d.layer) ?? 0] ?? "base"],
        transform: d.transform,
        ...(d.seed !== undefined ? { seed: d.seed } : {}),
        ...(d.clipTime !== undefined ? { clipTime: d.clipTime } : {}),
        ...(d.motion ? { motion: d.motion } : {}),
        ...(d.shape ? { shape: d.shape } : {}),
        ...(d.matte ? { matte: { ...d.matte, source: asLayer(d.matte.source) } } : {}),
        ...(d.group
          ? {
              group: { layers: d.group.members.map(asLayer), depth: d.group.depth },
              box: d.group.box,
            }
          : {}),
      });
      return frameDraws(timeline, drawn, t).map(asLayer);
    };
  };

  const cases: ShapeGolden["cases"] = {};
  const add = (name: string, scene: Scene, frame = 15) => {
    const layers = lower(scene)(frame);
    if (!JSON.stringify(layers).includes('"shape":{"shape"')) throw new Error(`${name}: no shape`);
    cases[`shape: ${name}`] = { layers };
  };
  const still = track("v", "video", [picture("a", "base")]);
  const over = (...clips: object[]) => ({ tracks: [still, track("w", "video", clips)] });

  add(
    "every source, filled and stroked",
    over(
      shape("s", ["r", "e", "p", "q", "n", "s", "f"], {
        r: { kind: "rectangle", position: [-650, -220], size: [360, 240], radius: 50 },
        e: { kind: "ellipse", position: [-200, -220], size: [300, 220] },
        p: { kind: "polystar", position: [230, -210], outerRadius: 170, innerRadius: 70 },
        q: {
          kind: "polystar",
          shape: "polygon",
          position: [650, -210],
          points: 7,
          outerRadius: 160,
          outerRoundness: 0.5,
          rotation: 10,
        },
        n: {
          kind: "path",
          vertices: [
            [-700, 250, 0, 0, 150, -260],
            [-150, 260, -160, 190, 160, -190],
            [350, 180, -120, -120, 120, 120],
            [720, 330, 0, 0, 0, 0],
          ],
        },
        f: { kind: "fill", color: "#e04a2e" },
        s: { kind: "stroke", color: "#fff3c0", width: 14 },
      }),
    ),
  );
  const rings = (name: string, rule: string, x: number) => ({
    [`g${name}`]: {
      kind: "group",
      children: [`a${name}`, `b${name}`, `p${name}`, `f${name}`],
      position: [x, 0],
    },
    [`a${name}`]: { kind: "ellipse", size: [560, 560] },
    [`b${name}`]: { kind: "rectangle", position: [120, 60], size: [420, 300] },
    // Crosses itself: a pentagram.
    [`p${name}`]: {
      kind: "path",
      closed: true,
      vertices: [0, 2, 4, 1, 3].map((k) => [
        260 * Math.sin((k * 2 * Math.PI) / 5),
        -260 * Math.cos((k * 2 * Math.PI) / 5),
        0,
        0,
        0,
        0,
      ]),
    },
    [`f${name}`]: { kind: "fill", rule, color: "#39c27acc" },
  });
  add(
    "overlaps, even-odd beside non-zero",
    over(
      shape("s", ["gv", "gz"], { ...rings("v", "evenodd", -430), ...rings("z", "nonzero", 430) }),
    ),
  );
  const zig = (y: number) => [
    [-600, y, 0, 0, 0, 0],
    [-300, y + 170, 0, 0, 0, 0],
    [0, y, 0, 0, 0, 0],
    [300, y + 170, 0, 0, 160, 0],
    [620, y, 0, 120, 0, 0],
  ];
  const strokes = ["butt", "round", "square"].flatMap((cap, i) => {
    const join = ["miter", "bevel", "round"][i];
    return [
      [`g${i}`, { kind: "group", children: [`n${i}`, `s${i}`], position: [0, i * 260 - 330] }],
      [`n${i}`, { kind: "path", vertices: zig(0) }],
      [
        `s${i}`,
        {
          kind: "stroke",
          cap,
          join,
          width: 46,
          color: "#f2b01e",
          opacity: 0.85,
          ...(i === 1 ? { dashes: [90, 80, 0, 80], dashOffset: 40 } : {}),
        },
      ],
    ];
  });
  add(
    "strokes: caps, joins and dashes",
    over(shape("s", ["g0", "g1", "g2"], Object.fromEntries(strokes) as Nodes)),
  );
  add(
    "gradients, linear and radial with a highlight",
    over(
      shape("s", ["gv", "gz", "gn"], {
        gv: { kind: "group", children: ["r", "f"], position: [-560, 0] },
        r: { kind: "rectangle", size: [480, 700], radius: 60 },
        f: { kind: "fill", paint: "linear", stops: RAINBOW, start: [-200, -300], end: [200, 300] },
        gz: { kind: "group", children: ["e", "h"], scale: [1, 0.8], rotation: 25 },
        e: { kind: "ellipse", size: [520, 520] },
        h: {
          kind: "fill",
          paint: "radial",
          stops: RAINBOW,
          start: [0, 0],
          end: [260, 0],
          highlight: 0.7,
          highlightAngle: -60,
        },
        gn: { kind: "group", children: ["p", "s"], position: [580, 0] },
        p: { kind: "polystar", outerRadius: 260, innerRadius: 130 },
        s: {
          kind: "stroke",
          paint: "radial",
          width: 60,
          stops: RAINBOW,
          start: [0, 0],
          end: [0, 260],
        },
      }),
    ),
  );
  add("groups: skewed, mirrored, see-through, over a stroke and a gradient", over(badge("s")));
  add(
    "a group's paint reaches sources of groups before it",
    over(
      shape("s", ["h", "r", "s", "f"], {
        h: { kind: "group", children: ["p", "q"], position: [-250, 0], scale: [1.4, 0.6] },
        p: { kind: "polystar", outerRadius: 240, innerRadius: 110 },
        q: { kind: "fill", color: "#ffffff", opacity: 0.35 },
        r: { kind: "rectangle", position: [350, 0], size: [400, 300] },
        s: { kind: "stroke", width: 30, color: "#1e90ff" },
        f: { kind: "fill", color: "#e04a2e" },
      }),
    ),
  );
  add(
    "eight times as large, turned, mostly outside the frame",
    over(
      badge("s", {
        transform: { position: [0.9, 0.5], scale: [8, 7], rotation: -33, flipX: true },
      }),
    ),
  );
  add(
    "opacity, a blend mode and a mask",
    over(
      badge("s", {
        transform: { opacity: 0.7, position: [0.05, 0] },
        more: [
          { type: "blend", mode: "multiply" },
          {
            type: "mask",
            id: id("k"),
            mode: "add",
            shape: "ellipse",
            size: [0.4, 0.5],
            feather: 0.1,
          },
        ],
      }),
    ),
  );
  add(
    "a pack effect over it",
    over(
      badge("s", {
        more: [
          {
            type: "effect",
            id: id("e"),
            pack: packs.stripes.pack,
            item: packs.stripes.item.id,
            version: packs.stripes.version,
            enabled: true,
            params: {},
          },
        ],
      }),
    ),
  );
  const matted = (channel: string, source: object) => ({
    tracks: [
      still,
      track("w", "video", [
        picture("p", "negative", {}, [
          { type: "matte", source: id("cs"), channel, invert: channel === "luma" },
        ]),
      ]),
      track("x", "video", [source]),
    ],
  });
  add("the matte of a picture", matted("alpha", badge("s")));
  add("the matte of a picture, by luma, inverted", matted("luma", badge("s")));
  add(
    "a matte that is out of the frame hides its clip",
    matted("alpha", badge("s", { transform: { position: [3, 0] } })),
  );
  add("matted by a picture", {
    tracks: [
      still,
      track("w", "video", [
        badge("s", {
          more: [{ type: "matte", source: id("cp"), channel: "luma", invert: false }],
        }),
      ]),
      track("x", "video", [picture("p", "overlay", { scale: [0.7, 0.7], rotation: 20 })]),
    ],
  });
  add("inside a compound that is turned and see-through, under a camera", {
    tracks: [
      still,
      track("w", "video", [
        clip("n", [{ type: "transform", scale: [0.8, 0.8], rotation: 15, opacity: 0.8 }], {
          sequence: id("nest"),
        }),
      ]),
      track("k", "effect", [
        clip("k", [{ type: "camera", position: [0.05, 0.02], scale: [0.7, 0.7] }]),
      ]),
    ],
    nested: [
      track("x", "video", [picture("b", "overlay", { scale: [0.6, 0.6] })]),
      track("y", "video", [badge("s")]),
    ],
  });
  // Shapes with nothing of their own to go through are drawn over the composite together, across
  // tracks, until something else comes between them (a see-through one with two paints here).
  const disc = (name: string, x: number, fill: Fields, transform: Fields = {}, more: Nodes = {}) =>
    shape(
      name,
      [...Object.keys(more), "e", "f"],
      {
        ...more,
        e: { kind: "ellipse", size: [460, 460] },
        f: { kind: "fill", ...fill },
      },
      { transform: { position: [x, 0], ...transform } },
    );
  const shade = { paint: "linear", stops: RAINBOW, start: [-200, 0], end: [200, 100] };
  const ring: Nodes = { s: { kind: "stroke", width: 50, color: "#ffffff" } };
  add("several, one over the other", {
    tracks: [
      still,
      ...[
        disc("1", -0.3, shade),
        disc("2", -0.2, { color: "#20c0ffa0" }),
        disc("3", -0.1, { ...shade, paint: "radial", start: [0, 0] }, { rotation: 70 }),
        disc("4", 0, { color: "#ff4080" }, { opacity: 0.5 }),
        disc("5", 0.1, shade, { opacity: 0.6 }, ring),
        disc("6", 0.2, { color: "#60e080" }, { opacity: 0.8 }),
        disc("7", 0.3, {
          ...shade,
          stops: [...RAINBOW].reverse().map((s, i) => ({ ...s, at: i / 2 })),
        }),
      ].map((c, i) => track(`y${i}`, "video", [c])),
    ],
  });
  const moving: Scene = over(
    shape(
      "s",
      ["g"],
      { ...BADGE, g: { ...BADGE["g"], children: ["r", "s", "f", "h"] } },
      {
        transform: { keys: { position: line([-0.3, 0], [0.3, 0.1]) } },
        keys: {
          "r.size": line([200, 100], [900, 500]),
          "r.radius": line(0, 120),
          "s.width": line(2, 60),
          "s.color": line([1, 1, 1, 1], [1, 0, 0, 1]),
          "p.outerRadius": line(120, 300),
          "h.rotation": line(0, 180),
          "q.opacity": line(0.2, 1),
        },
      },
    ),
  );
  add("keyed sizes, colours and widths, 1.3 s in", moving, 39);
  const blurred: Scene = {
    motionBlur: { shutter: 270, samples: 8 },
    ...over(
      badge("s", {
        transform: {
          motionBlur: true,
          keys: { position: line([-0.8, -0.2], [0.8, 0.2]), rotation: line(0, 240) },
        },
      }),
    ),
  };
  add("motion blur", blurred);
  add("motion blur, leaving the frame", blurred, 53);

  return {
    cases,
    determinism: {
      "shape: keyed sizes, colours and widths": lower(moving),
      "shape: motion blur": lower(blurred),
    },
  };
}
