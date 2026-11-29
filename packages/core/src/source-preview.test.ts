import { describe, expect, it } from "vitest";
import { evaluateAudio } from "./evaluate-audio";
import { evaluateSequence } from "./evaluate";
import { newProject } from "./new-project";
import { projectSchema, type Project } from "./schema";
import { sourcePreview } from "./source-preview";

const SEC = 705_600_000;

function project(): Project {
  const base = newProject("Source");
  return projectSchema().parse({
    ...base,
    media: [
      {
        id: "mav0000000000000",
        name: "phone.mp4",
        link: "handle",
        path: "phone.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 10 * SEC + 5,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc", rotation: 90 },
        audio: { sampleRate: 48000, channels: 2, codec: "aac" },
      },
      {
        id: "maa0000000000000",
        name: "music.wav",
        link: "handle",
        path: "music.wav",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 4 * SEC,
        audio: { sampleRate: 48000, channels: 2, codec: "pcm" },
      },
    ],
  }) as Project;
}

describe("sourcePreview", () => {
  it("plays a video item from its start, upright, on the given frame grid", () => {
    const original = project();
    const preview = sourcePreview(original, "mav0000000000000", [30, 1]);
    if (!preview) throw new Error("no preview");
    // The stored project is not touched.
    expect(original.sequences).toHaveLength(1);
    expect(projectSchema().safeParse(preview.project).success).toBe(true);
    const graph = evaluateSequence(preview.project, preview.sequence);
    expect([graph.width, graph.height]).toEqual([1080, 1920]);
    expect(graph.duration).toBe(10 * SEC);
    expect(graph.layers).toHaveLength(1);
    expect(graph.layers[0]?.clips[0]).toMatchObject({ media: "mav0000000000000", start: 0 });
    expect(evaluateAudio(preview.project, preview.sequence).voices).toHaveLength(1);
  });

  it("plays an audio item as sound only, and refuses an unknown item", () => {
    const preview = sourcePreview(project(), "maa0000000000000", [25, 1]);
    if (!preview) throw new Error("no preview");
    expect(evaluateSequence(preview.project, preview.sequence).layers).toHaveLength(0);
    expect(evaluateAudio(preview.project, preview.sequence).voices).toHaveLength(1);
    expect(sourcePreview(project(), "mzz0000000000000", [25, 1])).toBeNull();
  });
});
