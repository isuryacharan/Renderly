// S4.3 and S4.5's model (schema version 13): text clips on text tracks, their commands (one undo
// step each), style keyframes by path, and what the evaluator gives the renderer.

import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./effect-commands";
import "./keyframe-commands";
import "./text-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { componentDefaults } from "./components";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import type { Key } from "./keyframes";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Project } from "./schema";
import { ProjectStore } from "./store";
import { resolveSpans, type TextComponent } from "./text";
import { StylePatch, TextStyle, type AnimatorValue } from "./text-schema";
import { TEXT_STYLE_PRESETS } from "./text-presets";
import { checkTimeline } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const FRAME = SEC / 30;
const SEQ = id("sq");
const V1 = id("tv1");
const T1 = id("tt1");
const T2 = id("tt2");
const AV = id("mav");
const CA = id("ca");
const TX = id("tx");
const TY = id("ty");
const HASH = "sha256-AAAA";

/** The project as saved, without its revision. */
const saved = (p: Project) => serialiseProject({ ...p, revision: 0 });

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Text",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(60),
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
      },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: V1,
            kind: "video",
            clips: [{ id: CA, media: AV, start: 0, duration: s(6), in: 0 }],
          },
          { id: T1, kind: "text", clips: [] },
          { id: T2, kind: "text", magnetic: true, clips: [] },
        ],
      },
    ],
  }) as Project;
}

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const clip = (clipId: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const text = (clipId: string) =>
    clip(clipId)?.components.find((c) => (c as { type: string }).type === "text") as
      TextComponent | undefined;
  const animation = (clipId: string) =>
    clip(clipId)?.components.find((c) => (c as { type: string }).type === "textAnimation") as
      Record<string, unknown> | undefined;
  return { store, ok, fails, clip, text, animation };
}

const addText = (extra: Record<string, unknown> = {}): Command => ({
  type: "text.add",
  payload: { track: T1, id: TX, start: s(1), duration: s(3), content: "Hello world", ...extra },
});

const FADE: AnimatorValue = {
  unit: "character",
  order: "forward",
  seed: 0,
  start: 0,
  end: 1,
  spread: 0.5,
  properties: {
    opacity: [
      { t: 0, v: 0, ease: "linear" },
      { t: 1, v: 1, ease: "easeOut" },
    ],
  },
};

describe("the text component (schema version 13)", () => {
  it("has a full default style", () => {
    const text = componentDefaults("text") as unknown as TextComponent;
    expect(text.content).toBe("");
    expect(text.runs).toEqual([]);
    expect(text.boxMode).toBe("auto");
    expect(text.style).toEqual(TextStyle.parse({}));
    expect(text.style.font).toEqual({ family: "Geist", weight: 400, italic: false });
    expect(text.style.fill.kind).toBe("solid");
    expect(text.style.strokes).toEqual([]);
    expect(text.style.box).toMatchObject({ enabled: false, extent: "block" });
  });

  it("belongs on text tracks, and text tracks take only clips without a source", () => {
    const p = project();
    const text = { ...componentDefaults("text"), content: "Hi" };
    const withClip = (track: number, clip: Record<string, unknown>) => {
      const copy = JSON.parse(JSON.stringify(p)) as Record<string, unknown> & {
        sequences: { tracks: { clips: unknown[] }[] }[];
      };
      copy.sequences[0]?.tracks[track]?.clips.push(clip);
      return projectSchema().safeParse(copy);
    };
    expect(
      withClip(1, { id: TX, start: 0, duration: s(1), in: 0, components: [text] }).success,
    ).toBe(true);
    const onVideo = withClip(0, {
      id: TX,
      media: AV,
      start: s(10),
      duration: s(1),
      in: 0,
      components: [text],
    });
    expect(onVideo.success).toBe(false);
    expect(JSON.stringify(onVideo.error?.issues)).toContain("goes on a text clip");
    const media = withClip(1, { id: TX, media: AV, start: 0, duration: s(1), in: 0 });
    expect(JSON.stringify(media.error?.issues)).toContain("only text clips go there");
  });

  it("refuses runs that break the run rules and keys that name no style value", () => {
    const base = { ...componentDefaults("text"), content: "Hello" };
    const check = (component: Record<string, unknown>) => {
      const copy = JSON.parse(JSON.stringify(project())) as {
        sequences: { tracks: { clips: unknown[] }[] }[];
      };
      copy.sequences[0]?.tracks[1]?.clips.push({
        id: TX,
        start: 0,
        duration: s(1),
        in: 0,
        components: [{ ...base, ...component }],
      });
      const result = projectSchema().safeParse(copy);
      return result.success ? "" : JSON.stringify(result.error.issues.map((i) => i.message));
    };
    const bold = { font: { weight: 700 } };
    expect(check({ runs: [{ start: 0, end: 2, style: bold }] })).toBe("");
    expect(check({ runs: [{ start: 0, end: 9, style: bold }] })).toContain("ends past the content");
    expect(check({ runs: [{ start: 2, end: 2, style: bold }] })).toContain("is empty");
    expect(check({ runs: [{ start: 0, end: 2, style: {} }] })).toContain("changes nothing");
    expect(
      check({
        runs: [
          { start: 0, end: 3, style: bold },
          { start: 2, end: 4, style: { size: 10 } },
        ],
      }),
    ).toContain("overlaps");
    expect(
      check({
        runs: [
          { start: 0, end: 2, style: bold },
          { start: 2, end: 4, style: bold },
        ],
      }),
    ).toContain("same style");
    const key = [{ t: 0, v: 50, ease: "linear" }];
    expect(check({ keys: { "style.size": key } })).toBe("");
    expect(check({ keys: { "style.nothing": key } })).toContain("names no style property");
    expect(check({ keys: { "style.align": key } })).toContain("cannot be animated");
    expect(check({ keys: { content: key } })).toContain("not a style property");
  });
});

describe("text.add", () => {
  it("adds a text clip with a transform, snapped to frames, in one undo step", () => {
    const { store, ok, clip, text } = setup();
    const before = saved(store.project);
    ok(
      addText({ start: s(1) + 7, style: { size: 120, font: { weight: 700 } }, position: [0, 0.3] }),
    );
    expect(clip(TX)).toMatchObject({ start: s(1), duration: s(3), in: 0 });
    expect(clip(TX)?.media).toBeUndefined();
    expect(text(TX)?.content).toBe("Hello world");
    expect(text(TX)?.style.size).toBe(120);
    expect(text(TX)?.style.font).toEqual({ family: "Geist", weight: 700, italic: false });
    const transform = clip(TX)?.components.find(
      (c) => (c as { type: string }).type === "transform",
    );
    expect(transform).toMatchObject({ position: [0, 0.3] });
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("keeps the given runs valid", () => {
    const { ok, text } = setup();
    ok(
      addText({
        runs: [
          { start: 6, end: 40, style: { size: 50 } },
          { start: 0, end: 2, style: { case: "upper" } },
          { start: 2, end: 5, style: { case: "upper" } },
        ],
      }),
    );
    expect(text(TX)?.runs).toEqual([
      { start: 0, end: 5, style: { case: "upper" } },
      { start: 6, end: 11, style: { size: 50 } },
    ]);
  });

  it("overwrites or inserts like any clip, and ripples a magnetic text track", () => {
    const { ok, clip } = setup();
    ok(addText());
    ok(addText({ id: TY, start: s(2), duration: s(1) }));
    expect(clip(TX)?.duration).toBe(s(1));
    ok(addText({ id: id("tz"), start: s(1.5), duration: s(1), mode: "insert" }));
    expect(clip(TY)?.start).toBe(s(3));
    ok(addText({ track: T2, id: id("m1"), start: s(10), duration: s(1) }));
    expect(clip(id("m1"))?.start).toBe(0);
  });

  it("goes only on text tracks and trims without a source limit", () => {
    const { ok, fails, clip } = setup();
    expect(fails(addText({ track: V1, start: s(20) }))?.message).toContain("text track");
    ok(addText());
    ok({ type: "clip.trim", payload: { clips: [TX], edge: "start", delta: -s(1) } });
    expect(clip(TX)?.start).toBe(0);
    ok({ type: "clip.trim", payload: { clips: [TX], edge: "end", delta: s(100) } });
    expect(clip(TX)?.duration).toBe(s(104));
  });
});

describe("text.setContent", () => {
  it("keeps the styles of the text that stays", () => {
    const { ok, text } = setup();
    ok(addText({ runs: [{ start: 6, end: 11, style: { font: { weight: 700 } } }] }));
    // "Hello world" → "Hi, wonderful world": the bold word keeps its style.
    ok({ type: "text.setContent", payload: { clip: TX, content: "Hi, wonderful world" } });
    expect(text(TX)?.content).toBe("Hi, wonderful world");
    expect(text(TX)?.runs).toEqual([{ start: 14, end: 19, style: { font: { weight: 700 } } }]);
    // Typing at the end of the bold word continues it.
    ok({
      type: "text.setContent",
      payload: { clip: TX, edit: { start: 19, remove: 0, insert: "!!" } },
    });
    expect(text(TX)?.runs).toEqual([{ start: 14, end: 21, style: { font: { weight: 700 } } }]);
  });

  it("refuses edits outside the text or splitting a character", () => {
    const { ok, fails } = setup();
    ok(addText({ content: "a😀b" }));
    expect(
      fails({
        type: "text.setContent",
        payload: { clip: TX, edit: { start: 2, remove: 0, insert: "x" } },
      })?.message,
    ).toContain("splits");
    expect(
      fails({
        type: "text.setContent",
        payload: { clip: TX, edit: { start: 3, remove: 5, insert: "" } },
      })?.message,
    ).toContain("past the end");
    expect(
      fails({ type: "text.setContent", payload: { clip: CA, content: "x" } })?.message,
    ).toContain("not a text clip");
  });
});

describe("text.setStyle", () => {
  it("styles a range, merging into what is there, and clears overrides", () => {
    const { store, ok, text } = setup();
    ok(addText());
    const before = saved(store.project);
    ok({
      type: "text.setStyle",
      payload: { clips: [TX], range: [0, 5], style: { fill: { color: "#ff0000" } } },
    });
    ok({
      type: "text.setStyle",
      payload: { clips: [TX], range: [3, 8], style: { font: { weight: 700 } } },
    });
    expect(text(TX)?.runs).toEqual([
      { start: 0, end: 3, style: { fill: { color: "#ff0000" } } },
      { start: 3, end: 5, style: { fill: { color: "#ff0000" }, font: { weight: 700 } } },
      { start: 5, end: 8, style: { font: { weight: 700 } } },
    ]);
    ok({ type: "text.setStyle", payload: { clips: [TX], range: [0, 11], clear: ["fill"] } });
    expect(text(TX)?.runs).toEqual([{ start: 3, end: 8, style: { font: { weight: 700 } } }]);
    store.undo();
    store.undo();
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("applies a preset to whole texts in one step, taking over runs' overrides of it", () => {
    const { ok, text } = setup();
    ok(addText({ runs: [{ start: 0, end: 5, style: { fill: { color: "#ff0000" }, size: 40 } }] }));
    ok(addText({ id: TY, start: s(5), duration: s(1) }));
    const preset = TEXT_STYLE_PRESETS.find((p) => p.id === "outline");
    ok({ type: "text.setStyle", payload: { clips: [TX, TY], style: preset?.style } });
    for (const clip of [TX, TY]) {
      expect(text(clip)?.style.strokes).toHaveLength(1);
      expect(text(clip)?.style.font.weight).toBe(700);
    }
    // The run's colour gave way to the preset's fill; its size stays.
    expect(text(TX)?.runs).toEqual([{ start: 0, end: 5, style: { size: 40 } }]);
  });

  it("refuses line settings on a range, and an empty change", () => {
    const { ok, fails } = setup();
    ok(addText());
    expect(
      fails({
        type: "text.setStyle",
        payload: { clips: [TX], range: [0, 2], style: { align: "left" } },
      })?.message,
    ).toContain("whole lines");
    expect(
      fails({ type: "text.setStyle", payload: { clips: [TX], style: {} } })?.message,
    ).toContain("changes nothing");
  });

  it("every preset is a valid style patch", () => {
    for (const preset of TEXT_STYLE_PRESETS) {
      expect(StylePatch.safeParse(preset.style).success, preset.id).toBe(true);
      expect(TextStyle.safeParse({ ...TextStyle.parse({}), ...preset.style }).success).toBe(true);
    }
  });
});

describe("style keyframes", () => {
  it("record mode keys every value a whole-text change sets, one undo step each", () => {
    const { store, ok, fails, text } = setup();
    ok(addText());
    const before = saved(store.project);
    // At 1.5 s on the timeline (0.5 s into the clip): size and colour, neither animated.
    ok({
      type: "text.setStyle",
      payload: {
        clips: [TX],
        style: { size: 120, fill: { color: "#ff0000" }, align: "left" },
        time: s(1.5),
        record: true,
      },
    });
    let keys = text(TX)?.keys as Record<string, Key[]>;
    expect(keys["style.size"]).toEqual([{ t: s(0.5), v: 120, ease: "auto" }]);
    expect(keys["style.fill.color"]?.[0]?.v).toEqual([1, 0, 0]);
    // Alignment cannot animate: set plainly.
    expect(keys["style.align"]).toBeUndefined();
    expect(text(TX)?.style.align).toBe("left");
    // A second change later adds a second key; the first keeps its value.
    ok({
      type: "text.setStyle",
      payload: { clips: [TX], style: { size: 60 }, time: s(3.5), record: true },
    });
    keys = text(TX)?.keys as Record<string, Key[]>;
    expect(keys["style.size"]?.map((k) => [k.t, k.v])).toEqual([
      [s(0.5), 120],
      [s(2.5), 60],
    ]);
    const size = (at: number) => resolveSpans(text(TX) as TextComponent, at)[0]?.style.size;
    expect(size(s(0.5))).toBe(120);
    expect(size(s(2.5))).toBe(60);
    // Without record mode, a value that is not animated is set plainly.
    ok({
      type: "text.setStyle",
      payload: { clips: [TX], style: { letterSpacing: 0.2 }, time: s(2) },
    });
    expect(text(TX)?.keys?.["style.letterSpacing"]).toBeUndefined();
    store.undo();
    store.undo();
    store.undo();
    expect(saved(store.project)).toBe(before);
    // Off the clip, without a time, and on a range: refused.
    expect(
      fails({
        type: "text.setStyle",
        payload: { clips: [TX], style: { size: 50 }, time: s(5), record: true },
      })?.message,
    ).toContain("Recording keys");
    fails({ type: "text.setStyle", payload: { clips: [TX], style: { size: 50 }, record: true } });
    fails({
      type: "text.setStyle",
      payload: { clips: [TX], range: [0, 2], style: { size: 50 }, time: s(2), record: true },
    });
  });

  it("are added by path through the keyframe commands and win over runs", () => {
    const { ok, text } = setup();
    ok(addText({ runs: [{ start: 0, end: 5, style: { size: 40, fill: { color: "#00ff00" } } }] }));
    ok({
      type: "keyframe.add",
      payload: {
        clips: [TX],
        component: "text",
        fields: ["style.size", "style.fill.color"],
        time: s(1),
      },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [TX], component: "text", field: "style.size", value: 200, time: s(3) },
    });
    ok({
      type: "component.setMany",
      payload: {
        clips: [TX],
        component: "text",
        field: "style.fill.color",
        value: [1, 0, 0],
        time: s(3),
      },
    });
    const keys = text(TX)?.keys as Record<string, Key[]>;
    expect(keys["style.size"]?.map((k) => k.v)).toEqual([96, 200]);
    const component = text(TX) as TextComponent;
    const start = resolveSpans(component, 0);
    const end = resolveSpans(component, s(2));
    // Keyed values apply to the whole text, over the run's own size and colour.
    expect(end.map((span) => span.style.size)).toEqual([200, 200]);
    expect(end.map((span) => span.style.fill.color)).toEqual(["#ff0000", "#ff0000"]);
    expect(start.map((span) => span.style.size)).toEqual([96, 96]);
    expect(start[0]?.style.fill.color).toBe("#ffffff");
    const mid = resolveSpans(component, s(1)).map((span) => span.style.size)[0] ?? 0;
    expect(mid).toBeGreaterThan(96);
    expect(mid).toBeLessThan(200);
  });

  it("reach list elements, and a stroke's keys go when the stroke does", () => {
    const { ok, fails, text } = setup();
    ok(addText({ style: { strokes: [{ color: "#000000", width: 4 }] } }));
    ok({
      type: "keyframe.add",
      payload: { clips: [TX], component: "text", fields: ["style.strokes.0.width"], time: s(1) },
    });
    expect(text(TX)?.keys?.["style.strokes.0.width"]).toHaveLength(1);
    expect(
      fails({
        type: "keyframe.add",
        payload: { clips: [TX], component: "text", fields: ["style.strokes.3.width"], time: s(1) },
      })?.message,
    ).toContain("no field");
    // A whole-text change of a keyed value needs a time; with one it edits the key.
    ok({
      type: "keyframe.add",
      payload: { clips: [TX], component: "text", fields: ["style.size"], time: s(1) },
    });
    expect(
      fails({ type: "text.setStyle", payload: { clips: [TX], style: { size: 10 } } })?.message,
    ).toContain("animated");
    ok({ type: "text.setStyle", payload: { clips: [TX], style: { size: 10 }, time: s(1) } });
    expect(text(TX)?.keys?.["style.size"]?.[0]?.v).toBe(10);
    ok({ type: "text.setStyle", payload: { clips: [TX], style: { strokes: [] } } });
    expect(text(TX)?.keys?.["style.strokes.0.width"]).toBeUndefined();
    expect(text(TX)?.keys?.["style.size"]).toHaveLength(1);
  });

  it("move with the clip through splits and trims", () => {
    const { ok, store, text } = setup();
    ok(addText());
    ok({
      type: "keyframe.add",
      payload: { clips: [TX], component: "text", fields: ["style.size"], time: s(3) },
    });
    ok({ type: "clip.split", payload: { clips: [TX], t: s(2) } });
    const right = store.project.sequences[0]?.tracks[1]?.clips[1];
    const rightText = right?.components.find(
      (c) => (c as { type: string }).type === "text",
    ) as TextComponent;
    expect(rightText.keys?.["style.size"]?.map((k) => k.t)).toEqual([s(1)]);
    expect(text(TX)?.keys?.["style.size"]).toHaveLength(1);
  });
});

describe("text.setAnimation", () => {
  it("sets, replaces and clears a slot, one undo step each", () => {
    const { store, ok, animation } = setup();
    ok(addText());
    const before = saved(store.project);
    ok({
      type: "text.setAnimation",
      payload: { clips: [TX], slot: "in", animation: { duration: s(0.5), animators: [FADE] } },
    });
    expect(animation(TX)?.["in"]).toMatchObject({ duration: s(0.5) });
    ok({ type: "text.setAnimation", payload: { clips: [TX], slot: "in", animation: null } });
    expect(animation(TX)).toBeUndefined();
    store.undo();
    store.undo();
    expect(saved(store.project)).toBe(before);
  });

  it("pins a pack item's pack and drops it when nothing uses it", () => {
    const { store, ok, fails } = setup();
    ok(addText());
    const item = { duration: s(1), pack: "someone.titles", item: "rise", version: "1.0.0" };
    expect(
      fails({ type: "text.setAnimation", payload: { clips: [TX], slot: "out", animation: item } })
        ?.message,
    ).toContain("content hash");
    ok({
      type: "text.setAnimation",
      payload: { clips: [TX], slot: "out", animation: item, hash: HASH },
    });
    expect(store.project.packs).toEqual([{ id: "someone.titles", version: "1.0.0", hash: HASH }]);
    ok({ type: "text.setAnimation", payload: { clips: [TX], slot: "out", animation: null } });
    expect(store.project.packs).toEqual([]);
    ok({
      type: "text.setAnimation",
      payload: { clips: [TX], slot: "loop", animation: { ...item, pack: "builtin.text" } },
    });
    expect(store.project.packs).toEqual([]);
  });

  it("a split keeps the in animation on the left half and the out animation on the right", () => {
    const { store, ok, animation } = setup();
    ok(addText());
    for (const slot of ["in", "out"])
      ok({
        type: "text.setAnimation",
        payload: { clips: [TX], slot, animation: { duration: s(0.5), animators: [FADE] } },
      });
    ok({ type: "clip.split", payload: { clips: [TX], t: s(2) } });
    const right = store.project.sequences[0]?.tracks[1]?.clips[1];
    expect(Object.keys(animation(TX) ?? {}).sort()).toEqual(["in", "type"]);
    const rightAnimation = right?.components.find(
      (c) => (c as { type: string }).type === "textAnimation",
    ) as Record<string, unknown>;
    expect(Object.keys(rightAnimation).sort()).toEqual(["out", "type"]);
  });
});

describe("evaluation", () => {
  it("lowers text tracks into text layers with everything the renderer needs", () => {
    const { store, ok } = setup();
    ok(addText({ runs: [{ start: 0, end: 5, style: { font: { weight: 700 } } }] }));
    ok({
      type: "text.setAnimation",
      payload: { clips: [TX], slot: "in", animation: { duration: s(1), animators: [FADE] } },
    });
    const graph = evaluateSequence(store.project, SEQ);
    expect(graph.layers.map((l) => l.kind)).toEqual(["video", "text", "text"]);
    const frame = frameAt(graph, s(1.5));
    const layer = frame.layers.find((l) => l.clip === TX);
    expect(layer?.media).toBe("");
    expect(frame.sources).toEqual([AV]);
    expect(layer?.clipTime).toBe(s(0.5));
    expect(layer?.text).toMatchObject({
      content: "Hello world",
      align: "center",
      lineSpacing: 1.2,
      boxMode: "auto",
      unit: 1,
    });
    expect(layer?.text?.spans.map((x) => [x.start, x.end, x.style.font.weight])).toEqual([
      [0, 5, 700],
      [5, 11, 400],
    ]);
    expect(layer?.text?.animations).toEqual([{ slot: "in", progress: 0.5, animators: [FADE] }]);
  });

  it("hashes what the text shows: content, style, animation time", () => {
    const { store, ok } = setup();
    ok(addText());
    // Without the video under it, only the text decides the picture.
    ok({ type: "clip.delete", payload: { clips: [CA] } });
    const hashAt = (t: number) => frameAt(evaluateSequence(store.project, SEQ), t).hash;
    const still = [hashAt(s(1.5)), hashAt(s(2.5))];
    expect(still[0]).toBe(still[1]);
    const graphBefore = graphHash(evaluateSequence(store.project, SEQ));
    ok({ type: "text.setContent", payload: { clip: TX, content: "Hello there" } });
    expect(hashAt(s(1.5))).not.toBe(still[0]);
    expect(graphHash(evaluateSequence(store.project, SEQ))).not.toBe(graphBefore);
    ok({
      type: "text.setAnimation",
      payload: { clips: [TX], slot: "in", animation: { duration: s(1), animators: [FADE] } },
    });
    expect(hashAt(s(1.2))).not.toBe(hashAt(s(1.4)));
    expect(hashAt(s(2.2))).toBe(hashAt(s(2.4)));
    ok({ type: "text.setStyle", payload: { clips: [TX], range: [0, 1], style: { size: 12 } } });
    expect(hashAt(s(2.2))).not.toBe(still[0]);
  });

  it("leaves out hidden text tracks and disabled text clips", () => {
    const { store, ok } = setup();
    ok(addText());
    ok({ type: "track.set", payload: { tracks: [T1], hidden: true } });
    const graph = evaluateSequence(store.project, SEQ);
    expect(graph.layers.map((l) => l.track)).toEqual([V1, T2]);
    ok({ type: "track.set", payload: { tracks: [T1], hidden: false } });
    ok({
      type: "component.set",
      payload: { clip: TX, component: "transform", field: "opacity", value: 0.5 },
    });
    expect(
      frameAt(evaluateSequence(store.project, SEQ), s(2) + FRAME).layers[1]?.transform.opacity,
    ).toBe(0.5);
  });
});
