import { newProject, ProjectStore, type Clip, type Project, type Sequence } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { layoutRows } from "./geometry";
import {
  copyClips,
  pastableAttributes,
  pasteAttributesCommand,
  planPaste,
  type ClipboardData,
} from "./clipboard";

const SEC = 705_600_000;
const id = (prefix: string) => prefix.padEnd(16, "0");

/** V1: a [0, 2) linked to e on A1 [0, 2); V2: c [3, 4) with a blend mode at 2×. */
function project(): Project {
  const base = newProject("Clipboard");
  const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}) => ({
    id: id(`c${name}`),
    media: id("mav"),
    start: start * SEC,
    duration: duration * SEC,
    in: 0,
    speed: 1,
    enabled: true,
    components: [],
    ...extra,
  });
  const track = (trackId: string, kind: "video" | "audio", clips: unknown[]) => ({
    id: trackId,
    kind,
    clips,
  });
  const link = { type: "link", group: id("g1") };
  return {
    ...base,
    media: [
      {
        id: id("mav"),
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc", rotation: 0 },
        audio: { sampleRate: 48000, channels: 2, codec: "aac", streams: 1 },
      },
    ],
    sequences: [
      {
        ...(base.sequences[0] as Sequence),
        tracks: [
          track(id("tv1"), "video", [clip("a", 0, 2, { components: [link] as never })]),
          track(id("tv2"), "video", [
            clip("c", 3, 1, { speed: 2, components: [{ type: "blend", mode: "screen" }] as never }),
          ]),
          track(id("ta1"), "audio", [clip("e", 0, 2, { components: [link] as never })]),
        ],
      } as Sequence,
    ],
  } as Project;
}

let serial = 0;
const ids = () => id(`n${(serial++).toString(32).replace(/[ilou]/g, "x")}`);

describe("clipboard", () => {
  it("copies clips relative to the earliest and pastes them on their tracks with new links", () => {
    const store = new ProjectStore(project(), { validate: false });
    const sequence = store.project.sequences[0] as Sequence;
    const data = copyClips(store.project, sequence, [
      id("ca"),
      id("ce"),
      id("cc"),
    ]) as ClipboardData;
    expect(data.span).toBe(4 * SEC);
    expect(data.items.map((i) => i.clip.start / SEC)).toEqual([0, 3, 0]);
    const plan = planPaste(sequence, data, 10 * SEC, "overwrite", ids);
    expect(plan.newTracks).toEqual([]);
    const payload = plan.command.payload as {
      tracks: { track: string; clips: Clip[] }[];
    };
    expect(payload.tracks.map((t) => t.track)).toEqual([id("tv1"), id("tv2"), id("ta1")]);
    const pasted = payload.tracks.flatMap((t) => t.clips);
    expect(pasted.map((c) => c.start / SEC)).toEqual([10, 13, 10]);
    expect(new Set(pasted.map((c) => c.id)).size).toBe(3);
    expect(pasted.every((c) => !c.id.startsWith("c"))).toBe(true);
    // The pasted pair share a new group, not the original one.
    const groups = pasted
      .flatMap((c) => c.components as { type: string; group?: string }[])
      .filter((c) => c.type === "link")
      .map((c) => c.group);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toBe(groups[1]);
    expect(groups[0]).not.toBe(id("g1"));
  });

  it("pastes onto another track of the same kind, or a new one, when its track is gone", () => {
    const original = project();
    const sequence = original.sequences[0] as Sequence;
    const data = copyClips(original, sequence, [id("ca"), id("cc")]) as ClipboardData;
    const without = { ...sequence, tracks: sequence.tracks.filter((t) => t.id !== id("tv1")) };
    const plan = planPaste(without, data, 0, "insert", ids);
    expect(plan.newTracks).toEqual([{ id: expect.any(String), kind: "video" }]);
    const payload = plan.command.payload as { mode: string; tracks: { track: string }[] };
    expect(payload.mode).toBe("insert");
    expect(payload.tracks.map((t) => t.track)).toEqual([plan.newTracks[0]?.id, id("tv2")]);
  });

  it("offers a copied clip's components and speed as attributes, never its link", () => {
    const original = project();
    const sequence = original.sequences[0] as Sequence;
    const c = copyClips(original, sequence, [id("cc")]);
    expect(pastableAttributes(c)).toEqual(["blend", "speed"]);
    const a = copyClips(original, sequence, [id("ca")]);
    expect(pastableAttributes(a)).toEqual([]);
    const command = pasteAttributesCommand(c as ClipboardData, [id("ca")], ["blend", "speed"]);
    expect(command?.payload).toEqual({
      clips: [id("ca")],
      components: [
        { type: "blend", mode: "screen" },
        { type: "speed", keepPitch: true },
      ],
      speed: 2,
    });
  });
});

describe("track heights", () => {
  it("use the person's height for a track, within limits", () => {
    const sequence = project().sequences[0] as Sequence;
    const rows = layoutRows(sequence, { [id("tv2")]: 120, [id("ta1")]: 5 });
    const height = (track: string) => rows.find((r) => r.track.id === track)?.height;
    expect(height(id("tv2"))).toBe(120);
    expect(height(id("ta1"))).toBe(28);
    // Rows stack: each starts after the one above and its 1px line.
    rows.slice(1).forEach((row, i) => {
      const above = rows[i];
      expect(row.y).toBe((above?.y ?? 0) + (above?.height ?? 0) + 1);
    });
  });
});
