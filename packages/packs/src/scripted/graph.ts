// The render-graph API of scripted packs (spec §7.4, S3.9): what a script's `setup`, `frame` and
// `step` return, and the host's checks of it. A script never receives the GPU context: it returns
// a description (geometry buffers, programs, targets; then passes of draws with uniforms), the
// host checks it here and executes it through three.js (packages/engine, scripted-runtime.ts).
//
// Everything that comes out of a sandbox is untrusted data. It arrives as JSON text plus a list of
// buffers (see `decodeResult`), is parsed with JSON.parse (which never touches a prototype), and is
// rebuilt here field by field into fresh objects and Maps: unknown fields are refused, names must
// match NAME (so "__proto__" and "constructor" can never be keys), and every count and size has a
// limit, so a hostile description can neither pollute the host nor make it allocate without bound.

/** Names of geometries, programs, targets, attributes and uniforms. */
export const NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

/** Pictures the host gives a transition: the outgoing and the incoming clip. */
export const HOST_TEXTURES = ["from", "to"] as const;

/** The item's result. Passes that write it draw the picture the host composites. */
export const OUT = "out";

export const SCRIPT_LIMITS = {
  geometries: 16,
  programs: 32,
  targets: 16,
  attributes: 8,
  /** Bytes of all geometry buffers of one setup. */
  geometryBytes: 64 * 1024 * 1024,
  /** Vertices (or instances) of one geometry. */
  vertices: 4_000_000,
  /** Shader files one program joins. */
  shaderFiles: 8,
  passes: 256,
  drawsPerPass: 64,
  draws: 1024,
  uniforms: 32,
  /** Largest side of a target, in pixels. */
  targetSide: 4096,
  /** JSON text of one result (the buffers are counted apart). */
  jsonBytes: 4 * 1024 * 1024,
} as const;

/** A description the host refuses; the item is suspended with this message. */
export class GraphError extends Error {}

export type BufferData = Float32Array | Uint16Array | Uint32Array;

export interface AttributeSpec {
  data: Float32Array;
  /** Components per vertex (or per instance). */
  size: 1 | 2 | 3 | 4;
}

export interface GeometrySpec {
  /** "points" draws point sprites: the vertex shader writes gl_PointSize. */
  mode: "triangles" | "points" | "lines";
  attributes: Map<string, AttributeSpec>;
  /** Per-instance attributes (instancing); empty for none. */
  instanced: Map<string, AttributeSpec>;
  index: Uint16Array | Uint32Array | null;
  /** Vertices per instance. */
  vertices: number;
  /** Instances the instanced attributes hold (0 without them). */
  instances: number;
}

export type Blend = "none" | "normal" | "premultiplied" | "add";

export interface ProgramSpec {
  /** Shader files of the item joined in order; empty: the host's full-screen vertex shader. */
  vertex: string[];
  fragment: string[];
  blend: Blend;
  /** Depth test and write (the target needs `depth`; "out" has one when any program asks). */
  depth: boolean;
  cull: "none" | "back" | "front";
}

export type TargetSize =
  | { kind: "scale"; scale: number }
  | { kind: "height"; height: number }
  | { kind: "pixels"; width: number; height: number };

export interface TargetSpec {
  size: TargetSize;
  filter: "linear" | "nearest";
  /** Two pictures swapped after each pass that writes it: a pass may read what it overwrites. */
  pingPong: boolean;
  /**
   * Simulation state (items with `temporal: simulated` only): kept from one step to the next and
   * in checkpoints, set to `initial` at the start. Other targets are cleared before every call.
   */
  state: boolean;
  initial: [number, number, number, number];
  depth: boolean;
}

export interface SetupSpec {
  geometries: Map<string, GeometrySpec>;
  programs: Map<string, ProgramSpec>;
  targets: Map<string, TargetSpec>;
}

export type UniformSpec =
  | { kind: "number"; value: number }
  | { kind: "vector"; value: number[] }
  | { kind: "texture"; name: string };

export type CameraSpec =
  | {
      kind: "perspective";
      /** Vertical field of view, degrees. The aspect is the target's. */
      fov: number;
      near: number;
      far: number;
      position: [number, number, number];
    }
  | {
      kind: "orthographic";
      left: number;
      right: number;
      top: number;
      bottom: number;
      near: number;
      far: number;
      position: [number, number, number];
    };

export interface DrawSpec {
  program: string;
  /** Null: the host's full-screen triangle (attribute `position`). */
  geometry: string | null;
  uniforms: Map<string, UniformSpec>;
  /** Sets u_projection and u_view; null leaves both the identity. */
  camera: CameraSpec | null;
  /** Instances to draw of an instanced geometry (default: all it holds). */
  instances: number | null;
}

export interface PassSpec {
  /** A target of the setup, or "out". */
  target: string;
  /** Clears colour (and depth) to this before drawing; null draws over what is there. */
  clear: [number, number, number, number] | null;
  draws: DrawSpec[];
}

/** What `frame` and `step` return. */
export interface CallSpec {
  passes: PassSpec[];
}

// --- moving results out of a sandbox ---

/** The wire form of a result: JSON text, and the buffers it names as {"$buffer": index}. */
export interface RawResult {
  json: string;
  buffers: ArrayBuffer[];
}

const BUFFER_TYPES = {
  Float32Array: Float32Array,
  Uint16Array: Uint16Array,
  Uint32Array: Uint32Array,
} as const;

/** Parses a sandbox's result: JSON text with typed arrays standing in as {"$buffer", "type"}. */
export function decodeResult(raw: RawResult): unknown {
  if (typeof raw.json !== "string") throw new GraphError("the script returned no result");
  if (raw.json.length > SCRIPT_LIMITS.jsonBytes)
    throw new GraphError(`the result is over ${SCRIPT_LIMITS.jsonBytes} characters of JSON`);
  let value: unknown;
  try {
    value = JSON.parse(raw.json);
  } catch {
    throw new GraphError("the result is not JSON (functions, cycles and undefined cannot cross)");
  }
  return revive(value, raw.buffers);
}

function revive(value: unknown, buffers: readonly ArrayBuffer[]): unknown {
  if (Array.isArray(value)) return value.map((v) => revive(v, buffers));
  if (!isRecord(value)) return value;
  if ("$buffer" in value) {
    const index = value["$buffer"];
    const type = value["type"];
    const buffer = typeof index === "number" ? buffers[index] : undefined;
    const View = typeof type === "string" ? BUFFER_TYPES[type as keyof typeof BUFFER_TYPES] : null;
    if (!(buffer instanceof ArrayBuffer) || !View || buffer.byteLength % View.BYTES_PER_ELEMENT)
      throw new GraphError(
        "a buffer in the result is not a Float32Array, Uint16Array or Uint32Array",
      );
    return new View(buffer);
  }
  // No prototype: a "__proto__" key stays an own key (and is then refused as unknown) instead of
  // giving the object a prototype whose fields would be read as if they were its own.
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, v] of Object.entries(value)) out[key] = revive(v, buffers);
  return out;
}

// --- checks ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer)
  );
}

function record(value: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new GraphError(`${where} must be an object`);
  for (const key of Object.keys(value))
    if (!keys.includes(key))
      throw new GraphError(`${where} has an unknown field "${key.slice(0, 40)}"`);
  return value;
}

/** A table of named things: names checked, at most `max`, built into a Map. */
function table<T>(
  value: unknown,
  where: string,
  max: number,
  each: (v: unknown, at: string) => T,
): Map<string, T> {
  const out = new Map<string, T>();
  if (value === undefined) return out;
  if (!isRecord(value)) throw new GraphError(`${where} must be an object of names`);
  const entries = Object.entries(value);
  if (entries.length > max) throw new GraphError(`${where} has more than ${max} entries`);
  for (const [name, v] of entries) {
    if (!NAME.test(name))
      throw new GraphError(`${where}: "${name.slice(0, 40)}" is not a name (letters, digits, _)`);
    out.set(name, each(v, `${where}.${name}`));
  }
  return out;
}

function finite(value: unknown, where: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw new GraphError(`${where} must be a number from ${min} to ${max}`);
  return value;
}

function integer(value: unknown, where: string, min: number, max: number): number {
  const n = finite(value, where, min, max);
  if (!Number.isInteger(n)) throw new GraphError(`${where} must be a whole number`);
  return n;
}

function oneOf<T extends string>(
  value: unknown,
  where: string,
  options: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !options.includes(value as T))
    throw new GraphError(`${where} must be one of ${options.join(", ")}`);
  return value as T;
}

function flag(value: unknown, where: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new GraphError(`${where} must be true or false`);
  return value;
}

function numbers(value: unknown, where: string, length: number): number[] {
  if (!Array.isArray(value) || value.length !== length)
    throw new GraphError(`${where} must be ${length} numbers`);
  return value.map((v, i) => finite(v, `${where}[${i}]`));
}

function attribute(value: unknown, where: string): AttributeSpec {
  const v = record(value, where, ["data", "size"]);
  if (!(v["data"] instanceof Float32Array))
    throw new GraphError(`${where}.data must be a Float32Array`);
  const size = integer(v["size"], `${where}.size`, 1, 4) as AttributeSpec["size"];
  if (v["data"].length % size) throw new GraphError(`${where}.data is not a whole number of items`);
  return { data: v["data"], size };
}

function geometry(value: unknown, where: string, shared: { bytes: number }): GeometrySpec {
  const v = record(value, where, ["mode", "attributes", "instanced", "index"]);
  const attributes = table(
    v["attributes"],
    `${where}.attributes`,
    SCRIPT_LIMITS.attributes,
    attribute,
  );
  const instanced = table(
    v["instanced"],
    `${where}.instanced`,
    SCRIPT_LIMITS.attributes,
    attribute,
  );
  if (attributes.size === 0) throw new GraphError(`${where} needs at least one attribute`);
  const count = (map: Map<string, AttributeSpec>, what: string) => {
    let n = -1;
    for (const [name, a] of map) {
      const items = a.data.length / a.size;
      if (n >= 0 && items !== n)
        throw new GraphError(`${where}: ${what} "${name}" holds ${items} items, the others ${n}`);
      n = items;
      shared.bytes += a.data.byteLength;
    }
    return Math.max(0, n);
  };
  const vertices = count(attributes, "attribute");
  const instances = count(instanced, "instanced attribute");
  if (vertices > SCRIPT_LIMITS.vertices || instances > SCRIPT_LIMITS.vertices)
    throw new GraphError(`${where} has more than ${SCRIPT_LIMITS.vertices} vertices or instances`);
  let index: Uint16Array | Uint32Array | null = null;
  if (v["index"] !== undefined) {
    if (!(v["index"] instanceof Uint16Array || v["index"] instanceof Uint32Array))
      throw new GraphError(`${where}.index must be a Uint16Array or Uint32Array`);
    index = v["index"];
    for (const i of index)
      if (i >= vertices) throw new GraphError(`${where}.index names vertex ${i} of ${vertices}`);
    shared.bytes += index.byteLength;
  }
  if (shared.bytes > SCRIPT_LIMITS.geometryBytes)
    throw new GraphError(`the geometry is over ${SCRIPT_LIMITS.geometryBytes} bytes`);
  return {
    mode: oneOf(v["mode"], `${where}.mode`, ["triangles", "points", "lines"] as const, "triangles"),
    attributes,
    instanced,
    index,
    vertices,
    instances,
  };
}

function files(
  value: unknown,
  where: string,
  shaders: ReadonlySet<string>,
  optional: boolean,
): string[] {
  if (value === undefined && optional) return [];
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0 || list.length > SCRIPT_LIMITS.shaderFiles)
    throw new GraphError(`${where} must name 1 to ${SCRIPT_LIMITS.shaderFiles} shader files`);
  return list.map((file, i) => {
    if (typeof file !== "string" || !shaders.has(file))
      throw new GraphError(
        `${where}[${i}]: no shader file "${String(file).slice(0, 60)}" in the item`,
      );
    return file;
  });
}

function program(value: unknown, where: string, shaders: ReadonlySet<string>): ProgramSpec {
  const v = record(value, where, ["vertex", "fragment", "blend", "depth", "cull"]);
  return {
    vertex: files(v["vertex"], `${where}.vertex`, shaders, true),
    fragment: files(v["fragment"], `${where}.fragment`, shaders, false),
    blend: oneOf(
      v["blend"],
      `${where}.blend`,
      ["none", "normal", "premultiplied", "add"] as const,
      "none",
    ),
    depth: flag(v["depth"], `${where}.depth`),
    cull: oneOf(v["cull"], `${where}.cull`, ["none", "back", "front"] as const, "none"),
  };
}

function target(value: unknown, where: string, simulated: boolean): TargetSpec {
  const v = record(value, where, [
    "scale",
    "height",
    "width",
    "filter",
    "pingPong",
    "state",
    "initial",
    "depth",
  ]);
  const side = SCRIPT_LIMITS.targetSide;
  let size: TargetSize;
  if (v["width"] !== undefined)
    size = {
      kind: "pixels",
      width: integer(v["width"], `${where}.width`, 1, side),
      height: integer(v["height"], `${where}.height`, 1, side),
    };
  else if (v["height"] !== undefined)
    size = { kind: "height", height: integer(v["height"], `${where}.height`, 1, side) };
  else
    size = {
      kind: "scale",
      scale: v["scale"] === undefined ? 1 : finite(v["scale"], `${where}.scale`, 1 / 16, 1),
    };
  const state = flag(v["state"], `${where}.state`);
  if (state && !simulated)
    throw new GraphError(`${where}: state targets need "temporal": "simulated" in the item file`);
  return {
    size,
    filter: oneOf(v["filter"], `${where}.filter`, ["linear", "nearest"] as const, "linear"),
    pingPong: flag(v["pingPong"], `${where}.pingPong`),
    state,
    initial:
      v["initial"] === undefined
        ? [0, 0, 0, 0]
        : (numbers(v["initial"], `${where}.initial`, 4) as TargetSpec["initial"]),
    depth: flag(v["depth"], `${where}.depth`),
  };
}

/**
 * Checks what `setup` returned. `shaders` are the item's shader files (paths from the item file);
 * `simulated` whether the item declares `temporal: simulated` (state targets need it).
 */
export function checkSetup(
  value: unknown,
  shaders: ReadonlySet<string>,
  simulated: boolean,
): SetupSpec {
  const v = record(value ?? {}, "setup()", ["geometries", "programs", "targets"]);
  const shared = { bytes: 0 };
  const targets = table(v["targets"], "setup().targets", SCRIPT_LIMITS.targets, (t, at) =>
    target(t, at, simulated),
  );
  if (targets.has(OUT) || targets.has("from") || targets.has("to"))
    throw new GraphError('setup().targets: "out", "from" and "to" are the host\'s');
  return {
    geometries: table(v["geometries"], "setup().geometries", SCRIPT_LIMITS.geometries, (g, at) =>
      geometry(g, at, shared),
    ),
    programs: table(v["programs"], "setup().programs", SCRIPT_LIMITS.programs, (p, at) =>
      program(p, at, shaders),
    ),
    targets,
  };
}

function uniform(value: unknown, where: string): UniformSpec {
  if (typeof value === "number") return { kind: "number", value: finite(value, where) };
  if (typeof value === "boolean") return { kind: "number", value: value ? 1 : 0 };
  if (Array.isArray(value)) {
    if (![2, 3, 4, 9, 16].includes(value.length))
      throw new GraphError(`${where} must be a number, 2, 3, 4, 9 or 16 numbers, or a texture`);
    return { kind: "vector", value: numbers(value, where, value.length) };
  }
  const v = record(value, where, ["texture"]);
  if (typeof v["texture"] !== "string" || !NAME.test(v["texture"]))
    throw new GraphError(`${where}.texture must name a target, "from" or "to"`);
  return { kind: "texture", name: v["texture"] };
}

function camera(value: unknown, where: string): CameraSpec | null {
  if (value === undefined || value === null) return null;
  const v = record(value, where, [
    "type",
    "fov",
    "near",
    "far",
    "position",
    "left",
    "right",
    "top",
    "bottom",
  ]);
  const position = numbers(v["position"] ?? [0, 0, 0], `${where}.position`, 3) as [
    number,
    number,
    number,
  ];
  const near = finite(v["near"] ?? 0.01, `${where}.near`, -1e6, 1e6);
  const far = finite(v["far"] ?? 100, `${where}.far`, -1e6, 1e6);
  if (v["type"] === "perspective")
    return {
      kind: "perspective",
      fov: finite(v["fov"], `${where}.fov`, 1, 179),
      near,
      far,
      position,
    };
  if (v["type"] === "orthographic")
    return {
      kind: "orthographic",
      left: finite(v["left"], `${where}.left`),
      right: finite(v["right"], `${where}.right`),
      top: finite(v["top"], `${where}.top`),
      bottom: finite(v["bottom"], `${where}.bottom`),
      near,
      far,
      position,
    };
  throw new GraphError(`${where}.type must be "perspective" or "orthographic"`);
}

/**
 * Checks what `frame` or `step` returned against the setup: programs, geometries and targets it
 * names exist; a pass reads its own target only when it is ping-pong; counts within the limits.
 */
export function checkCall(value: unknown, setup: SetupSpec, where: string): CallSpec {
  const v = record(value ?? {}, where, ["passes"]);
  const list = v["passes"] ?? [];
  if (!Array.isArray(list)) throw new GraphError(`${where}.passes must be a list`);
  if (list.length > SCRIPT_LIMITS.passes)
    throw new GraphError(`${where} has more than ${SCRIPT_LIMITS.passes} passes`);
  let drawCount = 0;
  const passes = list.map((raw, i): PassSpec => {
    const at = `${where}.passes[${i}]`;
    const p = record(raw, at, ["target", "clear", "draws"]);
    const name = p["target"] ?? OUT;
    if (typeof name !== "string" || (name !== OUT && !setup.targets.has(name)))
      throw new GraphError(`${at}.target: no target "${String(name).slice(0, 40)}"`);
    const writes = name === OUT ? null : setup.targets.get(name);
    const draws = p["draws"] ?? [];
    if (!Array.isArray(draws) || draws.length > SCRIPT_LIMITS.drawsPerPass)
      throw new GraphError(`${at}.draws must be a list of at most ${SCRIPT_LIMITS.drawsPerPass}`);
    drawCount += draws.length;
    if (drawCount > SCRIPT_LIMITS.draws)
      throw new GraphError(`${where} has more than ${SCRIPT_LIMITS.draws} draws`);
    return {
      target: name,
      clear:
        p["clear"] === undefined || p["clear"] === null
          ? null
          : (numbers(p["clear"], `${at}.clear`, 4) as PassSpec["clear"]),
      draws: draws.map((d, j): DrawSpec => {
        const dat = `${at}.draws[${j}]`;
        const dv = record(d, dat, ["program", "geometry", "uniforms", "camera", "instances"]);
        if (typeof dv["program"] !== "string" || !setup.programs.has(dv["program"]))
          throw new GraphError(
            `${dat}.program: no program "${String(dv["program"]).slice(0, 40)}"`,
          );
        const geometryName = dv["geometry"] ?? null;
        if (
          geometryName !== null &&
          (typeof geometryName !== "string" || !setup.geometries.has(geometryName))
        )
          throw new GraphError(
            `${dat}.geometry: no geometry "${String(geometryName).slice(0, 40)}"`,
          );
        const uniforms = table(dv["uniforms"], `${dat}.uniforms`, SCRIPT_LIMITS.uniforms, uniform);
        for (const [u, spec] of uniforms) {
          if (spec.kind !== "texture") continue;
          const known =
            (HOST_TEXTURES as readonly string[]).includes(spec.name) ||
            setup.targets.has(spec.name);
          if (!known) throw new GraphError(`${dat}.uniforms.${u}: no texture "${spec.name}"`);
          if (spec.name === name && !writes?.pingPong)
            throw new GraphError(
              `${dat}.uniforms.${u}: a pass reads its own target only when it is ping-pong`,
            );
        }
        const g = geometryName === null ? null : setup.geometries.get(geometryName);
        return {
          program: dv["program"],
          geometry: geometryName,
          uniforms,
          camera: camera(dv["camera"], `${dat}.camera`),
          instances:
            dv["instances"] === undefined
              ? null
              : integer(dv["instances"], `${dat}.instances`, 0, g?.instances ?? 0),
        };
      }),
    };
  });
  return { passes };
}

/** The pixel size of a target for an output of `width` × `height`. */
export function targetPixels(size: TargetSize, width: number, height: number): [number, number] {
  const side = SCRIPT_LIMITS.targetSide;
  const clamp = (n: number) => Math.min(side, Math.max(1, Math.round(n)));
  switch (size.kind) {
    case "scale":
      return [clamp(width * size.scale), clamp(height * size.scale)];
    case "height":
      return [clamp((size.height * width) / height), clamp(size.height)];
    case "pixels":
      return [size.width, size.height];
  }
}
