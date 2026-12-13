// Shapes in the model (S10.3, decision 0058): the tree's rules, its values over time, the
// commands that change it, and how a shape clip goes through the ones every clip goes through.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./compound-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./link-commands";
import "./reference-commands";
import "./timeline-commands";
import "./shape-commands";
import type { Command } from "./commands";
import { drivableRange } from "./components";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { shapeProblems, shapeRows, type ShapeComponent } from "./shape";
import { type ShapeNodeInput, ShapeTree } from "./shape-schema";
import { ProjectStore } from "./store";
import { isAdjustment, isShape, isSourceless } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const SEQ = id("sq");
const [V1, FX, S1] = [id("tv1"), id("tfx"), id("cs1")];
const [GROUP, RECT, FILL] = [id("ng"), id("nr"), id("nf")];

const tree = (nodes: Record<string, ShapeNodeInput>, root: string[]) =>
  ShapeTree.parse({ root, nodes });
const box = () =>
  tree(
    {
      [GROUP]: { kind: "group", children: [RECT, FILL] },
      [RECT]: { kind: "rectangle", size: [200, 100] },
      [FILL]: { kind: "fill", color: "#ff0000" },
    },
    [GROUP],
  );

const track = (name: string, kind: string) => ({
  id: name,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips: [],
});

function setup() {
  const project = projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("prj"),
    revision: 0,
    name: "Shapes",
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        sampleRate: 48000,
        tracks: [track(V1, "video"), track(FX, "effect")],
        markers: [],
      },
    ],
    media: [],
    packs: [],
  }) as Project;
  const store = new ProjectStore(project);
  const run = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(`${command.type}: ${JSON.stringify(result)}`);
  };
  const add = (clip = S1, start = 0, shape = box()) =>
    run({
      type: "shape.add",
      payload: { track: V1, id: clip, start: start * SEC, duration: 4 * SEC, shape },
    });
  const clips = () => store.project.sequences[0]!.tracks[0]!.clips;
  const shape = (n = 0) =>
    clips()[n]!.components.find(
      (c) => (c as { type: string }).type === "shape",
    ) as unknown as ShapeComponent;
  const at = (t: number) => {
    const graph = evaluateSequence(store.project, SEQ)!;
    return frameAt(graph, t * SEC);
  };
  return { store, run, add, clips, shape, at };
}

describe("the shape tree", () => {
  it("is listed top first, groups before what they hold", () => {
    expect(shapeRows(box()).map((r) => [r.id, r.depth, r.parent, r.index])).toEqual([
      [GROUP, 0, null, 0],
      [RECT, 1, GROUP, 0],
      [FILL, 1, GROUP, 1],
    ]);
  });

  it("refuses nodes without a place, with two, missing, or too deep", () => {
    const fill: ShapeNodeInput = { kind: "fill" };
    const group = (children: string[]): ShapeNodeInput => ({ kind: "group", children });
    const says = (t: ShapeTree) => shapeProblems(t).map((p) => p.message);
    expect(says(box())).toEqual([]);
    expect(says(tree({ [FILL]: fill }, []))).toEqual(["has no place in the tree"]);
    expect(says(tree({ [FILL]: fill }, [FILL, FILL]))).toEqual([
      "names a node that has a place already",
    ]);
    expect(says(tree({}, [FILL]))).toEqual(["names no node"]);
    // A group in itself has no place from the root.
    expect(says(tree({ [GROUP]: group([GROUP]) }, []))).toEqual(["has no place in the tree"]);
    const deep = Object.fromEntries(
      Array.from({ length: 19 }, (_, i) => [id(`n${i}x`), group(i < 18 ? [id(`n${i + 1}x`)] : [])]),
    );
    expect(says(tree(deep, [id("n0x")]))[0]).toBe("nests more than 16 groups deep");
  });

  it("gives expressions the range of a node's field, whatever its kind", () => {
    expect(drivableRange("shape", `nodes.${RECT}.size.x`)).toEqual({ min: 0, max: 40_000 });
    expect(drivableRange("shape", `nodes.${FILL}.opacity`)).toEqual({ min: 0, max: 1 });
    expect(drivableRange("shape", `nodes.${GROUP}.rotation`)).toEqual({});
    expect(drivableRange("shape", `nodes.${FILL}.color`)).toBeNull();
    expect(drivableRange("shape", `nodes.${FILL}.nothing`)).toBeNull();
    expect(drivableRange("shape", "root")).toBeNull();
    // An effect's parameters are still whatever their pack says.
    expect(drivableRange("effect", "params.centre.x")).toEqual({});
  });
});

describe("shape clips", () => {
  it("go on video tracks, without a source", () => {
    const { store, add, clips } = setup();
    add();
    expect(isShape(clips()[0]!)).toBe(true);
    expect(isSourceless(clips()[0]!)).toBe(true);
    expect(isAdjustment(clips()[0]!)).toBe(false);
    const payload = { track: FX, id: id("cs2"), start: 0, duration: SEC, shape: box() };
    expect(store.dispatch({ type: "shape.add", payload })).toMatchObject({ ok: false });
    const plain = {
      type: "clip.add",
      payload: {
        track: V1,
        clips: [{ id: id("cs2"), start: 5 * SEC, duration: SEC, components: [] }],
      },
    };
    expect(store.dispatch(plain)).toMatchObject({ ok: false });
  });

  it("are drawn with their tree at the time, keys kept in range", () => {
    const { run, add, at, store } = setup();
    add();
    const before = graphHash(evaluateSequence(store.project, SEQ)!);
    expect(at(1).layers[0]).toMatchObject({ media: "", shape: { root: [GROUP] } });
    const key = (field: string, time: number, value: unknown) =>
      run({
        type: "component.setMany",
        payload: {
          clips: [S1],
          component: "shape",
          field: `nodes.${field}`,
          value,
          time: time * SEC,
          record: true,
        },
      });
    key(`${RECT}.size`, 0, [200, 100]);
    key(`${RECT}.size`, 2, [400, 300]);
    key(`${FILL}.color`, 0, "#ff0000");
    key(`${FILL}.color`, 2, "#0000ff");
    for (const field of [`${RECT}.size`, `${FILL}.color`])
      run({
        type: "keyframe.ease",
        payload: {
          clips: [S1],
          component: "shape",
          fields: [`nodes.${field}`],
          time: 0,
          preset: "linear",
        },
      });
    expect(graphHash(evaluateSequence(store.project, SEQ)!)).not.toBe(before);
    const mid = at(1);
    expect(mid.layers[0]!.shape!.nodes[RECT]).toMatchObject({ size: [300, 200] });
    expect(mid.layers[0]!.shape!.nodes[FILL]).toMatchObject({ color: "#800080" });
    expect(at(2).layers[0]!.shape!.nodes[RECT]).toMatchObject({ size: [400, 300] });
    expect(mid.hash).not.toBe(at(2).hash);
    // The stored tree is untouched by looking at it.
    expect(store.project).toEqual(projectSchema().parse(store.project));
  });

  it("follow expressions, and links to other shapes", () => {
    const { run, add, at } = setup();
    add();
    const other = id("cs2");
    add(other, 4);
    run({
      type: "expr.set",
      payload: {
        clip: S1,
        component: "shape",
        path: `nodes.${RECT}.radius`,
        source: "a / 10 + 5",
        links: { a: { clip: other, component: "shape", path: `nodes.${RECT}.size.x` } },
      },
    });
    expect(at(1).layers[0]!.shape!.nodes[RECT]).toMatchObject({ radius: 25 });
    // Taking the node away takes the link with it; what it read stays.
    run({ type: "shape.removeNode", payload: { clip: other, node: RECT } });
    expect(at(1).layers[0]!.shape!.nodes[RECT]).toMatchObject({ radius: 25 });
  });

  it("keep their motion through a split, and can be rejoined and lengthened", () => {
    const { run, add, at, clips, store } = setup();
    add();
    run({
      type: "component.setMany",
      payload: {
        clips: [S1],
        component: "shape",
        field: `nodes.${GROUP}.rotation`,
        value: 0,
        time: 0,
        record: true,
      },
    });
    run({
      type: "component.setMany",
      payload: {
        clips: [S1],
        component: "shape",
        field: `nodes.${GROUP}.rotation`,
        value: 180,
        time: 4 * SEC,
      },
    });
    const turn = (t: number) =>
      (at(t).layers[0]!.shape!.nodes[GROUP] as { rotation: number }).rotation;
    const before = [0.5, 1, 2.5, 3.9].map(turn);
    run({ type: "clip.split", payload: { clips: [S1], t: 2 * SEC } });
    expect(clips()).toHaveLength(2);
    [0.5, 1, 2.5, 3.9].forEach((t, i) => expect(turn(t)).toBeCloseTo(before[i]!, 6));
    run({ type: "clip.join", payload: { clips: [S1] } });
    expect(clips()).toHaveLength(1);
    [0.5, 1, 2.5, 3.9].forEach((t, i) => expect(turn(t)).toBeCloseTo(before[i]!, 6));
    run({ type: "clip.trim", payload: { clips: [S1], edge: "end", delta: 5 * SEC } });
    expect(clips()[0]!.duration).toBe(9 * SEC);
    expect(
      store.dispatch({ type: "clip.speed", payload: { clips: [S1], speed: 2 } }),
    ).toMatchObject({ ok: false });
  });
});

describe("shape commands", () => {
  const STROKE = id("nstr");
  const stroke = () => tree({ [STROKE]: { kind: "stroke", width: 4 } }, [STROKE]);

  it("add, move and remove nodes, each one undo step that undo takes back to the byte", () => {
    const { store, run, add, shape } = setup();
    add();
    const states = [serialiseProject(store.project)];
    const step = (command: Command) => {
      run(command);
      states.push(serialiseProject(store.project));
    };
    step({
      type: "shape.addNodes",
      payload: { clip: S1, parent: GROUP, index: 1, shape: stroke() },
    });
    expect(shapeRows(shape()).map((r) => r.id)).toEqual([GROUP, RECT, STROKE, FILL]);
    step({ type: "shape.moveNode", payload: { clip: S1, node: STROKE, parent: GROUP, index: 2 } });
    expect(shapeRows(shape()).map((r) => r.id)).toEqual([GROUP, RECT, FILL, STROKE]);
    step({ type: "shape.moveNode", payload: { clip: S1, node: STROKE, parent: null, index: 0 } });
    expect(shape().root).toEqual([STROKE, GROUP]);
    step({
      type: "keyframe.add",
      payload: {
        clips: [S1],
        component: "shape",
        fields: [`nodes.${RECT}.size`, `nodes.${STROKE}.width`],
        time: SEC,
      },
    });
    step({ type: "shape.removeNode", payload: { clip: S1, node: GROUP } });
    expect(Object.keys(shape().nodes)).toEqual([STROKE]);
    expect(Object.keys(shape().keys ?? {})).toEqual([`nodes.${STROKE}.width`]);
    const plain = (s: string) => s.replace(/"revision": \d+/, "");
    for (let i = states.length - 2; i >= 0; i--) {
      store.undo();
      expect(plain(serialiseProject(store.project))).toBe(plain(states[i]!));
    }
  });

  it("refuse what would break the tree", () => {
    const { store, add, run } = setup();
    add();
    const refused = (type: string, payload: Record<string, unknown>) => {
      const before = serialiseProject(store.project);
      expect(store.dispatch({ type, payload: { clip: S1, ...payload } })).toMatchObject({
        ok: false,
      });
      expect(serialiseProject(store.project)).toBe(before);
    };
    refused("shape.addNodes", { parent: RECT, shape: stroke() });
    refused("shape.addNodes", { parent: GROUP, shape: box() });
    refused("shape.addNodes", { parent: GROUP, shape: tree({}, []) });
    refused("shape.addNodes", { parent: id("nobody"), shape: stroke() });
    refused("shape.moveNode", { node: GROUP, parent: GROUP, index: 0 });
    refused("shape.moveNode", { node: FILL, parent: RECT, index: 0 });
    refused("shape.removeNode", { node: id("nobody") });
    const bad = (field: string, value: unknown) => ({
      type: "component.setMany",
      payload: { clips: [S1], component: "shape", field, value },
    });
    for (const command of [
      bad(`nodes.${RECT}.size`, [-1, 4]),
      bad(`nodes.${FILL}.color`, "red"),
      bad(`nodes.${FILL}.kind`, "rectangle"),
      bad(`nodes.__proto__.size`, [1, 1]),
      bad("root", []),
    ])
      expect(store.dispatch(command), JSON.stringify(command)).toMatchObject({ ok: false });
    run(bad(`nodes.${FILL}.paint`, "linear"));
    run(bad(`nodes.${FILL}.enabled`, false));
  });
});
