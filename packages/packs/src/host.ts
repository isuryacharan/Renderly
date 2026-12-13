// Names the host provides to every pack item (spec §7.2), and the GLSL names they have.
//
// Pack shaders declare no uniforms of their own: the host writes every declaration (host inputs,
// parameters, render targets, shaped uniforms) above the prelude, so the names below are the whole
// contract between a shader and the runtime. Prefixes keep the groups apart:
//   u_  host inputs and the item's shaped uniforms   p_  parameters
//   t_  the item's render targets                    rl_ prelude functions and constants

export type ItemKind = "effect" | "transition" | "generator" | "filter";
/** The kinds of item the effect runtime runs passes for. A generator (S12.1) reads no picture. */
export type ShaderKind = "effect" | "transition" | "generator";

/** AI inputs an item may declare. The engine runs the model, sizes it and caches the result (M7). */
export const AI_INPUTS = ["personMask", "depth", "face", "pose"] as const;
export type AiInput = (typeof AI_INPUTS)[number];

export interface HostUniform {
  /** The name in GLSL. */
  glsl: string;
  type: "sampler2D" | "float" | "int" | "uint" | "vec2";
  /** Which item kinds receive it. */
  kinds: readonly ItemKind[];
  doc: string;
}

/** Host inputs by their manifest name. Picture inputs can be listed in a pass's `inputs`. */
export const HOST_UNIFORMS = {
  source: {
    glsl: "u_source",
    type: "sampler2D",
    kinds: ["effect"],
    doc: "The clip's picture (or, on an adjustment layer, everything below it), premultiplied, display-referred.",
  },
  from: {
    glsl: "u_from",
    type: "sampler2D",
    kinds: ["transition"],
    doc: "The outgoing clip's picture.",
  },
  to: {
    glsl: "u_to",
    type: "sampler2D",
    kinds: ["transition"],
    doc: "The incoming clip's picture.",
  },
  time: {
    glsl: "u_time",
    type: "float",
    kinds: ["effect", "transition", "generator"],
    doc: "Seconds since the start of the clip (of the transition, for a transition; for a generator, its own time, which trims, splits and speed change like footage). Timeline time, never wall-clock time.",
  },
  progress: {
    glsl: "u_progress",
    type: "float",
    kinds: ["transition"],
    doc: "0 at the start of the transition, 1 at its end, after the item's easing.",
  },
  resolution: {
    glsl: "u_resolution",
    type: "vec2",
    kinds: ["effect", "transition", "generator"],
    doc: "The output size in pixels.",
  },
  frame: {
    glsl: "u_frame",
    type: "int",
    kinds: ["effect", "transition", "generator"],
    doc: "The frame number since the start of the clip (of the transition), at the sequence's rate.",
  },
  seed: {
    glsl: "u_seed",
    type: "uint",
    kinds: ["effect", "transition", "generator"],
    doc: "A seed fixed for this use of the item (derived from the clip's id; for a generator, kept with the clip): the same on every frame, in preview and export.",
  },
  random: {
    glsl: "u_random",
    type: "float",
    kinds: ["effect", "transition", "generator"],
    doc: "A random value in [0, 1) for this frame: rl_random01(u_seed, uint(u_frame)). Changes every frame, repeats exactly on every render.",
  },
  targetSize: {
    glsl: "u_targetSize",
    type: "vec2",
    kinds: ["effect", "transition", "generator"],
    doc: "The size in pixels of the target the current pass writes.",
  },
  layerScale: {
    glsl: "u_layerScale",
    type: "float",
    kinds: ["effect", "transition"],
    doc: "How much the finished clip is magnified above its own transform, by cameras, compounds and parents: 1 without them, 4 under a camera zoomed to 400%. Multiply sizes in pixels by it so they follow the zoom.",
  },
} as const satisfies Record<string, HostUniform>;

export type HostInputName = keyof typeof HOST_UNIFORMS;

/** GLSL names of the AI inputs: `u_personMask` and so on. All are sampler2D. */
export function aiInputUniform(input: AiInput): string {
  return `u_${input}`;
}

/** The pictures a pass may read by name, for an item kind. */
export function pictureInputs(kind: ItemKind): readonly string[] {
  return kind === "transition" ? ["from", "to"] : kind === "effect" ? ["source"] : [];
}

/** Host values the uniform expressions may read, for an item kind. Times are in seconds. */
export function expressionHostVariables(kind: ItemKind): readonly string[] {
  return kind === "transition"
    ? ["time", "frame", "progress", "width", "height"]
    : ["time", "frame", "width", "height"];
}

/** The varying every pass receives and the output it writes, declared by the host. */
export const PASS_VARYING = "v_uv";
export const PASS_OUTPUT = "o_color";

/** The render target name that means "this item's result". */
export const OUTPUT_TARGET = "out";

/**
 * Names a parameter key may not take: host names (they are expression variables too), the
 * expression language's function names, and words that would be confusing in either language.
 */
export const RESERVED_KEYS: readonly string[] = [
  ...Object.keys(HOST_UNIFORMS),
  ...AI_INPUTS,
  "width",
  "height",
  OUTPUT_TARGET,
  "pi",
  "e",
  "true",
  "false",
  // Function names of the expression language (spec §7.2) and of GLSL that read like keys.
  "pow",
  "mix",
  "clamp",
  "smoothstep",
  "step",
  "logistic",
  "min",
  "max",
  "abs",
  "sign",
  "floor",
  "ceil",
  "round",
  "fract",
  "mod",
  "sqrt",
  "exp",
  "log",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "radians",
  "degrees",
];
