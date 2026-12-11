import type { Sequence, Track } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { layoutRows } from "./geometry";
import { stepTracks, trackDrop } from "./track-order";

const track = (id: string, kind: Track["kind"]): Track => ({
  id,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic: false,
  clips: [],
});

// Array [V1, A1, V2, T1, A2]: pictures [V1, V2, T1] drawn T1, V2, V1 from the top; sound A1, A2.
const sequence = {
  tracks: [
    track("V1", "video"),
    track("A1", "audio"),
    track("V2", "video"),
    track("T1", "text"),
    track("A2", "audio"),
  ],
} as Sequence;
const rows = layoutRows(sequence, { T1: 40, V1: 60, V2: 60, A1: 40, A2: 40 });
const row = (id: string) => rows.find((r) => r.track.id === id)!;

describe("trackDrop", () => {
  it("drags V2 below V1: V2 goes to the bottom of the pictures", () => {
    const drop = trackDrop(rows, "V2", row("V1").y + 50);
    expect(drop).toEqual({ to: 0, lineY: row("V1").y + 61, moves: true });
  });

  it("drags V1 to the top", () => {
    expect(trackDrop(rows, "V1", 5)).toEqual({ to: 2, lineY: 0, moves: true });
  });

  it("a pointer over the sound tracks holds a picture track at the pictures' bottom edge", () => {
    expect(trackDrop(rows, "T1", row("A2").y + 30)).toEqual({
      to: 0,
      lineY: row("A1").y,
      moves: true,
    });
  });

  it("a pointer over the pictures holds a sound track at the top of the sound", () => {
    expect(trackDrop(rows, "A2", 0)).toEqual({ to: 0, lineY: row("A1").y, moves: true });
  });

  it("near its own place, nothing moves", () => {
    expect(trackDrop(rows, "V2", row("V2").y + 10)?.moves).toBe(false);
    expect(trackDrop(rows, "V2", row("V2").y + 50)?.moves).toBe(false);
  });
});

describe("stepTracks", () => {
  it("moves a picture track up to a higher index, a sound track up to a lower one", () => {
    expect(stepTracks(sequence, ["V1"], "up")).toBe(1);
    expect(stepTracks(sequence, ["V2"], "down")).toBe(0);
    expect(stepTracks(sequence, ["A2"], "up")).toBe(0);
    expect(stepTracks(sequence, ["A1"], "down")).toBe(1);
  });

  it("is null against an edge or across groups", () => {
    expect(stepTracks(sequence, ["T1"], "up")).toBeNull();
    expect(stepTracks(sequence, ["V1"], "down")).toBeNull();
    expect(stepTracks(sequence, ["A1"], "up")).toBeNull();
    expect(stepTracks(sequence, ["V1", "A1"], "up")).toBeNull();
  });

  it("moves several as a block, gathering them first", () => {
    expect(stepTracks(sequence, ["V1", "T1"], "down")).toBe(0);
    expect(stepTracks(sequence, ["V1", "V2"], "up")).toBe(1);
    expect(stepTracks(sequence, ["V2", "T1"], "up")).toBeNull();
  });
});
