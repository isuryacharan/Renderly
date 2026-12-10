// Source preview (S2.9): a library item shown in the viewer without adding it to the timeline.
// The viewer plays a sequence that exists only here, made from the project: one track holding the
// whole item, on the current sequence's frame grid. Nothing of it is stored or undone.

import { deriveId } from "./ids";
import type { Project, Sequence } from "./schema";
import { flicksPerFrame, type Rate } from "./time";

/** Even, and within the sizes a sequence allows. */
const even = (n: number) => Math.min(16384, Math.max(16, Math.round(n / 2) * 2));

/**
 * The project with one more sequence that plays media item `media` from its start, and that
 * sequence's id; null when there is no such item or it is shorter than one frame of `fps`.
 */
export function sourcePreview(
  project: Project,
  media: string,
  fps: Rate,
): { project: Project; sequence: string } | null {
  const item = project.media.find((m) => m.id === media);
  if (!item) return null;
  const frame = flicksPerFrame(fps);
  const duration = Math.floor(item.duration / frame) * frame;
  if (duration < frame) return null;
  const sideways = item.video !== undefined && item.video.rotation % 180 !== 0;
  const id = deriveId(`source-preview:${media}`);
  const sequence: Sequence = {
    id,
    name: item.name,
    width: even(item.video ? (sideways ? item.video.height : item.video.width) : 1920),
    height: even(item.video ? (sideways ? item.video.width : item.video.height) : 1080),
    fps: [fps[0], fps[1]],
    sampleRate: 48_000,
    background: { kind: "color", color: "#000000", blur: 0.5 },
    motionBlur: { shutter: 180, samples: 8 },
    tracks: [
      {
        id: deriveId(`source-preview-track:${media}`),
        kind: item.video ? "video" : "audio",
        name: "",
        locked: true,
        hidden: false,
        muted: false,
        solo: false,
        magnetic: false,
        clips: [
          {
            id: deriveId(`source-preview-clip:${media}`),
            media,
            start: 0,
            duration,
            in: 0,
            speed: 1,
            enabled: true,
            components: [],
          },
        ],
      },
    ],
    markers: [],
    guides: [],
  };
  return { project: { ...project, sequences: [...project.sequences, sequence] }, sequence: id };
}
