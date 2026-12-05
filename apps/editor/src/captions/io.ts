// Subtitle files in and out of the editor (S4.6). Importing reads the file's text (subtitle files
// are small text, not media), turns its cues into caption words (core `subtitles.ts`) and adds one
// caption clip: on a caption track with room for it, else on a new one, in one undo step.
// Exporting writes the sequence's caption pages as cues.

import {
  captionClipSpan,
  clipEnd,
  createId,
  cuesToWords,
  flicksPerFrame,
  isCaptionTrack,
  parseSubtitles,
  sequenceCues,
  writeSubtitles,
  type ProjectStore,
  type Sequence,
  type SubtitleFormat,
} from "@renderly/core";
import { t } from "../i18n";

export type ImportResult =
  { ok: true; count: number; clip: string } | { ok: false; reason: string };

/** Adds the captions of a subtitle file's text to `sequence` (one undo step). */
export function importSubtitles(
  store: ProjectStore,
  sequence: Sequence,
  name: string,
  text: string,
): ImportResult {
  let parsed: ReturnType<typeof parseSubtitles>;
  try {
    parsed = parseSubtitles(text, name);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (!parsed) return { ok: false, reason: t("captions.importUnknown") };
  const words = cuesToWords(parsed.cues);
  const span = captionClipSpan(words, flicksPerFrame(sequence.fps));
  if (!span) return { ok: false, reason: t("captions.importEmpty") };
  const end = span.start + span.duration;
  // A caption track with nothing in the way, from the top; else a new one on top.
  const free = [...sequence.tracks]
    .reverse()
    .find(
      (track) =>
        isCaptionTrack(track) &&
        !track.locked &&
        !track.clips.some((c) => c.start < end && clipEnd(c) > span.start),
    );
  const track = free?.id ?? createId();
  const clip = createId();
  let failure = "";
  store.transaction("Import subtitles", () => {
    if (!free) {
      const added = store.dispatch({
        type: "captions.addTrack",
        payload: { sequence: sequence.id, id: track },
      });
      if (!added.ok) {
        failure = added.error.message;
        return false;
      }
    }
    const result = store.dispatch({
      type: "captions.add",
      payload: { track, id: clip, ...span, words },
    });
    if (!result.ok) failure = result.error.message;
    return result.ok;
  });
  if (failure) return { ok: false, reason: failure };
  return { ok: true, count: parsed.cues.length, clip };
}

export const FORMAT_EXTENSIONS: Record<SubtitleFormat, string> = {
  srt: ".srt",
  vtt: ".vtt",
  ass: ".ass",
};

const MIME: Record<SubtitleFormat, string> = {
  srt: "application/x-subrip",
  vtt: "text/vtt",
  ass: "text/x-ssa",
};

/** The sequence's captions as a subtitle file's text; null when it has none. */
export function exportSubtitles(
  sequence: Sequence,
  format: SubtitleFormat,
  wordTimes: boolean,
): string | null {
  const cues = sequenceCues(sequence);
  if (cues.length === 0) return null;
  return writeSubtitles(format, cues, {
    wordTimes,
    width: sequence.width,
    height: sequence.height,
  });
}

/**
 * The subtitle file written next to an exported video (S4.8): the sequence's caption pages as
 * cues, limited to the exported `range` and timed from its start (the video's time 0); null when
 * no caption falls inside it. Word times are left out (SRT has none; a player shows pages).
 */
export function sidecarSubtitles(
  sequence: Sequence,
  format: SubtitleFormat,
  range: { from: number; to: number } | null,
): string | null {
  const from = range?.from ?? 0;
  const to = range?.to ?? Number.MAX_SAFE_INTEGER;
  const shift = (t: number | undefined) =>
    t === undefined ? undefined : Math.min(to, Math.max(from, t)) - from;
  const cues = sequenceCues(sequence)
    .filter((c) => c.end > from && c.start < to)
    .map((c) => ({
      start: shift(c.start) ?? 0,
      end: shift(c.end) ?? 0,
      lines: c.lines.map((line) =>
        line.map((w) => {
          const word = { text: w.text, ...(w.emphasis ? { emphasis: true } : {}) };
          return word;
        }),
      ),
    }));
  if (cues.length === 0) return null;
  return writeSubtitles(format, cues, { width: sequence.width, height: sequence.height });
}

interface SavePicker {
  showSaveFilePicker?(options: object): Promise<FileSystemFileHandle>;
}

/**
 * Asks where to save and writes `text` (UTF-8). Without a save picker, a download. Returns the
 * file name, or null when the person cancelled.
 */
export async function saveText(
  text: string,
  name: string,
  format: SubtitleFormat,
): Promise<string | null> {
  const blob = new Blob([text], { type: `${MIME[format]};charset=utf-8` });
  const picker = window as SavePicker;
  if (picker.showSaveFilePicker) {
    try {
      const handle = await picker.showSaveFilePicker({
        suggestedName: name,
        types: [
          { description: "Subtitles", accept: { [MIME[format]]: [FORMAT_EXTENSIONS[format]] } },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return handle.name;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
      throw error;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}
