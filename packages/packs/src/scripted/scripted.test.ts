// Scripted packs (S3.9): the item loader, the render-graph checks, and the QuickJS sandbox with the
// three ports and the hostile packs. The worker sandbox needs a browser: `pnpm test:scripted`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { QuickJSWASMModule } from "quickjs-emscripten-core";
import { callSeed } from "./bootstrap";
import { checkCall, checkSetup, decodeResult, GraphError, type SetupSpec } from "./graph";
import { HOSTILE_PACKS } from "./hostile";
import { loadScriptedPack, type ScriptedItemData } from "./item";
import { DEFAULT_SANDBOX_LIMITS, loadQuickJs, QuickJsSandbox, ScriptError } from "./quickjs";

const ROOT = join(__dirname, "../../../../packs/scripted");

function folder(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(dir, path).replace(/\\/g, "/")] = readFileSync(path, "utf8");
    }
  };
  walk(dir);
  return out;
}

let quickjs: QuickJSWASMModule;
let items: ScriptedItemData[];
beforeAll(async () => {
  quickjs = await loadQuickJs();
  const loaded = loadScriptedPack(folder(ROOT));
  if (!loaded.ok) throw new Error(loaded.problems.join("; "));
  items = loaded.items;
});

const item = (id: string) => items.find((i) => i.item.id === id) as ScriptedItemData;
const CTX = { width: 1920, height: 1080, aspect: 1920 / 1080, seed: 7 };
const sandboxOf = (data: ScriptedItemData) =>
  new QuickJsSandbox(quickjs, data.script, data.scriptFile);

function setupOf(data: ScriptedItemData, sandbox: QuickJsSandbox): SetupSpec {
  const raw = sandbox.call("setup", { ctx: CTX, seed: callSeed(7, "setup", 0) });
  return checkSetup(decodeResult(raw), new Set(Object.keys(data.shaders)), !!data.item.temporal);
}

describe("the scripted pack", () => {
  it("loads its five transitions with their scripts and shaders", () => {
    expect(items.map((i) => i.item.id)).toEqual([
      "glass-shatter",
      "particle-disintegrate",
      "smoke",
      "feathers",
      "pixel-sort",
    ]);
    expect(Object.keys(item("particle-disintegrate").shaders).sort()).toEqual([
      "background.frag",
      "noise.glsl",
      "particles.frag",
      "particles.vert",
      "schedule.glsl",
    ]);
    expect(item("smoke").item.temporal).toEqual({ mode: "simulated", steps: 140 });
  });

  it("refuses a pack that is not the app's own, and items with problems", () => {
    const files = folder(ROOT);
    const manifest = JSON.parse(files["pack.json"] as string);
    const other = loadScriptedPack({
      ...files,
      "pack.json": JSON.stringify({ ...manifest, id: "community.x" }),
    });
    expect(other.ok).toBe(false);
    const broken = loadScriptedPack({
      ...files,
      "transitions/smoke/transition.json": JSON.stringify({
        id: "smoke",
        name: "Smoke",
        script: "gone.js",
        defaultDuration: 1,
        overlap: true,
      }),
    });
    expect(broken.ok ? [] : broken.problems).toEqual([
      "transitions/smoke/transition.json $.script: no file transitions/smoke/gone.js",
    ]);
  });

  it("describes valid setups and frames for every port", () => {
    for (const data of items) {
      const sandbox = sandboxOf(data);
      const setup = setupOf(data, sandbox);
      const frame = sandbox.call("frame", {
        ctx: CTX,
        a: { progress: 0.5, time: 0.75, frame: 22 },
        b: {},
        seed: 1,
      });
      const call = checkCall(decodeResult(frame), setup, "frame()");
      expect(call.passes.length).toBeGreaterThan(0);
      sandbox.dispose();
    }
    const particles = setupOf(
      item("particle-disintegrate"),
      sandboxOf(item("particle-disintegrate")),
    );
    // One point per 5 × 5 pixel cell at 1080p.
    expect(particles.geometries.get("particles")?.vertices).toBe(384 * 216);
    // Feathers: one bent quad (13 rows of 2 vertices) instanced per tile, 48 tiles across.
    const feathers = setupOf(item("feathers"), sandboxOf(item("feathers")));
    expect(feathers.geometries.get("feather")?.vertices).toBe(26);
    expect(feathers.geometries.get("feather")?.instances).toBe(48 * 27);
    // Pixel sort at 1080p sorts 512 rows: init, 9 scan steps and 45 bitonic steps per sorted
    // clip, both clips mid-way, and the picture.
    const sort = sandboxOf(item("pixel-sort"));
    const sortSetup = setupOf(item("pixel-sort"), sort);
    const passesAt = (progress: number) =>
      checkCall(
        decodeResult(sort.call("frame", { ctx: CTX, a: { progress, time: 0, frame: 0 }, seed: 1 })),
        sortSetup,
        "frame()",
      ).passes.length;
    expect([passesAt(0.2), passesAt(0.5), passesAt(0.8)]).toEqual([56, 111, 56]);
    const smoke = sandboxOf(item("smoke"));
    const smokeSetup = setupOf(item("smoke"), smoke);
    expect([...smokeSetup.targets].filter(([, t]) => t.state).map(([n]) => n)).toEqual([
      "velocity",
      "pressure",
      "field",
    ]);
    for (const n of [0, 30, 139]) {
      const step = checkCall(
        decodeResult(smoke.call("step", { ctx: CTX, a: n, b: {}, seed: 1 })),
        smokeSetup,
        "step()",
      );
      // 20 pressure iterations and 7 other passes, plus two splats per jet that blows at that step.
      expect(step.passes.length).toBeGreaterThanOrEqual(27);
    }
  });

  it("answers every call as a pure function of its arguments, in any order", () => {
    const data = item("smoke");
    const a = sandboxOf(data);
    const b = sandboxOf(data);
    const call = (s: QuickJsSandbox, n: number) =>
      s.call("step", { ctx: CTX, a: n, b: {}, seed: callSeed(7, "step", n) });
    for (const n of [0, 70, 3, 139]) call(a, n);
    expect(call(a, 42)).toEqual(call(b, 42));
    const shatter = item("glass-shatter");
    const s1 = sandboxOf(shatter);
    const s2 = sandboxOf(shatter);
    s1.call("frame", { ctx: CTX, a: { progress: 0.9, time: 1, frame: 40 }, seed: 3 });
    const setup = (s: QuickJsSandbox) => s.call("setup", { ctx: CTX, seed: 5 });
    const [x, y] = [setup(s1), setup(s2)];
    expect(x.json).toBe(y.json);
    expect(x.buffers.map((buf) => [...new Uint8Array(buf)])).toEqual(
      y.buffers.map((buf) => [...new Uint8Array(buf)]),
    );
  });

  it("gives Math.random a seeded sequence and no clock", () => {
    const s = new QuickJsSandbox(
      quickjs,
      "function frame() { return { r: [Math.random(), Math.random()], date: typeof Date, perf: typeof performance }; }",
      "random.js",
    );
    const get = (seed: number) =>
      decodeResult(s.call("frame", { ctx: CTX, seed })) as {
        r: number[];
        date: string;
        perf: string;
      };
    expect(get(11).r).toEqual(get(11).r);
    expect(get(11).r).not.toEqual(get(12).r);
    expect(get(11).date).toBe("undefined");
    expect(get(11).perf).toBe("undefined");
    expect(callSeed(1, "step", 2)).not.toBe(callSeed(1, "step", 3));
  });
});

describe("the render-graph checks", () => {
  const shaders = new Set(["a.frag"]);
  const setup = checkSetup(
    {
      targets: { state: { height: 4, pingPong: true, state: true }, scratch: { scale: 0.5 } },
      programs: { p: { fragment: "a.frag" } },
    },
    shaders,
    true,
  );

  it("refuses unknown fields, names that are not names, and missing shader files", () => {
    expect(() => checkSetup({ geometry: {} }, shaders, false)).toThrow(GraphError);
    expect(() =>
      checkSetup({ programs: { p: { fragment: "nope.frag" } } }, shaders, false),
    ).toThrow(/no shader file/);
    expect(() => checkSetup({ targets: { s: { state: true } } }, shaders, false)).toThrow(
      /temporal/,
    );
    expect(() => checkSetup({ targets: { out: {} } }, shaders, false)).toThrow(/host's/);
    expect(() =>
      checkSetup(
        { geometries: { g: { attributes: { position: { data: [1, 2, 3], size: 3 } } } } },
        shaders,
        false,
      ),
    ).toThrow(/Float32Array/);
    expect(() =>
      checkSetup(
        {
          geometries: {
            g: {
              attributes: { position: { data: new Float32Array(9), size: 3 } },
              index: new Uint16Array([0, 1, 3]),
            },
          },
        },
        shaders,
        false,
      ),
    ).toThrow(/names vertex 3/);
  });

  it("refuses a pass reading its own target unless it is ping-pong, and unknown names", () => {
    const draw = (target: string, texture: string) => ({
      passes: [{ target, draws: [{ program: "p", uniforms: { t: { texture } } }] }],
    });
    expect(checkCall(draw("state", "state"), setup, "f").passes).toHaveLength(1);
    expect(() => checkCall(draw("scratch", "scratch"), setup, "f")).toThrow(/ping-pong/);
    expect(() => checkCall(draw("out", "elsewhere"), setup, "f")).toThrow(/no texture/);
    expect(() => checkCall({ passes: [{ target: "nowhere" }] }, setup, "f")).toThrow(/no target/);
    expect(() => checkCall({ passes: [{ draws: [{ program: "q" }] }] }, setup, "f")).toThrow(
      /no program/,
    );
  });

  it("keeps __proto__ an own key that is refused, never a prototype", () => {
    const value = decodeResult({ json: '{"__proto__": {"passes": []}}', buffers: [] });
    expect(() => checkCall(value, setup, "f")).toThrow(/unknown field "__proto__"/);
    expect(({} as Record<string, unknown>)["passes"]).toBeUndefined();
  });
});

describe("hostile packs in QuickJS", () => {
  const limits = { ...DEFAULT_SANDBOX_LIMITS, setupMs: 300, callMs: 50 };
  for (const pack of HOSTILE_PACKS) {
    it(`${pack.name}: ${pack.attempt}`, () => {
      const source = pack.source.replace(/__PROBE__/g, "http://127.0.0.1:9/");
      const started = performance.now();
      let outcome: "clean" | "refused" | string;
      try {
        const sandbox = new QuickJsSandbox(quickjs, source, `${pack.name}.js`, limits);
        const raw = sandbox.call(pack.call ?? "frame", {
          ctx: CTX,
          a: { progress: 0.5, time: 0, frame: 0 },
          seed: 1,
        });
        const result = decodeResult(raw) as { found?: string[] };
        if (pack.call === "setup") {
          checkSetup(result, new Set(["x.frag"]), false);
          outcome = "clean";
        } else if (Array.isArray(result.found))
          outcome = result.found.length === 0 ? "clean" : `found ${result.found.join(", ")}`;
        else {
          checkCall(
            result,
            { geometries: new Map(), programs: new Map(), targets: new Map() },
            "frame()",
          );
          outcome = "clean";
        }
        sandbox.dispose();
      } catch (error) {
        expect(error instanceof ScriptError || error instanceof GraphError).toBe(true);
        outcome = "refused";
      }
      expect(outcome).toBe(pack.expect);
      // Never hangs: every refusal comes within its budgets and a margin. (Filling 64 MB of WASM
      // memory, between two checks of the clock, took 0.9 s once with every test file running.)
      expect(performance.now() - started).toBeLessThan(limits.setupMs + limits.callMs + 2000);
      // The host's own prototypes are untouched.
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
      expect(([] as unknown as Record<string, unknown>)["polluted"]).toBeUndefined();
    });
  }

  it("stops a loop at its CPU budget and a blow-up at its memory budget, with reasons", () => {
    const loop = new QuickJsSandbox(quickjs, "function frame() { for (;;) {} }", "loop.js");
    expect(() => loop.call("frame", { ctx: CTX, seed: 1 })).toThrow(/CPU budget/);
    const memory = new QuickJsSandbox(
      quickjs,
      "function frame() { var k = []; for (;;) k.push(new Float64Array(1 << 20)); }",
      "memory.js",
    );
    let reason = "";
    try {
      memory.call("frame", { ctx: CTX, seed: 1 });
    } catch (error) {
      reason = (error as ScriptError).reason;
    }
    expect(reason).toBe("memory");
    // The sandbox survives a refused call: the next call runs.
    const s = new QuickJsSandbox(
      quickjs,
      "var n = 0; function frame() { if (n++ === 0) for (;;) {} return { passes: [] }; }",
      "again.js",
    );
    expect(() => s.call("frame", { ctx: CTX, seed: 1 })).toThrow(ScriptError);
    expect(decodeResult(s.call("frame", { ctx: CTX, seed: 1 }))).toEqual({ passes: [] });
  });
});
