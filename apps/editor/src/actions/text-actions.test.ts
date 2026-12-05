import {
  newProject,
  ProjectStore,
  TextAnimationUse,
  TEXT_STYLE_PRESETS,
  ViewStore,
  type TextComponent,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { INLINE_TEXT_ANIMATIONS } from "../inspector/text-animations";
import { Actions, type ActionContext } from "./registry";
import { TEXT_ACTIONS } from "./text-actions";

const SECOND = 705_600_000;

function setup() {
  const store = new ProjectStore(newProject("Text"));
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
  actions.register(TEXT_ACTIONS);
  const tracks = () => store.project.sequences[0]?.tracks ?? [];
  const textOf = (id: string) =>
    tracks()
      .flatMap((t) => t.clips)
      .find((c) => c.id === id)
      ?.components.find((c) => (c as { type: string }).type === "text") as
      TextComponent | undefined;
  return { store, view, actions, tracks, textOf };
}

describe("text actions", () => {
  it("add a text at the playhead on a new text track, selected, in one undo step", () => {
    const { store, view, actions, tracks, textOf } = setup();
    const bytes = () => JSON.stringify({ ...store.project, revision: 0 });
    const before = bytes();
    view.set({ playhead: 2 * SECOND + 1000 });
    actions.run("text.add");
    const [id] = view.get().selection;
    expect(id).toBeDefined();
    const text = tracks().filter((t) => t.kind === "text");
    expect(text).toHaveLength(1);
    const clip = text[0]?.clips[0];
    expect(clip?.start).toBe(2 * SECOND); // snapped to the frame grid
    expect(clip?.duration).toBe(5 * SECOND);
    expect(textOf(id as string)?.content).toBe("Your text");
    store.undo();
    expect(bytes()).toBe(before); // revision sits outside undo
  });

  it("use the same text track when it is free, and another when it is not", () => {
    const { view, actions, tracks } = setup();
    actions.run("text.add");
    view.set({ playhead: 10 * SECOND });
    actions.run("text.add");
    expect(tracks().filter((t) => t.kind === "text")).toHaveLength(1);
    view.set({ playhead: 12 * SECOND });
    actions.run("text.add");
    expect(tracks().filter((t) => t.kind === "text")).toHaveLength(2);
  });

  it("add a text in a preset's style, and apply a preset to the selected texts", () => {
    const { view, actions, textOf } = setup();
    actions.run("text.addStyled", { preset: "outline" });
    const [id] = view.get().selection as [string];
    expect(textOf(id)?.style.strokes).toHaveLength(1);
    expect(actions.isEnabled("text.applyPreset")).toBe(true);
    actions.run("text.applyPreset", { preset: "lower-third" });
    expect(textOf(id)?.style.box.enabled).toBe(true);
    expect(textOf(id)?.style.align).toBe("left");
    view.set({ selection: [] });
    expect(actions.isEnabled("text.applyPreset")).toBe(false);
  });

  it("offer only valid presets and inline animations", () => {
    expect(TEXT_STYLE_PRESETS.length).toBeGreaterThan(0);
    for (const animation of INLINE_TEXT_ANIMATIONS) {
      const use = {
        duration: Math.round(animation.seconds * SECOND),
        animators: animation.animators,
      };
      expect(TextAnimationUse.safeParse(use).success, animation.id).toBe(true);
    }
    expect(new Set(INLINE_TEXT_ANIMATIONS.map((a) => a.id)).size).toBe(
      INLINE_TEXT_ANIMATIONS.length,
    );
  });
});
