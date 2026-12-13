import {
  CURRENT_VERSION,
  FLICKS_PER_SECOND as S,
  projectSchema,
  type Project,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { copyBytes, needsCopy, wantedCopies } from "./copies";

const id = (prefix: string) => prefix.padEnd(16, "0");
const K4 = { width: 3840, height: 2160, fps: [60, 1] as [number, number] };
const HD = { width: 1920, height: 1080, fps: [60, 1] as [number, number] };

interface Given {
  in: number;
  seconds: number;
  speed?: number;
  backwards?: boolean;
}
/** Clips of a 60 s file on one video track; `in` is in the clip's own (reversed) time. */
function project(clips: Given[], video = K4, seconds = 60): Project {
  let start = 0;
  const track = (kind: string, list: unknown[]) => ({
    id: id(`t${kind[0]}`),
    kind,
    name: "",
    locked: false,
    hidden: false,
    muted: false,
    magnetic: false,
    clips: list,
  });
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Copies",
    revision: 0,
    packs: [],
    luts: [],
    fonts: [],
    media: [
      {
        id: id("ma"),
        name: "a.mp4",
        link: "handle",
        path: "a.mp4",
        fingerprint: { size: 1, modified: 1, head: "sha256-a" },
        duration: seconds * S,
        video: { ...video, codec: "avc", rotation: 0 },
      },
    ],
    sequences: [
      {
        id: id("sq"),
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        sampleRate: 48000,
        guides: [],
        motionBlur: { shutter: 180, samples: 8 },
        background: { kind: "color", color: "#000000", blur: 0.5 },
        markers: [],
        tracks: [
          track(
            "video",
            clips.map((c, i) => {
              const clip = {
                id: id(`c${"abcdefgh"[i]}`),
                media: id("ma"),
                start: start * S,
                duration: c.seconds * S,
                in: c.in * S,
                speed: c.speed ?? 1,
                enabled: true,
                components: c.backwards === false ? [] : [{ type: "reverse" }],
              };
              start += c.seconds;
              return clip;
            }),
          ),
        ],
      },
    ],
  });
}
const spans = (p: Project) => wantedCopies(p, "high").map((s) => [s.from / S, s.to / S]);

describe("which reversed footage gets a copy", () => {
  it("is what plays too fast to decode backwards live, per device", () => {
    expect(needsCopy(K4, 1, "high")).toBe(true);
    expect(needsCopy(HD, 1, "high")).toBe(false);
    expect(needsCopy(HD, 4, "high")).toBe(true);
    expect(needsCopy(HD, 1, "low")).toBe(true);
    // Slower playback still decodes every frame at most once: no less than the file's own rate.
    expect(needsCopy(K4, 0.25, "high")).toBe(true);
  });

  it("covers the clip's source span, turned to real time, on a 5 s grid", () => {
    // In 10 s from the end, 8 s long: source 42 to 50 s, with half a second beyond each end.
    expect(spans(project([{ in: 10, seconds: 8 }]))).toEqual([[40, 55]]);
    // A small trim finds the same copy.
    expect(spans(project([{ in: 11, seconds: 6 }]))).toEqual([[40, 50]]);
    expect(spans(project([{ in: 0, seconds: 3 }], K4, 33))).toEqual([[25, 33]]);
  });

  it("leaves out forwards clips, freeze frames and stretches another copy holds", () => {
    expect(spans(project([{ in: 10, seconds: 8, backwards: false }]))).toEqual([]);
    expect(spans(project([{ in: 10, seconds: 8, speed: 0 }]))).toEqual([]);
    expect(
      spans(
        project([
          { in: 10, seconds: 8 },
          { in: 11, seconds: 1 },
          { in: 10, seconds: 8 },
        ]),
      ),
    ).toEqual([[40, 55]]);
  });

  it("covers the stretches a time remap plays backwards, and no others (S9.6)", () => {
    const p = project([{ in: 0, seconds: 8, backwards: false }]);
    const clip = p.sequences[0]?.tracks[0]?.clips[0] as { components: unknown[] };
    const key = (t: number, v: number) => ({ t: t * S, v: v * S, ease: "linear" });
    clip.components = [
      { type: "remap", time: 0, keys: { time: [key(0, 10), key(2, 28), key(4, 22), key(8, 50)] } },
    ];
    expect(spans(p)).toEqual([[20, 30]]);
  });

  it("makes no copy past half the cache", () => {
    const p = project([{ in: 0, seconds: 590 }], K4, 600);
    expect(copyBytes(K4, { media: "", from: 0, to: 60 * S })).toBe(279_936_000);
    expect(spans(p)).toEqual([]);
  });
});
