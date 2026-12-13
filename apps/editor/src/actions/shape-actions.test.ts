import {
  newProject,
  ProjectStore,
  shapeRows,
  ViewStore,
  type ShapeNodeInput,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { shapeLabel, shapeOf, shapeShare } from "../shapes/shape";
import { Actions, type ActionContext } from "./registry";
import { SHAPE_ACTIONS } from "./shape-actions";

const SECOND = 705_600_000;

function setup() {
  const store = new ProjectStore(newProject("Shapes"));
  const view = new ViewStore();
  const ctx: ActionContext = {
    store,
    view,
    readOnly: false,
    timeline: null,
    link: null,
    bin: null,
    viewer: null,
    showShortcuts: () => {},
    navigateHome: () => {},
  };
  const actions = new Actions(ctx);
  actions.register(SHAPE_ACTIONS);
  const sequence = () => store.project.sequences[0]!;
  const clip = () =>
    sequence()
      .tracks.flatMap((track) => track.clips)
      .find((c) => c.id === view.get().selection[0])!;
  const kinds = () =>
    shapeRows(shapeOf(clip())!).map((row) => `${"-".repeat(row.depth)}${row.node.kind}`);
  const bytes = () => JSON.stringify({ ...store.project, revision: 0 });
  return { store, view, ctx, actions, sequence, clip, kinds, bytes };
}

describe("shape actions", () => {
  it("add a shape at the playhead on a video track of its own, selected, in one undo step", () => {
    const { store, view, actions, sequence, clip, kinds, bytes } = setup();
    const before = bytes();
    const tracks = sequence().tracks.length;
    view.set({ playhead: 2 * SECOND + 1000 });
    actions.run("shape.add.rectangle");
    expect(clip()).toMatchObject({ start: 2 * SECOND, duration: 5 * SECOND });
    expect(kinds()).toEqual(["rectangle", "fill"]);
    expect(store.undoLabels).toHaveLength(1);
    // The next one over it goes above; one after it, on the top track that is free.
    const first = clip().id;
    actions.run("shape.add.line");
    expect(kinds()).toEqual(["path", "stroke"]);
    const trackOf = (id: string) =>
      sequence().tracks.findIndex((x) => x.clips.some((c) => c.id === id));
    expect(trackOf(clip().id)).toBeGreaterThan(trackOf(first));
    const count = sequence().tracks.length;
    view.set({ playhead: 20 * SECOND });
    actions.run("shape.add.star");
    expect(sequence().tracks).toHaveLength(count);
    for (let i = 0; i < 3; i++) store.undo();
    expect(bytes()).toBe(before);
    expect(sequence().tracks).toHaveLength(tracks);
  });

  it("never move the clips of a magnetic track", () => {
    const { store, actions, sequence, clip } = setup();
    store.dispatch({
      type: "track.add",
      payload: { sequence: sequence().id, id: "magnet0000000000", kind: "video", magnetic: true },
    });
    actions.run("shape.add.ellipse");
    expect(sequence().tracks.find((x) => x.clips.includes(clip()))?.magnetic).toBe(false);
  });

  it("add a part beside the one chosen: outlines above it, paints under it, both into a group", () => {
    const { store, actions, clip, kinds } = setup();
    actions.run("shape.add.rectangle");
    const steps = store.undoLabels.length;
    const added: string[] = [];
    const onAdded = (id: string) => void added.push(id);
    const [rectangle] = shapeOf(clip())!.root;
    actions.run("shape.part.stroke", { near: rectangle, onAdded });
    expect(kinds()).toEqual(["rectangle", "stroke", "fill"]);
    actions.run("shape.part.group", { near: rectangle, onAdded });
    expect(kinds()).toEqual(["group", "rectangle", "stroke", "fill"]);
    const group = added[1];
    actions.run("shape.part.fill", { near: group, onAdded });
    actions.run("shape.part.polygon", { near: added[2], onAdded });
    expect(kinds()).toEqual(["group", "-polystar", "-fill", "rectangle", "stroke", "fill"]);
    // From the palette, with nothing chosen: an outline on top, a paint at the bottom.
    actions.run("shape.part.ellipse");
    actions.run("shape.part.stroke");
    expect(kinds()[0]).toBe("ellipse");
    expect(kinds().at(-1)).toBe("stroke");
    expect(store.undoLabels).toHaveLength(steps + 6);
  });

  it("add parts only to one shape on an unlocked track", () => {
    const { store, view, ctx, actions, sequence, clip } = setup();
    expect(actions.isEnabled("shape.part.fill")).toBe(false);
    actions.run("shape.add.rectangle");
    expect(actions.isEnabled("shape.part.fill")).toBe(true);
    const track = sequence().tracks.find((x) => x.clips.includes(clip()))!;
    store.dispatch({ type: "track.set", payload: { tracks: [track.id], locked: true } });
    expect(actions.isEnabled("shape.part.fill")).toBe(false);
    view.set({ selection: [] });
    ctx.readOnly = true;
    expect(actions.isEnabled("shape.add.rectangle")).toBe(false);
  });
});

describe("a shape clip", () => {
  it("is named for the one thing it draws, and measured by what it paints", () => {
    const { store, actions, sequence, clip } = setup();
    actions.run("shape.add.star");
    expect(shapeLabel(clip())).toBe("Star");
    actions.run("shape.part.ellipse");
    expect(shapeLabel(clip())).toBe("Shape");
    const { width, height } = sequence();
    const unit = Math.min(width, height) / 1080;
    const node: ShapeNodeInput = { kind: "rectangle", size: [200, 100], position: [300, 0] };
    const id = "shapetest0000000";
    const result = store.dispatch({
      type: "shape.add",
      payload: {
        track: sequence().tracks.find((x) => x.clips.includes(clip()))!.id,
        id,
        start: 10 * SECOND,
        duration: SECOND,
        shape: {
          root: ["n0de000000000001", "n0de000000000002"],
          nodes: { n0de000000000001: node, n0de000000000002: { kind: "fill" } },
        },
      },
    });
    expect(result.ok).toBe(true);
    const placed = sequence()
      .tracks.flatMap((x) => x.clips)
      .find((c) => c.id === id)!;
    const share = shapeShare(placed, sequence(), 10 * SECOND)!;
    const expected = [(200 * unit) / width, (100 * unit) / height, (300 * unit) / width, 0];
    expected.forEach((v, i) => expect(share[i as 0]).toBeCloseTo(v, 9));
  });
});
