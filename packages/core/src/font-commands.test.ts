import { describe, expect, it } from "vitest";
import "./font-commands";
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
});
