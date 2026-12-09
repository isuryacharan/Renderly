import { newProject, ProjectStore, type Command } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { DEFAULT_CHOICE } from "./options";
import { exportSettings, snapshotForExport, withoutCaptions } from "./snapshot";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

/** A sequence with a text and a caption clip over the same three seconds. */
function project() {
  const store = new ProjectStore(newProject("Captions"));
  const sequence = store.project.sequences[0]!.id;
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  ok({ type: "track.add", payload: { sequence, id: id("tt"), kind: "text" } });
  ok({
    type: "text.add",
    payload: { track: id("tt"), id: id("tx"), start: 0, duration: 3 * SEC, content: "Title" },
  });
  ok({ type: "captions.addTrack", payload: { sequence, id: id("tc") } });
  ok({
    type: "captions.add",
    payload: {
      track: id("tc"),
      id: id("cc"),
      start: 0,
      duration: 3 * SEC,
      words: [
        { start: 0, end: SEC, text: "Hello" },
        { start: SEC, end: 2 * SEC, text: "there." },
      ],
      paginate: true,
    },
  });
  return { project: store.project, sequence };
}

const take = (captions?: boolean) => {
  const { project: p, sequence } = project();
  return snapshotForExport(
    p,
    sequence,
    () => null,
    new Map(),
    {},
    {},
    [],
    {},
    captions === undefined ? {} : { captions },
  );
};

describe("the export snapshot's captions", () => {
  it("draws captions into the picture unless told not to", () => {
    const burned = take();
    expect(burned.cuts.filter((c) => c.text?.caption)).toHaveLength(1);
    expect(burned.captionsLeftOut).toBe(0);
    expect(take(true).cuts).toEqual(burned.cuts);
  });

  it("leaves only the caption clips out, keeping other texts, the length and the fonts", () => {
    const burned = take(true);
    const off = take(false);
    expect(off.captionsLeftOut).toBe(1);
    expect(off.cuts.some((c) => c.text?.caption)).toBe(false);
    expect(off.cuts.filter((c) => c.text)).toHaveLength(1);
    expect(off.cuts).toEqual(burned.cuts.filter((c) => !c.text?.caption));
    expect(off.duration).toBe(burned.duration);
    expect(off.mix).toEqual(burned.mix);
    expect(withoutCaptions(burned.cuts)).toEqual(off.cuts);
  });

  it("runs an export without its captions to the sequence's end (no cuts at all here)", () => {
    // Only the caption is a picture here once the text is gone: the cuts end at 0.
    const { project: p, sequence } = project();
    const store = new ProjectStore(p);
    const removed = store.dispatch({ type: "clip.delete", payload: { clips: [id("tx")] } });
    expect(removed.ok).toBe(true);
    const off = snapshotForExport(
      store.project,
      sequence,
      () => null,
      new Map(),
      {},
      {},
      [],
      {},
      {
        captions: false,
      },
    );
    expect(off.cuts).toEqual([]);
    expect(exportSettings(DEFAULT_CHOICE, off, null).duration).toBe(3 * SEC);
    // Burned in, the cuts already run to the end: no length is added.
    const burned = snapshotForExport(store.project, sequence, () => null, new Map());
    expect(exportSettings(DEFAULT_CHOICE, burned, null).duration).toBeUndefined();
  });
});
