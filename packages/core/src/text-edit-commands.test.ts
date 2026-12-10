// `text.replace` (S4.4) and the gesture the viewer's text tool runs it in.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./text-commands";
import "./text-edit-commands";
import "./timeline-commands";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import type { TextComponent } from "./text";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const SEQ = id("sq");
const T1 = id("tt1");
const V1 = id("tv1");
const TX = id("tx");

function setup() {
  const project = projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Text",
    revision: 0,
    media: [],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          { id: V1, kind: "video", clips: [] },
          { id: T1, kind: "text", clips: [] },
        ],
      },
    ],
  }) as Project;
  const store = new ProjectStore(project);
  const added = store.dispatch({
    type: "text.add",
    payload: {
      track: T1,
      id: TX,
      start: 0,
      duration: 3 * SEC,
      content: "Hello world",
      runs: [{ start: 6, end: 11, style: { font: { weight: 700 } } }],
    },
  });
  expect(added.ok).toBe(true);
  const text = () =>
    store.project.sequences[0]?.tracks[1]?.clips[0]?.components.find(
      (c) => (c as { type: string }).type === "text",
    ) as TextComponent;
  return { store, text };
}

const saved = (p: Project) => serialiseProject({ ...p, revision: 0 });

describe("text.replace", () => {
  it("sets content and runs together, making the runs valid", () => {
    const { store, text } = setup();
    const result = store.dispatch({
      type: "text.replace",
      payload: {
        clip: TX,
        content: "Hi there, world",
        runs: [
          { start: 10, end: 12, style: { font: { weight: 700 } } },
          { start: 12, end: 15, style: { font: { weight: 700 } } },
          { start: 0, end: 2, style: { font: { italic: true } } },
        ],
      },
    });
    expect(result.ok).toBe(true);
    expect(text().content).toBe("Hi there, world");
    expect(text().runs).toEqual([
      { start: 0, end: 2, style: { font: { italic: true } } },
      { start: 10, end: 15, style: { font: { weight: 700 } } },
    ]);
    expect(store.undoLabels).toEqual(["Edit text", "Add text"]);
  });

  it("refuses runs that split a character, and clips that are not text", () => {
    const { store } = setup();
    const split = store.dispatch({
      type: "text.replace",
      payload: { clip: TX, content: "a😀b", runs: [{ start: 0, end: 2, style: { size: 10 } }] },
    });
    expect(split.ok).toBe(false);
    expect(split.ok ? "" : split.error.message).toContain("splits");
    const missing = store.dispatch({
      type: "text.replace",
      payload: { clip: id("nope"), content: "x", runs: [] },
    });
    expect(missing.ok).toBe(false);
  });

  it("in a gesture: many previews, one undo step on commit; cancel changes nothing", () => {
    const { store, text } = setup();
    const before = saved(store.project);
    const undo = store.undoLabels;
    const revision = store.revision;

    // Cancel: every preview gone, no undo entry, same bytes and revision.
    const cancelled = store.beginGesture("text-edit", "text.replace");
    for (const content of ["Hello world!", "Hello world!!", "Hey"])
      expect(cancelled.preview({ clip: TX, content, runs: [] }).ok).toBe(true);
    expect(text().content).toBe("Hey");
    cancelled.cancel();
    expect(saved(store.project)).toBe(before);
    expect(store.undoLabels).toEqual(undo);
    expect(store.revision).toBe(revision);

    // Commit: one step; undo brings back the text and its runs.
    const gesture = store.beginGesture("text-edit", "text.replace");
    gesture.preview({ clip: TX, content: "Hello", runs: [] });
    const done = gesture.commit({
      clip: TX,
      content: "Hello brave world",
      runs: [{ start: 6, end: 11, style: { font: { italic: true } } }],
    });
    expect(done.ok).toBe(true);
    expect(store.undoLabels).toEqual(["Edit text", ...undo]);
    expect(text().runs).toEqual([{ start: 6, end: 11, style: { font: { italic: true } } }]);
    store.undo();
    expect(saved(store.project)).toBe(before);
    expect(text().runs).toEqual([{ start: 6, end: 11, style: { font: { weight: 700 } } }]);
  });
});
