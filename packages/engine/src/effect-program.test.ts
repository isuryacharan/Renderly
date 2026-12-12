import { FLICKS_PER_SECOND, type EffectUse } from "@renderly/core";
import { random01 } from "@renderly/packs";
import { describe, expect, it } from "vitest";
import { BUILTIN_COLOR } from "./builtin-color";
import {
  bySlot,
  buildProgram,
  compileMessages,
  effectClock,
  hostValues,
  loadEffectPack,
  paramValue,
  passUniforms,
  resolvedParams,
  sourceHash,
  targetSize,
  usableProgram,
  type EffectItemData,
} from "./effect-program";
import { runAnimates, toRuns, toTimeline, adjustmentDraws, toTransform } from "./timeline";

const S = FLICKS_PER_SECOND;

/** A two-pass item laid out like the example Retro VHS (a blur into a half-size target). */
async function vhs(): Promise<EffectItemData> {
  const loaded = await loadEffectPack({
    "pack.json": JSON.stringify({
      format: "renderly-pack",
      formatVersion: 1,
      id: "example.retro-vhs",
      version: "1.0.0",
      name: "Retro VHS",
      author: { name: "Tests" },
      license: "Apache-2.0",
      items: [{ type: "effect", path: "effects/retro-vhs/effect.json" }],
    }),
    "effects/retro-vhs/effect.json": JSON.stringify({
      id: "retro-vhs",
      name: "Retro VHS",
      shader: "glsl300es",
      params: [{ key: "intensity", type: "range", min: 0, max: 1, default: 0.6 }],
      uniforms: { u_bleed: "mix(1.0, 6.0, pow(intensity, 0.5))" },
      targets: [{ name: "blur", scale: 0.5 }],
      passes: [
        { frag: "bleed.frag", inputs: ["source"], target: "blur" },
        { frag: "vhs.frag", inputs: ["source", "blur"], target: "out" },
      ],
    }),
    "effects/retro-vhs/bleed.frag": `void main() {
  o_color = rl_blur9(u_source, v_uv, vec2(u_bleed / u_resolution.x, 0.0));
}
`,
    "effects/retro-vhs/vhs.frag": `void main() {
  vec4 a = texture(u_source, v_uv);
  vec4 b = texture(t_blur, v_uv);
  o_color = mix(a, b, p_intensity);
}
`,
  });
  if (!loaded.ok) throw new Error(loaded.problems.join("; "));
  const item = loaded.items[0];
  if (!item) throw new Error("no item");
  return item;
}

/** A small item with one parameter of each kind the host converts. */
async function kinds(): Promise<EffectItemData> {
  const loaded = await loadEffectPack({
    "pack.json": JSON.stringify({
      format: "renderly-pack",
      formatVersion: 1,
      id: "test.kinds",
      version: "2.1.0",
      name: "Kinds",
      author: { name: "Tests" },
      license: "MIT",
      items: [{ type: "effect", path: "e/effect.json" }],
    }),
    "e/effect.json": JSON.stringify({
      id: "kinds",
      name: "Kinds",
      shader: "glsl300es",
      slot: "grade",
      params: [
        { key: "amount", type: "range", min: 0, max: 2, default: 1 },
        { key: "angle", type: "angle", default: 90 },
        { key: "center", type: "point", default: [0.25, 0.75] },
        { key: "color", type: "color", default: "#ff8000" },
        {
          key: "mode",
          type: "select",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
          default: "b",
        },
        { key: "invert", type: "toggle", default: true },
        {
          key: "curve",
          type: "curve",
          default: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
      uniforms: { u_k: "amount * 2 + time + width / 1000" },
      passes: [{ frag: "a.frag", inputs: ["source"], target: "out", uniforms: { u_m: "mode" } }],
      bloom: "amount * 0.25",
    }),
    "e/a.frag": "void main() {\n  o_color = texture(u_source, v_uv) * u_k;\n}\n",
  });
  if (!loaded.ok) throw new Error(loaded.problems.join("; "));
  return loaded.items[0] as EffectItemData;
}

describe("effect programs", () => {
  it("builds a two-pass item: every pass with the prelude, from the author's first line", async () => {
    const data = await vhs();
    expect(data.hash).toMatch(/^sha256-/);
    const built = buildProgram(data);
    if (!built.ok) throw new Error(built.message);
    const { program } = built;
    expect(program.key).toBe("example.retro-vhs/retro-vhs@1.0.0");
    expect(program.passes.map((p) => [p.file, p.target])).toEqual([
      ["effects/retro-vhs/bleed.frag", "blur"],
      ["effects/retro-vhs/vhs.frag", "out"],
    ]);
    for (const pass of program.passes) {
      const lines = pass.source.split("\n");
      expect(lines[0]).toBe("#version 300 es");
      expect(lines.slice(pass.authorStartLine - 1).join("\n")).toBe(data.shaders[pass.file]);
      expect(pass.source).toContain("uint rl_hash(uint x)");
    }
  });

  it("turns stored values into uniforms as the format says, falling back to defaults", async () => {
    const data = await kinds();
    const built = buildProgram(data);
    if (!built.ok) throw new Error(built.message);
    const { program } = built;
    const host = { frame: 3, time: 0.1, width: 1920, height: 1080, seed: 77 };
    const values = resolvedParams(program, { amount: 0.5, angle: 180, mode: "zzz", color: 4 });
    const u = passUniforms(program, 0, values, host, [960, 540]);
    expect(u["p_amount"]).toEqual({ kind: "float", value: 0.5 });
    expect(u["p_angle"]).toEqual({ kind: "float", value: Math.PI });
    // A point is fractions from the top left; the shader gets texture coordinates (y up).
    expect(u["p_center"]).toEqual({ kind: "vec2", value: [0.25, 0.25] });
    // A value that does not fit its parameter is the default.
    expect(u["p_color"]).toEqual({ kind: "vec4", value: [1, 128 / 255, 0, 1] });
    expect(u["p_mode"]).toEqual({ kind: "int", value: 1 });
    expect(u["p_invert"]).toEqual({ kind: "bool", value: true });
    expect(u["p_curve"]?.kind).toBe("curve");
    expect(u["u_k"]).toEqual({ kind: "float", value: 0.5 * 2 + 0.1 + 1.92 });
    expect(u["u_m"]).toEqual({ kind: "float", value: 1 });
    expect(u["u_targetSize"]).toEqual({ kind: "vec2", value: [960, 540] });
    expect(u["u_resolution"]).toEqual({ kind: "vec2", value: [1920, 1080] });
    // How close a camera, a compound or a parent brings the clip (decision 0043): 1 without one.
    expect(u["u_layerScale"]).toEqual({ kind: "float", value: 1 });
    const closer = passUniforms(program, 0, values, { ...host, layerScale: 4 }, [960, 540]);
    expect(closer["u_layerScale"]).toEqual({ kind: "float", value: 4 });
    expect(u["u_frame"]).toEqual({ kind: "int", value: 3 });
    expect(u["u_seed"]).toEqual({ kind: "uint", value: 77 });
    expect(u["u_random"]).toEqual({ kind: "float", value: random01(77, 3) });
    expect(paramValue(program.params[0] as never, 5)).toBe(1); // out of range: the default
  });

  it("steps time by whole frames of the sequence", () => {
    const frame = S / 30;
    expect(effectClock(0, [30, 1])).toEqual({ frame: 0, time: 0 });
    expect(effectClock(frame - 1, [30, 1])).toEqual({ frame: 0, time: 0 });
    expect(effectClock(frame, [30, 1])).toEqual({ frame: 1, time: 1 / 30 });
    expect(effectClock(10 * frame + frame / 2, [30, 1]).frame).toBe(10);
    // NTSC: 1001/30000 s a frame.
    expect(effectClock(S, [30000, 1001]).frame).toBe(29);
    const data = { rate: [25, 1], seed: -1 } as unknown as EffectUse;
    expect(hostValues(data, 2 * S, 100, 50)).toEqual({
      frame: 50,
      time: 2,
      width: 100,
      height: 50,
      seed: 0xffffffff,
    });
  });

  it("orders by slot, keeping the given order within a slot", () => {
    const items = [
      { slot: "stylize" as const, n: 1 },
      { slot: "filter" as const, n: 2 },
      { slot: "stylize" as const, n: 3 },
      { slot: "adjust" as const, n: 4 },
      { slot: "grade" as const, n: 5 },
      { slot: "adjust" as const, n: 6 },
    ];
    expect(bySlot(items).map((i) => i.n)).toEqual([2, 4, 6, 5, 1, 3]);
    expect(BUILTIN_COLOR.slot).toBe("adjust");
  });

  it("evaluates bloom from its expression, within 0 and 1", async () => {
    const built = buildProgram(await kinds());
    if (!built.ok) throw new Error(built.message);
    const { bloomAmount } = await import("./effect-program");
    const host = { frame: 0, time: 0, width: 2, height: 2, seed: 0 };
    expect(bloomAmount(built.program, resolvedParams(built.program, {}), host)).toBe(0.25);
    expect(bloomAmount(built.program, resolvedParams(built.program, { amount: 2 }), host)).toBe(
      0.5,
    );
  });

  it("maps compiler messages to the author's file and line", async () => {
    const built = buildProgram(await vhs());
    if (!built.ok) throw new Error(built.message);
    const pass = built.program.passes[1];
    if (!pass) throw new Error("no pass");
    const at = pass.authorStartLine + 4;
    expect(
      compileMessages(
        `ERROR: 0:${at}: 'fo' : undeclared identifier\nERROR: 0:${at + 1}: '' : compilation terminated\n`,
        pass,
      ),
    ).toEqual([
      "effects/retro-vhs/vhs.frag line 5: 'fo' : undeclared identifier",
      "effects/retro-vhs/vhs.frag line 6: '' : compilation terminated",
    ]);
    expect(compileMessages("ERROR: 0:3: 'x' : bad", pass)[0]).toMatch(/host declarations, line 3/);
    expect(compileMessages("", pass)).toEqual(["effects/retro-vhs/vhs.frag: does not compile"]);
  });

  it("sizes targets by their scale, at least a pixel, and hashes sources for the cache", () => {
    expect(targetSize(1920, 1080, 0.5)).toEqual([960, 540]);
    expect(targetSize(3, 3, 1 / 16)).toEqual([1, 1]);
    expect(sourceHash("a")).not.toBe(sourceHash("b"));
    expect(sourceHash("void main(){}")).toBe(sourceHash("void main(){}"));
  });

  it("refuses an item whose shader file is missing, with a reason", async () => {
    const data = await vhs();
    const built = buildProgram({ ...data, shaders: {} });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.message).toMatch(/no shader/);
  });
});

describe("missing and other copies (S3.5)", () => {
  it("passes through an item it was never given, and a copy other than the pinned one", async () => {
    const data = await vhs();
    const built = buildProgram(data);
    if (!built.ok) throw new Error(built.message);
    const program = built.program;
    expect(program.hash).toBe(data.hash);
    // The pinned copy runs.
    expect(usableProgram({ hash: data.hash }, program)).toBe(program);
    // Missing everywhere: the renderer has no program for it.
    expect(usableProgram({ hash: data.hash }, null)).toBeNull();
    // The same pack@version with other contents (installed here, never published): not run.
    expect(usableProgram({ hash: "sha256-other" }, program)).toBeNull();
    // The app's own items carry no hash and always run.
    expect(usableProgram({ hash: "" }, BUILTIN_COLOR)).toBe(BUILTIN_COLOR);
  });
});

describe("timeline with effects", () => {
  const effect = {
    id: "e".padEnd(16, "0"),
    pack: "p.x",
    item: "x",
    version: "1.0.0",
    hash: "",
    params: {},
    seed: 1,
    rate: [30, 1] as [number, number],
  };

  it("never merges clips with effects: each counts time from its own start", () => {
    const transform = toTransform({ effects: [effect] });
    const runs = toRuns([
      { source: 0, in: 0, out: S, start: 0, transform },
      { source: 0, in: S, out: 2 * S, start: S, transform },
    ]);
    expect(runs.map((r) => r.start)).toEqual([0, S]);
    expect(runAnimates(runs[0] as never)).toBe(true);
    const plain = toRuns([
      { source: 0, in: 0, out: S, start: 0 },
      { source: 0, in: S, out: 2 * S, start: S },
    ]);
    expect(plain).toHaveLength(1);
    expect(runAnimates(plain[0] as never)).toBe(false);
  });

  it("gives adjustment layers their clip time", () => {
    const timeline = toTimeline([
      {
        source: -1,
        in: 0,
        out: 2 * S,
        start: S,
        layer: 1,
        adjustment: true,
        transform: toTransform({ effects: [effect] }),
      },
    ]);
    expect(adjustmentDraws(timeline, 1.5 * S)[0]?.clipTime).toBe(0.5 * S);
  });
});
