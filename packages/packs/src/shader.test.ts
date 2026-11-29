import { describe, expect, it } from "vitest";
import { effectSchema, fragmentSource, PRELUDE, transitionSchema } from "./index";

const effect = effectSchema.parse({
  id: "e",
  name: "E",
  shader: "glsl300es",
  params: [
    { key: "intensity", type: "range", min: 0, max: 1, default: 0.5 },
    { key: "center", type: "point", default: [0.5, 0.5] },
    {
      key: "gradient",
      type: "gradient",
      default: [
        { at: 0, color: "#000000" },
        { at: 1, color: "#ffffff" },
      ],
    },
  ],
  uniforms: { u_amount: "intensity" },
  targets: [{ name: "half", scale: 0.5 }],
  inputs: ["depth"],
  passes: [
    { frag: "a.frag", inputs: ["source"], target: "half", uniforms: { u_dir: "1.0" } },
    { frag: "b.frag", inputs: ["half"], target: "out" },
  ],
});

describe("fragmentSource", () => {
  it("declares the host inputs, prelude, parameters, targets and uniforms above the author's code", () => {
    const author = "void main() {\n  o_color = texture(u_source, v_uv);\n}\n";
    const { source, authorStartLine } = fragmentSource("effect", effect, 0, author);
    const lines = source.split("\n");
    expect(lines[0]).toBe("#version 300 es");
    expect(lines.slice(authorStartLine - 1).join("\n")).toBe(author);
    for (const declaration of [
      "in vec2 v_uv;",
      "layout(location = 0) out vec4 o_color;",
      "uniform sampler2D u_source;",
      "uniform float u_time;",
      "uniform int u_frame;",
      "uniform uint u_seed;",
      "uniform float u_random;",
      "uniform vec2 u_resolution;",
      "uniform sampler2D u_depth;",
      "uniform float p_intensity;",
      "uniform vec2 p_center;",
      "uniform sampler2D p_gradient;",
      "uniform sampler2D t_half;",
      "uniform float u_amount;",
      "uniform float u_dir;",
    ])
      expect(lines).toContain(declaration);
    expect(source).not.toContain("u_progress");
    expect(source).toContain(PRELUDE.trimEnd());
    // The prelude reads host uniforms, so they come first.
    expect(source.indexOf("uniform uint u_seed;")).toBeLessThan(source.indexOf("rl_random("));
    // Pass uniforms belong to their pass only.
    expect(fragmentSource("effect", effect, 1, author).source).not.toContain("u_dir");
  });

  it("gives transitions from, to and progress instead of source", () => {
    const t = transitionSchema.parse({
      id: "t",
      name: "T",
      shader: "glsl300es",
      defaultDuration: 1,
      overlap: false,
      passes: [{ frag: "t.frag", inputs: ["from", "to"], target: "out" }],
    });
    const { source } = fragmentSource("transition", t, 0, "void main() {}\n");
    expect(source).toContain("uniform sampler2D u_from;");
    expect(source).toContain("uniform sampler2D u_to;");
    expect(source).toContain("uniform float u_progress;");
    expect(source).not.toContain("u_source");
  });
});
