// Putting a finished take on the timeline (S8.4): the media item, a track with room (an existing
// one, else a new "Voice-over" track) and the clip, in one undo step. Never over another clip.

import {
  clipEnd,
  createId,
  FLICKS_PER_SECOND,
  flicksPerFrame,
  type MediaItem,
  type ProjectStore,
  type Sequence,
} from "@renderly/core";
import { fileHead, type FinishedTake } from "@renderly/storage";
import { t } from "../i18n";

const flicks = (samples: number, rate: number) => Math.round((samples * FLICKS_PER_SECOND) / rate);

/** The project's record of a take's file: a mono 24-bit WAV file inside the project folder. */
export async function takeMedia(take: FinishedTake): Promise<MediaItem> {
  const { file, path, frames, info } = take;
  return {
    id: createId(),
    name: file.name,
    link: "copy",
    path,
    fingerprint: {
      size: file.size,
      modified: file.lastModified,
      head: await fileHead(file),
    },
    duration: flicks(frames, info.rate),
    audio: { sampleRate: info.rate, channels: 1, codec: "pcm-s24", streams: 1 },
  } as MediaItem;
}

/** Where a take's clip goes: its start, length and the source time at its start (flicks). */
export function takePlacement(
  take: { at: number; offset: number; frames: number; rate: number },
  fps: Sequence["fps"],
): { start: number; duration: number; in: number } | null {
  const frame = flicksPerFrame(fps);
  const start = Math.max(0, Math.round(take.at / frame) * frame);
  // The sample that belongs at the playhead; the clip's start was rounded to a frame with it.
  const from = flicks(take.offset, take.rate) + (start - take.at);
  const total = flicks(take.frames, take.rate);
  // A delay measured as longer than the lead-in cannot be: the take then starts a little late.
  const late = from < 0 ? Math.ceil(-from / frame) * frame : 0;
  const duration = Math.floor((total - (from + late)) / frame) * frame;
  return duration < frame ? null : { start: start + late, duration, in: from + late };
}

/**
 * The audio track a clip over [start, end) can go on without touching anything: a "Voice-over"
 * track with room there, else a track with no clips. Magnetic and locked tracks are left alone.
 */
export function roomyTrack(sequence: Sequence, start: number, end: number): string | null {
  const free = sequence.tracks.filter(
    (track) =>
      track.kind === "audio" &&
      !track.locked &&
      !track.magnetic &&
      !track.clips.some((c) => c.start < end && clipEnd(c) > start),
  );
  const name = t("voiceOver.track");
  return (
    (free.find((track) => track.name === name) ?? free.find((x) => x.clips.length === 0))?.id ??
    null
  );
}

export type Landed =
  { ok: true; media: string; clip: string | null } | { ok: false; message: string };

/** Adds the take to the project in one undo step; without its sequence, to the media only. */
export async function landTake(
  store: ProjectStore,
  take: FinishedTake,
  trimMs = 0,
): Promise<Landed> {
  const item = await takeMedia(take);
  const { info, frames } = take;
  const sequence = store.project.sequences.find((s) => s.id === info.sequence);
  const place =
    sequence &&
    takePlacement(
      {
        at: info.at,
        offset: (info.offset ?? 0) + Math.round((trimMs * info.rate) / 1000),
        frames,
        rate: info.rate,
      },
      sequence.fps,
    );
  let problem: string | null = null;
  let clip: string | null = null;
  store.transaction(t("voiceOver.undo"), () => {
    const run = (type: string, payload: unknown): boolean => {
      const result = store.dispatch({ type, payload });
      if (!result.ok) problem = result.error.message;
      return result.ok;
    };
    if (!run("media.import", { items: [item] })) return false;
    if (!sequence || !place) return true;
    let track = roomyTrack(sequence, place.start, place.start + place.duration);
    if (!track) {
      track = createId();
      if (
        !run("track.add", {
          sequence: sequence.id,
          id: track,
          kind: "audio",
          name: t("voiceOver.track"),
        })
      )
        return false;
    }
    clip = createId();
    return run("clip.add", { track, clips: [{ id: clip, media: item.id, ...place }] });
  });
  return problem === null ? { ok: true, media: item.id, clip } : { ok: false, message: problem };
}
