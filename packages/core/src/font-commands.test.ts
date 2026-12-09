import { describe, expect, it } from "vitest";
import "./font-commands";
import "./text-commands";
import "./timeline-commands";
import "./basic-commands";
import "./keyframe-commands";
import "./caption-commands";
import { fontsInUse, fontsWithoutFace, textFontsInUse } from "./font-commands";
import type { Command } from "./commands";
import { newProject } from "./new-project";
import { projectSchema, type ProjectFont } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const hash = (digit: string) => `sha256-${digit.repeat(64)}`;

const roboto: ProjectFont = {
  id: id("fa"),
  family: "Roboto",
  source: "google",
  weight: 400,
  italic: false,
  axes: { wght: [100, 900], wdth: [75, 100] },
  category: "Sans Serif",
  files: [
    {
      subset: "latin",
      unicodeRange: "U+0000-00FF",
      file: `fonts/${id("fa")}.latin.ttf`,
      hash: hash("a"),
    },
  ],
};
const local: ProjectFont = {
  id: id("fc"),
  family: "My Hand",
  source: "local",
  weight: 400,
  italic: true,
  files: [{ subset: "all", file: `fonts/${id("fc")}.otf`, hash: hash("b") }],
};

function setup() {
  const store = new ProjectStore(newProject("Fonts"));
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(result.error.message);
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    return result.ok ? null : result.error;
  };
  return { store, ok, fails };
}

describe("font commands", () => {
  it("add faces, one undo step each, and refuse a repeated id or style", () => {
    const { store, ok, fails } = setup();
    ok({ type: "font.add", payload: roboto });
    ok({ type: "font.add", payload: local });
    expect(store.project.fonts).toEqual([roboto, local]);
    expect(fails({ type: "font.add", payload: roboto })?.code).toBe("rejected");
    // The same style under another id (and another case) is refused too.
    expect(
      fails({ type: "font.add", payload: { ...roboto, id: id("fx"), family: "ROBOTO" } })?.code,
    ).toBe("rejected");
    // Another weight of the same family is a face of its own.
    ok({
      type: "font.add",
      payload: {
        ...roboto,
        id: id("fb"),
        weight: 700,
        axes: undefined,
        files: [{ subset: "latin", file: `fonts/${id("fb")}.latin.ttf`, hash: hash("c") }],
      },
    });
    store.undo();
    store.undo();
    expect(store.project.fonts).toEqual([roboto]);
  });

  it("refuse faces the schema does not allow", () => {
    const { fails } = setup();
    const bad = (payload: unknown) => fails({ type: "font.add", payload } as Command)?.code;
    expect(bad({ ...roboto, files: [] })).toBe("invalid-payload");
    expect(bad({ ...roboto, weight: 0 })).toBe("invalid-payload");
    expect(bad({ ...roboto, files: [{ ...roboto.files[0], file: "media/x.ttf" }] })).toBe(
      "invalid-payload",
    );
    expect(bad({ ...roboto, files: [{ ...roboto.files[0], hash: "md5-1" }] })).toBe(
      "invalid-payload",
    );
    expect(bad({ ...roboto, axes: { weight: [1, 2] } })).toBe("invalid-payload");
  });

  it("add the files of new scripts to a face, refusing a subset it has", () => {
    const { store, ok, fails } = setup();
    ok({ type: "font.add", payload: roboto });
    const cyrillic = {
      subset: "cyrillic",
      unicodeRange: "U+0400-045F",
      file: `fonts/${id("fa")}.cyrillic.ttf`,
      hash: hash("d"),
    };
    ok({ type: "font.addFiles", payload: { id: roboto.id, files: [cyrillic] } });
    expect(store.project.fonts[0]?.files.map((f) => f.subset)).toEqual(["latin", "cyrillic"]);
    expect(
      fails({ type: "font.addFiles", payload: { id: roboto.id, files: [cyrillic] } })?.code,
    ).toBe("rejected");
    expect(
      fails({ type: "font.addFiles", payload: { id: id("fd"), files: [cyrillic] } })?.code,
    ).toBe("not-found");
    store.undo();
    expect(store.project.fonts[0]?.files).toHaveLength(1);
  });

  it("remove faces, and undo brings them back", () => {
    const { store, ok, fails } = setup();
    ok({ type: "font.add", payload: roboto });
    ok({ type: "font.add", payload: local });
    expect(fails({ type: "font.remove", payload: { ids: [id("fd")] } })?.code).toBe("not-found");
    ok({ type: "font.remove", payload: { ids: [roboto.id] } });
    expect(store.project.fonts).toEqual([local]);
    store.undo();
    expect(store.project.fonts).toEqual([roboto, local]);
  });

  it("the project refuses repeated files and ids shared with other things", () => {
    const project = newProject("Fonts");
    const parse = (fonts: unknown) => projectSchema().safeParse({ ...project, fonts }).success;
    expect(parse([roboto, local])).toBe(true);
    expect(parse([roboto, { ...local, id: roboto.id }])).toBe(false);
    expect(parse([roboto, { ...local, files: roboto.files }])).toBe(false);
    expect(
      parse([{ ...roboto, files: [...roboto.files, { ...roboto.files[0], file: "fonts/b.ttf" }] }]),
    ).toBe(false);
    expect(parse([{ ...local, id: project.sequences[0]?.id }])).toBe(false);
  });
  it("fontsInUse: the faces serving text clips' fonts, runs and keyed weights included", () => {
    const { store, ok, fails } = setup();
    const regular: ProjectFont = { ...roboto, id: id("fb"), axes: undefined, weight: 400 };
    const bold: ProjectFont = {
      ...regular,
      id: id("fe"),
      weight: 700,
      files: [{ subset: "latin", file: `fonts/${id("fe")}.latin.ttf`, hash: hash("e") }],
    };
    const lato: ProjectFont = {
      ...regular,
      id: id("ff"),
      family: "Lato",
      files: [{ subset: "latin", file: `fonts/${id("ff")}.latin.ttf`, hash: hash("f") }],
    };
    for (const face of [regular, bold, local, lato]) ok({ type: "font.add", payload: face });
    const sequence = store.project.sequences[0]?.id ?? "";
    ok({ type: "track.add", payload: { sequence, id: id("tt"), kind: "text" } });
    expect(fontsInUse(store.project).size).toBe(0);
    ok({
      type: "text.add",
      payload: {
        track: id("tt"),
        id: id("tc"),
        start: 0,
        duration: 705_600_000,
        content: "Hello there",
        style: { font: { family: "roboto", weight: 600 } },
        runs: [{ start: 6, end: 11, style: { font: { family: "My Hand", italic: true } } }],
      },
    });
    // 600 is served by the nearest heavier face (700); the run by the italic local face.
    expect(textFontsInUse(store.project)).toEqual([
      { family: "roboto", weight: 600, italic: false },
      { family: "My Hand", weight: 600, italic: true },
    ]);
    expect([...fontsInUse(store.project)].sort()).toEqual([bold.id, local.id].sort());
    expect(fails({ type: "font.remove", payload: { ids: [bold.id] } })?.code).toBe("rejected");
    ok({ type: "font.remove", payload: { ids: [regular.id, lato.id] } });
    // A keyed weight asks for the faces of its keys too.
    ok({
      type: "font.add",
      payload: regular,
    });
    ok({
      type: "keyframe.add",
      payload: { clips: [id("tc")], component: "text", fields: ["style.font.weight"], time: 0 },
    });
    ok({
      type: "component.setMany",
      payload: {
        clips: [id("tc")],
        component: "text",
        field: "style.font.weight",
        value: 400,
        time: 0,
      },
    });
    expect(fontsInUse(store.project).has(regular.id)).toBe(true);
    // A family the project lacks is a font without a face.
    ok({
      type: "text.setStyle",
      payload: { clips: [id("tc")], style: { font: { family: "Oswald" } } },
    });
    expect(fontsWithoutFace(store.project).map((f) => f.family)).toContain("Oswald");
  });

  it("counts a text mask's font as in use (version 18)", () => {
    const { store, ok, fails } = setup();
    ok({ type: "font.add", payload: roboto });
    const sequence = store.project.sequences[0]?.id ?? "";
    ok({ type: "track.add", payload: { sequence, id: id("tt"), kind: "text" } });
    ok({
      type: "text.add",
      payload: { track: id("tt"), id: id("tc"), start: 0, duration: 705_600_000, content: "Hi" },
    });
    const set = (field: string, value: unknown) =>
      ok({
        type: "component.setMany",
        payload: { clips: [id("tc")], component: "mask", field, value },
      });
    set("fontFamily", "Roboto");
    set("fontWeight", 400);
    // Only a text mask writes words.
    expect(textFontsInUse(store.project)).not.toContainEqual({
      family: "Roboto",
      weight: 400,
      italic: false,
    });
    set("shape", "text");
    expect(textFontsInUse(store.project)).toContainEqual({
      family: "Roboto",
      weight: 400,
      italic: false,
    });
    expect(fontsInUse(store.project).has(roboto.id)).toBe(true);
    expect(fails({ type: "font.remove", payload: { ids: [roboto.id] } })?.code).toBe("rejected");
  });

  it("counts a caption's own font as in use, so its face cannot be removed", () => {
    const { store, ok, fails } = setup();
    ok({ type: "font.add", payload: roboto });
    const sequence = store.project.sequences[0]?.id ?? "";
    ok({ type: "captions.addTrack", payload: { sequence, id: id("tc") } });
    ok({
      type: "captions.add",
      payload: {
        track: id("tc"),
        id: id("cc"),
        start: 0,
        duration: 705_600_000,
        words: [{ start: 0, end: 352_800_000, text: "Hello" }],
      },
    });
    expect(fontsInUse(store.project).size).toBe(0);
    ok({
      type: "captions.setLook",
      payload: { clips: [id("cc")], style: { font: { family: "Roboto", weight: 600 } } },
    });
    expect(textFontsInUse(store.project)).toEqual([
      { family: "Roboto", weight: 600, italic: false },
    ]);
    expect(fontsInUse(store.project)).toEqual(new Set([roboto.id]));
    expect(fails({ type: "font.remove", payload: { ids: [roboto.id] } })?.message).toBe(
      "The font is used by text",
    );
  });
});
