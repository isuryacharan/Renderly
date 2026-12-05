import { describe, expect, it } from "vitest";
import {
  CURRENT_VERSION,
  ProjectStore,
  parseSubtitles,
  projectSchema,
  sequenceCues,
  type Project,
} from "@renderly/core";
import { sidecarSubtitles } from "./io";

const id = (prefix: string) => prefix.padEnd(16, "0");
const S = 705_600_000;
const s = (seconds: number) => Math.round(seconds * S);
const MS = 705_600;

function store(): ProjectStore {
  const project = projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Sidecar",
    revision: 0,
    media: [],
    sequences: [
      { id: id("sq"), name: "Main", width: 1920, height: 1080, fps: [30, 1], tracks: [] },
    ],
  }) as Project;
  const st = new ProjectStore(project);
  const texts = "Hello there, this is a caption test. And here comes a second sentence.".split(" ");
  expect(
    st.dispatch({ type: "captions.addTrack", payload: { sequence: id("sq"), id: id("tc") } }).ok,
  ).toBe(true);
  const words = texts.map((text, i) => ({
    start: s(1 + i * 0.4),
    end: s(1 + i * 0.4 + 0.35),
    text,
    ...(i === 3 ? { emphasis: true } : {}),
  }));
  const added = st.dispatch({
    type: "captions.add",
    payload: {
      track: id("tc"),
      id: id("cc"),
      start: s(1),
      duration: s(6),
      in: s(1),
      words,
      paginate: true,
    },
  });
  expect(added.ok).toBe(true);
  return st;
}

const text = (lines: { text: string }[][]) => lines.map((l) => l.map((w) => w.text).join(" "));

describe("subtitle files written next to an export (S4.8)", () => {
  it.each(["srt", "vtt"] as const)("%s reads back as the caption pages", (format) => {
    const sequence = store().project.sequences[0]!;
    const pages = sequenceCues(sequence);
    expect(pages.length).toBeGreaterThan(1);
    const written = sidecarSubtitles(sequence, format, null);
    const parsed = parseSubtitles(written ?? "", `video.${format}`);
    expect(parsed?.format).toBe(format);
    expect(parsed?.cues.length).toBe(pages.length);
    for (const [i, cue] of (parsed?.cues ?? []).entries()) {
      const page = pages[i]!;
      // Files keep milliseconds.
      expect(Math.abs(cue.start - page.start)).toBeLessThanOrEqual(MS);
      expect(Math.abs(cue.end - page.end)).toBeLessThanOrEqual(MS);
      expect(text(cue.lines)).toEqual(text(page.lines));
    }
  });

  it("times an export range from its start and leaves out what is outside it", () => {
    const sequence = store().project.sequences[0]!;
    const pages = sequenceCues(sequence);
    const from = pages[1]!.start;
    const parsed = parseSubtitles(sidecarSubtitles(sequence, "srt", { from, to: s(60) })!, "a.srt");
    expect(parsed?.cues.length).toBe(pages.length - 1);
    expect(parsed?.cues[0]?.start).toBe(0);
    expect(sidecarSubtitles(sequence, "vtt", { from: s(30), to: s(40) })).toBeNull();
  });
});
