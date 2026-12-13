import type { Clip, Project } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { personNotice, readsPersons, sequenceReadsPersons, sourceSpan } from "./inputs";

const clip = (fields: object = {}): Clip =>
  ({
    id: "c",
    media: "m",
    start: 0,
    duration: 100,
    in: 10,
    speed: 1,
    enabled: true,
    components: [{ type: "cutout", enabled: true }],
    ...fields,
  }) as unknown as Clip;

describe("person masks in the editor", () => {
  it("knows the clips that read them", () => {
    expect(readsPersons(clip())).toBe(true);
    expect(readsPersons(clip({ enabled: false }))).toBe(false);
    expect(readsPersons(clip({ media: undefined, sequence: "s2" }))).toBe(false);
    expect(readsPersons(clip({ components: [{ type: "cutout", enabled: false }] }))).toBe(false);
    expect(readsPersons(clip({ components: [{ type: "effect", pack: "a" }] }))).toBe(false);
  });

  it("looks inside compounds, once each", () => {
    const track = (clips: Clip[]) => ({ clips });
    const nest = clip({ media: undefined, sequence: "s2", components: [] });
    const project = (inner: Clip[]) =>
      ({
        sequences: [
          { id: "s1", tracks: [track([nest, nest])] },
          { id: "s2", tracks: [track(inner)] },
        ],
      }) as unknown as Project;
    expect(sequenceReadsPersons(project([clip()]), "s1")).toBe(true);
    expect(sequenceReadsPersons(project([clip({ components: [] })]), "s1")).toBe(false);
    expect(sequenceReadsPersons(project([clip()]), "s3")).toBe(false);
  });

  it("gives the stretch of the file a clip shows, at any speed and backwards", () => {
    expect(sourceSpan(clip(), 1000)).toEqual([10, 110]);
    expect(sourceSpan(clip({ speed: 2 }), 1000)).toEqual([10, 210]);
    expect(sourceSpan(clip({ components: [{ type: "reverse" }] }), 1000)).toEqual([890, 990]);
  });

  it("says what is missing, and that masks trail, but not for a frame now and then", () => {
    const stats = { exact: 30, waiting: 0, now: 0, unavailable: [] as string[] };
    expect(personNotice(stats, "installed")).toBeNull();
    expect(personNotice({ ...stats, waiting: 2 }, "installed")).toBeNull();
    expect(personNotice({ ...stats, waiting: 10 }, "installed")).toEqual({ kind: "late" });
    expect(personNotice({ ...stats, exact: 0, now: 1 }, "installed")).toEqual({ kind: "late" });
    const gone = { ...stats, unavailable: ["The file is offline"] };
    expect(personNotice(gone, "absent")).toEqual({ kind: "model" });
    expect(personNotice(gone, "installed")).toEqual({
      kind: "unavailable",
      reason: "The file is offline",
    });
  });
});
