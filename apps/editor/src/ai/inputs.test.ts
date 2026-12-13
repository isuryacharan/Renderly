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

/** A project without images. */
const NONE = { media: [] };

describe("person masks in the editor", () => {
  it("knows the clips that read them", () => {
    expect(readsPersons(NONE, clip())).toBe(true);
    expect(readsPersons(NONE, clip({ enabled: false }))).toBe(false);
    expect(readsPersons(NONE, clip({ media: undefined, sequence: "s2" }))).toBe(false);
    expect(readsPersons(NONE, clip({ components: [{ type: "cutout", enabled: false }] }))).toBe(
      false,
    );
    expect(readsPersons(NONE, clip({ components: [{ type: "effect", pack: "a" }] }))).toBe(false);
    const images = { media: [{ id: clip().media, image: {} }] } as unknown as Pick<
      Project,
      "media"
    >;
    expect(readsPersons(images, clip())).toBe(false);
  });

  it("looks inside compounds, once each", () => {
    const track = (clips: Clip[]) => ({ clips });
    const nest = clip({ media: undefined, sequence: "s2", components: [] });
    const project = (inner: Clip[]) =>
      ({
        media: [],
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
    // A remapped clip (S9.6): everything it shows, whichever way it plays.
    const keys = { time: [200, 400, 300].map((v, i) => ({ t: i * 50, v, ease: "linear" })) };
    const remapped = clip({ in: 0, components: [{ type: "remap", time: 0, keys }] });
    const [from, to] = sourceSpan(remapped, 1000);
    expect(from).toBe(200);
    expect(to).toBeGreaterThanOrEqual(400);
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
