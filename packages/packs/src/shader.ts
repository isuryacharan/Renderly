// Assembling a pack fragment shader, and the checks the validator runs on a shader's text.
//
// The host writes, in this order: the version and precision lines, the varying and output, the
// host uniforms, the prelude, the item's parameter, target and shaped uniforms; then the author's
// file. Authors write only functions, constants and `void main()`, which sets `o_color`.

import {
  aiInputUniform,
  HOST_UNIFORMS,
  type ItemKind,
  PASS_OUTPUT,
  PASS_VARYING,
  type ShaderKind,
} from "./host";
import type { AiInput } from "./host";
import type { Pass, ShaderItem } from "./manifest";
import { paramGlslType, paramUniform } from "./params";
import { PRELUDE, PRELUDE_NAMES } from "./prelude";

export function targetUniform(name: string): string {
  return `t_${name}`;
}

/** Host uniform declarations for an item kind, AI inputs included. */
export function hostDeclarations(kind: ItemKind, inputs: readonly AiInput[] = []): string {
  const lines: string[] = [];
  for (const u of Object.values(HOST_UNIFORMS)) {
    if ((u.kinds as readonly ItemKind[]).includes(kind)) lines.push(`uniform ${u.type} ${u.glsl};`);
  }
  for (const input of inputs) lines.push(`uniform sampler2D ${aiInputUniform(input)};`);
  return lines.join("\n");
}

/** The full fragment shader for one pass, and the line the author's file starts on (1-based). */
export function fragmentSource(
  kind: ShaderKind,
  item: ShaderItem,
  passIndex: number,
  authorSource: string,
): { source: string; authorStartLine: number } {
  const pass = item.passes[passIndex];
  if (!pass) throw new RangeError(`no pass ${passIndex}`);
  const itemLines: string[] = [];
  for (const p of item.params)
    itemLines.push(`uniform ${paramGlslType(p.type)} ${paramUniform(p.key)};`);
  for (const t of item.targets) itemLines.push(`uniform sampler2D ${targetUniform(t.name)};`);
  for (const name of Object.keys({ ...item.uniforms, ...pass.uniforms }))
    itemLines.push(`uniform float ${name};`);
  const header = [
    "#version 300 es",
    "precision highp float;",
    "precision highp int;",
    "precision highp sampler2D;",
    `in vec2 ${PASS_VARYING};`,
    `layout(location = 0) out vec4 ${PASS_OUTPUT};`,
    hostDeclarations(kind, item.inputs),
    PRELUDE.trimEnd(),
    ...itemLines,
    "",
  ].join("\n");
  const authorStartLine = header.split("\n").length;
  return { source: header + authorSource, authorStartLine };
}

export interface ShaderProblem {
  line: number;
  message: string;
}

/** Removes comments, keeping line breaks so line numbers stay right. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

/**
 * Checks a pass shader's text against the item: what it declares itself, which host names it
 * reads, and whether every picture it samples is listed in the pass's inputs. It does not compile
 * GLSL; the runtime does that (S3.2) and maps compiler errors back with `authorStartLine`.
 */
export function checkShaderSource(
  kind: ShaderKind,
  item: ShaderItem,
  pass: Pass,
  source: string,
): ShaderProblem[] {
  const problems: ShaderProblem[] = [];
  const code = stripComments(source);
  const lines = code.split("\n");
  const at = (index: number) => code.slice(0, index).split("\n").length;

  lines.forEach((text, i) => {
    const line = i + 1;
    if (/^\s*#\s*version\b/.test(text))
      problems.push({
        line,
        message: "must not have a #version line: the host writes it (GLSL ES 3.00)",
      });
    else if (/^\s*#\s*(extension|include)\b/.test(text))
      problems.push({ line, message: "#extension and #include are not available to pack shaders" });
    if (/^\s*(?:layout\s*\([^)]*\)\s*)?(?:flat\s+|smooth\s+)?(?:in|out)\s+\w[^(]*;\s*$/.test(text))
      problems.push({
        line,
        message: `must not declare inputs or outputs: the host declares ${PASS_VARYING} and ${PASS_OUTPUT}`,
      });
  });
  for (const m of code.matchAll(/\buniform\b/g))
    problems.push({
      line: at(m.index),
      message:
        'must not declare uniforms: list parameters in "params" and shaped values in "uniforms"',
    });
  for (const m of code.matchAll(/\b(gl_FragColor|texture2D|varying|attribute)\b/g))
    problems.push({
      line: at(m.index),
      message: `"${m[1]}" is GLSL ES 1.00; pack shaders are GLSL ES 3.00 (use texture() and ${PASS_OUTPUT})`,
    });
  if (!/\bvoid\s+main\s*\(\s*(?:void\s*)?\)/.test(code))
    problems.push({ line: 1, message: "must define void main()" });

  const hostNames = new Set<string>();
  for (const u of Object.values(HOST_UNIFORMS))
    if ((u.kinds as readonly string[]).includes(kind)) hostNames.add(u.glsl);
  for (const input of item.inputs) hostNames.add(aiInputUniform(input));
  const shaped = new Set(Object.keys({ ...item.uniforms, ...pass.uniforms }));
  const params = new Set(item.params.map((p) => paramUniform(p.key)));
  const targets = new Map(item.targets.map((t) => [targetUniform(t.name), t.name]));
  const prelude = new Set(PRELUDE_NAMES);
  const pictures = new Map<string, string>([
    ...(kind === "effect" ? [["u_source", "source"] as const] : []),
    ...(kind === "transition" ? [["u_from", "from"] as const, ["u_to", "to"] as const] : []),
    ...item.inputs.map((i) => [aiInputUniform(i), i] as const),
    ...targets,
  ]);
  const reported = new Set<string>();
  const report = (name: string, index: number, message: string) => {
    if (reported.has(name)) return;
    reported.add(name);
    problems.push({ line: at(index), message });
  };

  // A definition of a reserved name: a function, variable or constant named rl_/u_/p_/t_.
  for (const m of code.matchAll(
    /\b(?:void|float|int|uint|bool|[iu]?vec[234]|mat[234](?:x[234])?|sampler2D)\s+((?:rl|u|p|t)_\w+)\s*[(=;,[]/g,
  ))
    report(
      `def:${m[1]}`,
      m.index,
      `must not define "${m[1]}": names starting rl_, u_, p_ and t_ belong to the host`,
    );

  for (const m of code.matchAll(/\b((?:rl|u|p|t)_\w+)/g)) {
    const name = m[1] ?? "";
    const index = m.index;
    if (name.startsWith("rl_")) {
      if (!prelude.has(name)) report(name, index, `"${name}" is not in the shader prelude`);
    } else if (name.startsWith("p_")) {
      if (!params.has(name))
        report(
          name,
          index,
          `"${name}" is not a parameter of this item (declared: ${[...params].join(", ") || "none"})`,
        );
    } else if (name.startsWith("t_")) {
      if (!targets.has(name)) report(name, index, `"${name}" is not a render target of this item`);
    } else if (!hostNames.has(name) && !shaped.has(name)) {
      report(
        name,
        index,
        `"${name}" is neither a host input for a${kind === "effect" ? "n effect" : ` ${kind}`} nor one of this pass's uniforms`,
      );
    }
    const picture = pictures.get(name);
    if (picture !== undefined && !pass.inputs.includes(picture))
      report(
        `in:${name}`,
        index,
        `reads "${name}" but the pass does not list "${picture}" in its inputs`,
      );
  }
  return problems.sort((a, b) => a.line - b.line);
}
