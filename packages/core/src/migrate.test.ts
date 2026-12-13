import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "./caption-style";
import "./captions";
import { createId } from "./ids";
import {
  migrate,
  parseProject,
  serialiseProject,
  upgrade1to2,
  upgrade2to3,
  upgrade3to4,
  upgrade6to7,
  upgrade7to8,
  upgrade8to9,
  upgrade9to10,
  upgrade10to11,
  upgrade11to12,
  upgrade12to13,
  upgrade13to14,
  upgrade14to15,
  upgrade15to16,
  upgrade16to17,
  upgrade17to18,
  upgrade27to28,
  upgrade28to29,
  upgrade29to30,
  upgrade30to31,
  upgrade31to32,
  upgrade32to33,
  upgrade33to34,
  upgrade34to35,
  upgrade35to36,
  upgrade36to37,
  upgradedMaskId,
  upgrade18to19,
  upgrade19to20,
  upgrade20to21,
  upgrade21to22,
  upgrade22to23,
  type MigrateResult,
} from "./migrate";
import { newProject } from "./new-project";
import { CURRENT_VERSION } from "./schema";

const fixture = readFileSync(
  join(import.meta.dirname, "..", "fixtures", "holiday-edit.project.json"),
  "utf8",
);

function problems(result: MigrateResult) {
  if (result.ok || result.reason !== "invalid")
    throw new Error(`expected invalid, got ${JSON.stringify(result)}`);
  return result.problems;
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The fixture, parsed, with `edit` applied to the value at `path` ("a.0.b"). */
function changed(
  path: string,
  edit: (parent: Json[] | Record<string, Json>, key: string) => void,
): unknown {
  const document = JSON.parse(fixture) as Json;
  const keys = path.split(".");
  const last = keys.pop() as string;
  let node = document;
  for (const key of keys) node = (node as Record<string, Json>)[key] as Json;
  edit(node as Record<string, Json>, last);
  return document;
}
const setTo = (value: Json) => (parent: Json[] | Record<string, Json>, key: string) => {
  (parent as Record<string, Json>)[key] = value;
};
describe("fixture project", () => {
  it("round-trips through parse and serialise byte for byte", () => {
    const result = parseProject(fixture);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(serialiseProject(result.project)).toBe(fixture);
  });

  it("keeps every time an exact integer", () => {
    const result = parseProject(fixture);
    if (!result.ok) throw new Error("fixture invalid");
    const clip = result.project.sequences[0]?.tracks[0]?.clips[0];
    expect(clip?.duration).toBe(2_116_800_000); // 3 s
    expect(Number.isInteger(clip?.in)).toBe(true);
  });
});

describe("upgrades", () => {
  const v1 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v1.project.json"),
    "utf8",
  );

  const v2 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v2.project.json"),
    "utf8",
  );

  const v3 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v3.project.json"),
    "utf8",
  );

  const v4 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v4.project.json"),
    "utf8",
  );

  const v5 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v5.project.json"),
    "utf8",
  );

  const v6 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v6.project.json"),
    "utf8",
  );

  const v7 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v7.project.json"),
    "utf8",
  );

  const v8 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v8.project.json"),
    "utf8",
  );

  const v9 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v9.project.json"),
    "utf8",
  );

  const v10 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v10.project.json"),
    "utf8",
  );

  const v11 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v11.project.json"),
    "utf8",
  );

  const v12 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v12.project.json"),
    "utf8",
  );

  const v13 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v13.project.json"),
    "utf8",
  );

  const v14 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v14.project.json"),
    "utf8",
  );

  const v15 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v15.project.json"),
    "utf8",
  );

  const v16 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v16.project.json"),
    "utf8",
  );

  const v17 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v17.project.json"),
    "utf8",
  );

  const v36 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v36.project.json"),
    "utf8",
  );
  const v35 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v35.project.json"),
    "utf8",
  );
  const v34 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v34.project.json"),
    "utf8",
  );
  const v33 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v33.project.json"),
    "utf8",
  );
  const v32 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v32.project.json"),
    "utf8",
  );
  const v31 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v31.project.json"),
    "utf8",
  );
  const v30 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v30.project.json"),
    "utf8",
  );
  const v29 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v29.project.json"),
    "utf8",
  );
  const v28 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v28.project.json"),
    "utf8",
  );
  const v27 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v27.project.json"),
    "utf8",
  );
  const v26 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v26.project.json"),
    "utf8",
  );
  const v25 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v25.project.json"),
    "utf8",
  );
  const v24 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v24.project.json"),
    "utf8",
  );
  const v23 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v23.project.json"),
    "utf8",
  );
  const v22 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v22.project.json"),
    "utf8",
  );
  const v21 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v21.project.json"),
    "utf8",
  );
  const v20 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v20.project.json"),
    "utf8",
  );
  const v19 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v19.project.json"),
    "utf8",
  );
  const v18 = readFileSync(
    join(import.meta.dirname, "..", "fixtures", "holiday-edit.v18.project.json"),
    "utf8",
  );

  it("upgrade version 1 to 31 projects to exactly the current fixture", () => {
    for (const old of [
      v1,
      v2,
      v3,
      v4,
      v5,
      v6,
      v7,
      v8,
      v9,
      v10,
      v11,
      v12,
      v13,
      v14,
      v15,
      v16,
      v17,
      v18,
      v19,
      v20,
      v21,
      v22,
      v23,
      v24,
      v25,
      v26,
      v27,
      v28,
      v29,
      v30,
      v31,
      v32,
      v33,
      v34,
      v35,
      v36,
    ]) {
      const result = parseProject(old);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(serialiseProject(result.project)).toBe(fixture);
    }
  });

  it("27 → 28 names each mask from its clip and makes it `add`, without touching the input", () => {
    const document = {
      sequences: [
        {
          tracks: [
            {
              clips: [
                {
                  id: "0000000000000001",
                  components: [
                    { type: "transform" },
                    { type: "mask", shape: "ellipse" },
                    { type: "mask", shape: "rectangle", id: "0000000000000009", mode: "subtract" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const before = JSON.stringify(document);
    const next = upgrade27to28(document) as typeof document;
    const components = next.sequences[0]?.tracks[0]?.clips[0]?.components;
    expect(components?.[1]).toEqual({
      type: "mask",
      shape: "ellipse",
      id: upgradedMaskId("0000000000000001", 0),
      mode: "add",
    });
    expect(components?.[2]).toEqual({
      type: "mask",
      shape: "rectangle",
      id: "0000000000000009",
      mode: "subtract",
    });
    expect(JSON.stringify(document)).toBe(before);
  });

  it("28 → 29 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v28) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade28to29(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("36 → 37 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v36) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade36to37(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("35 → 36 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v35) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade35to36(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("34 → 35 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v34) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade34to35(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("33 → 34 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v33) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade33to34(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("32 → 33 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v32) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade32to33(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("31 → 32 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v31) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade31to32(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("30 → 31 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v30) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade30to31(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("29 → 30 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v29) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade29to30(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("15 → 16 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v15) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade15to16(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("17 → 18 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v17) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade17to18(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("18 → 19 changes nothing stored, without touching the input; old key lists hold", () => {
    const document = JSON.parse(v18) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade18to19(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
    // No key list of version 18 carries a behaviour: every one still holds its end values.
    expect(before).not.toMatch(/"(before|after)":/);
  });

  it("19 → 20 gives every sequence an empty list of guides, without touching the input", () => {
    const document = JSON.parse(v19) as { sequences: Record<string, unknown>[] };
    const before = JSON.stringify(document);
    const upgraded = upgrade19to20(document) as { sequences: Record<string, unknown>[] };
    expect(upgraded.sequences.map((s) => s["guides"])).toEqual(document.sequences.map(() => []));
    expect(JSON.stringify(document)).toBe(before);
    // Nothing else changes.
    for (const s of upgraded.sequences) delete s["guides"];
    expect(upgraded.sequences).toEqual(document.sequences);
  });

  it("20 → 21 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v20) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade20to21(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
    // No clip of version 20 holds curves, HSL bands or colour wheels.
    expect(before).not.toMatch(/"type": "(curves|hsl|wheels)"/);
  });

  it("21 → 22 and 22 → 23 change nothing stored, without touching the input", () => {
    const document = JSON.parse(v21) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade21to22(document)).toEqual(document);
    expect(upgrade22to23(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
    // No transform of version 21 is keyed per axis, follows a curved path or turns with it.
    expect(before).not.toMatch(/"(separated|pathIn|pathOut|autoOrient)":/);
  });

  it("a version 17 mask upgrades with no stroke, no shadow and its shape unchanged", () => {
    const document = JSON.parse(v17) as {
      sequences: { tracks: { kind: string; clips: { components: unknown[] }[] }[] }[];
    };
    const clip = document.sequences[0]?.tracks.find((t) => t.kind === "video")?.clips[0];
    if (!clip) throw new Error("fixture has no video clip");
    clip.components.push({ type: "mask", shape: "ellipse", feather: 0.1 });
    const result = migrate(document);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const mask = result.project.sequences[0]?.tracks
      .find((t) => t.kind === "video")
      ?.clips[0]?.components.find((c) => (c as { type: string }).type === "mask");
    expect(mask).toMatchObject({
      shape: "ellipse",
      feather: 0.1,
      strokeWidth: 0,
      shadowOpacity: 0,
      points: 5,
      text: "TEXT",
    });
  });

  it("an image background keeps its picture's file, and other files are refused", () => {
    const document = JSON.parse(fixture) as { sequences: { background: unknown }[] };
    const sequence = document.sequences[0];
    if (!sequence) throw new Error("fixture has no sequence");
    sequence.background = {
      kind: "image",
      color: "#000000",
      blur: 0.5,
      image: { file: "images/abc.png", name: "Sky.png" },
    };
    const result = migrate(document);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.project.sequences[0]?.background.image?.file).toBe("images/abc.png");
    sequence.background = {
      kind: "image",
      color: "#000000",
      blur: 0.5,
      image: { file: "../secret.png", name: "x" },
    };
    expect(problems(migrate(document))[0]?.path).toContain("background.image.file");
  });

  it("16 → 17 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v16) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade16to17(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("a version 15 caption clip upgrades and draws in the default caption style", () => {
    const document = JSON.parse(v15) as {
      sequences: { id: string; tracks: Record<string, unknown>[] }[];
    };
    const sequence = document.sequences[0];
    if (!sequence) throw new Error("fixture has no sequence");
    sequence.tracks.push({
      id: "cap0000000000000",
      kind: "text",
      captions: true,
      clips: [
        {
          id: "capc000000000000",
          start: 0,
          duration: 705_600_000,
          in: 0,
          speed: 1,
          enabled: true,
          components: [
            {
              type: "captions",
              words: [{ start: 0, end: 352_800_000, text: "Hello" }],
            },
          ],
        },
      ],
    });
    const result = parseProject(JSON.stringify(document));
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.project.version).toBe(CURRENT_VERSION);
    const clip = result.project.sequences[0]?.tracks.at(-1)?.clips[0];
    expect(clip?.components.some((c) => (c as { type: string }).type === "captionStyle")).toBe(
      false,
    );
  });

  it("14 → 15 adds an empty fonts list, without touching the input", () => {
    const document = JSON.parse(v14) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const upgraded = upgrade14to15(document);
    expect(upgraded).toEqual({ ...document, fonts: [] });
    expect(JSON.stringify(document)).toBe(before);
    // A document that already lists fonts keeps them.
    const withFonts = { ...document, fonts: [{ id: "x" }] };
    expect(upgrade14to15(withFonts)).toEqual(withFonts);
  });

  it("13 → 14 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v13) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade13to14(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("12 → 13 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v12) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade12to13(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("11 → 12 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v11) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade11to12(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("10 → 11 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v10) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade10to11(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("9 → 10 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v9) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade9to10(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("8 → 9 changes nothing stored, without touching the input", () => {
    const document = JSON.parse(v8) as Record<string, unknown>;
    const before = JSON.stringify(document);
    expect(upgrade8to9(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("7 → 8 gives markers a note and a known colour, without touching the input", () => {
    const document = JSON.parse(v7) as {
      sequences: { markers: Record<string, unknown>[] }[];
    };
    document.sequences[0]?.markers.push({
      id: "k9a1b2c3d4e5f6g7",
      t: 0,
      name: "",
      color: "#ff0000",
    });
    const before = JSON.stringify(document);
    const upgraded = upgrade7to8(document) as typeof document;
    expect(upgraded.sequences[0]?.markers[0]).toMatchObject({ color: "accent", note: "" });
    expect(upgraded.sequences[0]?.markers[1]).toMatchObject({ color: "accent", note: "" });
    expect(upgraded.sequences[1]?.markers).toEqual([]);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("round-trips the version 8 additions: labels, marker notes and in and out marks", () => {
    const document = JSON.parse(fixture) as {
      sequences: {
        range?: unknown;
        markers: Record<string, unknown>[];
        tracks: { clips: Record<string, unknown>[] }[];
      }[];
    };
    const sequence = document.sequences[0];
    const clip = sequence?.tracks[0]?.clips[0];
    if (!sequence || !clip) throw new Error("fixture has no clip");
    // Field order: the label comes after `enabled`.
    const ordered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(clip)) {
      ordered[key] = value;
      if (key === "enabled") ordered["label"] = "teal";
    }
    sequence.tracks[0]?.clips.splice(0, 1, ordered);
    sequence.markers[0] = { ...sequence.markers[0], color: "pink", note: "Cut on the snare" };
    sequence.range = { in: 705_600_000, out: 2_116_800_000 };
    const text = `${JSON.stringify(document, null, 2)}
`;
    const result = parseProject(text);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(serialiseProject(result.project)).toBe(text);
    const bad = JSON.parse(text) as typeof document;
    (bad.sequences[0] as { range: unknown }).range = { in: 10, out: 5 };
    expect(problems(migrate(bad))[0]?.path).toBe("sequences[0].range");
    const badLabel = JSON.parse(text) as typeof document;
    (badLabel.sequences[0]?.tracks[0]?.clips[0] as Record<string, unknown>)["label"] = "beige";
    expect(problems(migrate(badLabel))[0]?.path).toBe("sequences[0].tracks[0].clips[0].label");
  });

  it("2 → 3 adds the transform's fit and the sequence background, without touching the input", () => {
    const document = JSON.parse(v2) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const upgraded = upgrade2to3(document) as {
      sequences: {
        background: unknown;
        tracks: { clips: { components: Record<string, unknown>[] }[] }[];
      }[];
    };
    expect(upgraded.sequences[0]?.background).toEqual({
      kind: "color",
      color: "#000000",
      blur: 0.5,
    });
    expect(upgraded.sequences[0]?.tracks[0]?.clips[0]?.components[0]?.["fit"]).toBe("fit");
    expect(JSON.stringify(document)).toBe(before);
  });

  it("6 → 7 changes nothing stored (masks and keys are new), without touching the input", () => {
    const document = JSON.parse(v6) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const upgraded = upgrade6to7(document);
    expect(upgraded).not.toBe(document);
    expect(JSON.stringify(upgraded)).toBe(before);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("3 → 4 adds track solo and media audio streams, without touching the input", () => {
    const document = JSON.parse(v3) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const upgraded = upgrade3to4(document) as {
      media: { audio?: { streams?: number } }[];
      sequences: { tracks: { solo?: boolean }[] }[];
    };
    expect(upgraded.media[0]?.audio?.streams).toBe(1);
    expect(upgraded.media[1]?.audio).toBeUndefined();
    expect(upgraded.sequences[0]?.tracks.every((t) => t.solo === false)).toBe(true);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("round-trips the version 5 speed component and refuses a bad curve", () => {
    const document = JSON.parse(fixture) as {
      sequences: {
        tracks: { clips: { speed: number; components: Record<string, unknown>[] }[] }[];
      }[];
    };
    const clip = document.sequences[0]?.tracks[0]?.clips[0];
    if (!clip) throw new Error("fixture has no clip");
    clip.speed = 0.8;
    clip.components.push({
      type: "speed",
      keepPitch: false,
      curve: [
        { x: 0, v: 2 },
        { x: 0.5, v: 0.25 },
        { x: 1, v: 1 },
      ],
    });
    const text = `${JSON.stringify(document, null, 2)}
`;
    const result = parseProject(text);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(serialiseProject(result.project)).toBe(text);
    const bad = JSON.parse(text) as typeof document;
    const speed = bad.sequences[0]?.tracks[0]?.clips[0]?.components.at(-1);
    if (!speed) throw new Error("no component");
    speed["curve"] = [
      { x: 0, v: 2 },
      { x: 0.5, v: 20 },
      { x: 1, v: 1 },
    ];
    expect(problems(migrate(bad))[0]?.message).toMatch(/speeds must be/);
  });

  it("round-trips the version 3 additions: blend, crop, fill, a background and a freeze frame", () => {
    const document = JSON.parse(fixture) as {
      sequences: {
        background: unknown;
        tracks: { clips: { speed: number; components: Record<string, unknown>[] }[] }[];
      }[];
    };
    const sequence = document.sequences[0];
    const clip = sequence?.tracks[0]?.clips[0];
    if (!sequence || !clip) throw new Error("fixture has no clip");
    sequence.background = { kind: "blur", color: "#1a2b3c", blur: 0.8 };
    clip.speed = 0;
    (clip.components[0] as Record<string, unknown>)["fit"] = "fill";
    clip.components.push(
      { type: "blend", mode: "softLight" },
      { type: "crop", left: 0.1, top: 0, right: 0.2, bottom: 0.05 },
    );
    const text = `${JSON.stringify(document, null, 2)}
`;
    const result = parseProject(text);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(serialiseProject(result.project)).toBe(text);
    const bad = JSON.parse(text) as typeof document;
    (bad.sequences[0] as { background: unknown }).background = { kind: "color", color: "red" };
    expect(problems(migrate(bad))[0]?.path).toBe("sequences[0].background.color");
  });

  it("1 → 2 makes the transform's scale and its keyframes per axis, without touching the input", () => {
    const document = JSON.parse(v1) as Record<string, unknown>;
    const before = JSON.stringify(document);
    const clip = (d: Record<string, unknown>) =>
      (d as { sequences: { tracks: { clips: { components: Record<string, unknown>[] }[] }[] }[] })
        .sequences[0]?.tracks[0]?.clips[0]?.components[0] ?? {};
    const transform = clip(document);
    const ownKeys = transform["keys"] as Record<string, unknown>;
    transform["keys"] = { ...ownKeys, scale: [{ t: 0, v: 2, ease: "auto" }] };
    const withScaleKeys = JSON.stringify(document);
    const upgraded = upgrade1to2(document);
    expect(clip(upgraded)["scale"]).toEqual([1.1, 1.1]);
    expect((clip(upgraded)["keys"] as { scale: { v: unknown }[] }).scale[0]?.v).toEqual([2, 2]);
    // Other keys survive, and the input is untouched.
    expect((clip(upgraded)["keys"] as Record<string, unknown>)["position"]).toEqual(
      ownKeys["position"],
    );
    expect(JSON.stringify(document)).toBe(withScaleKeys);
    transform["keys"] = ownKeys;
    expect(JSON.stringify(document)).toBe(before);
  });
});

describe("defaults", () => {
  it("fills every default, and the result then round-trips", () => {
    const minimal = {
      format: "renderly",
      version: 1,
      id: createId(),
      name: "New project",
      revision: 0,
      sequences: [{ id: createId(), name: "Main", width: 1920, height: 1080, fps: [25, 1] }],
    };
    const result = migrate(minimal);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.project.packs).toEqual([]);
    expect(result.project.media).toEqual([]);
    expect(result.project.sequences[0]?.sampleRate).toBe(48_000);
    expect(result.project.sequences[0]?.tracks).toEqual([]);
    const text = serialiseProject(result.project);
    const again = parseProject(text);
    expect(again.ok && serialiseProject(again.project)).toBe(text);
  });
});

describe("invalid documents fail with a path and a reason", () => {
  it("refuses anything that is not a Renderly project", () => {
    expect(problems(migrate([]))[0]).toEqual({ path: "", message: "must be a JSON object" });
    expect(problems(migrate({ format: "other" }))[0]?.path).toBe("format");
    expect(problems(parseProject("{ nope"))[0]?.message).toMatch(/^is not valid JSON/);
  });

  it("refuses a project from a newer version instead of half-loading it", () => {
    expect(migrate(changed("version", setTo(CURRENT_VERSION + 1)))).toEqual({
      ok: false,
      reason: "newer",
      version: CURRENT_VERSION + 1,
    });
  });

  const clip0 = "sequences.0.tracks.0.clips.0";
  it.each([
    [
      "a fractional time",
      changed(`${clip0}.start`, setTo(1.5)),
      "sequences[0].tracks[0].clips[0].start",
    ],
    [
      "a zero duration",
      changed(`${clip0}.duration`, setTo(0)),
      "sequences[0].tracks[0].clips[0].duration",
    ],
    ["an unsupported frame rate", changed("sequences.0.fps", setTo([29, 1])), "sequences[0].fps"],
    [
      "an unknown field",
      changed("sequences.0.tracks.0.colour", setTo("red")),
      "sequences[0].tracks[0]",
    ],
    [
      "an unknown component type",
      changed("sequences.0.tracks.0.clips.1.components.0", setTo({ type: "sparkles" })),
      "sequences[0].tracks[0].clips[1].components[0].type",
    ],
    [
      "a bad keyframe",
      changed(`${clip0}.components.0.keys.position.0.ease`, setTo("bouncy")),
      "sequences[0].tracks[0].clips[0].components[0].keys.position[0].ease",
    ],
    [
      "a dangling media reference",
      changed(`${clip0}.media`, setTo("zzzzzzzzzzzzzzzz")),
      "sequences[0].tracks[0].clips[0].media",
    ],
    [
      "a duplicate id",
      changed("sequences.0.tracks.1", (tracks, key) => {
        const list = tracks as Record<string, Json>;
        (list[key] as Record<string, Json>)["id"] = (list["0"] as Record<string, Json>)[
          "id"
        ] as Json;
      }),
      "sequences[0].tracks[1].id",
    ],
    [
      "a clip with two sources",
      changed(`${clip0}.sequence`, setTo("s1h2j3k4m5n6p7q8")),
      "sequences[0].tracks[0].clips[0]",
    ],
    ["a malformed id", changed("media.0.id", setTo("Not An Id")), "media[0].id"],
  ] as const)("%s", (_name, document, path) => {
    const found = problems(migrate(document));
    const match = found.find((p) => p.path === path);
    expect(match, JSON.stringify(found)).toBeDefined();
    expect(match?.message.length).toBeGreaterThan(0);
  });
});

describe("newProject", () => {
  it("makes a valid empty project that round-trips", () => {
    const project = newProject("Fresh");
    expect(project).toMatchObject({ name: "Fresh", revision: 0, media: [], packs: [] });
    expect(project.sequences).toHaveLength(1);
    expect(project.sequences[0]).toMatchObject({
      width: 1920,
      height: 1080,
      fps: [30, 1],
      tracks: [],
    });
    const again = parseProject(serialiseProject(project));
    expect(again.ok && again.project).toEqual(project);
  });
});
