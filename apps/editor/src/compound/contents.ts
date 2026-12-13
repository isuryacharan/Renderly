// What a compound clip holds, flattened for the timeline (S7.2): which footage shows on top and
// which sound plays at each of its nested sequence's times, so a compound draws thumbnails and a
// waveform like any clip. Nested compounds are followed all the way down.
//
// It is a summary, not a render: a thumbnail is the topmost footage's own frame (no transforms,
// grades, texts or layers over it), and the waveform is the loudest of the sounds under a pixel,
// at their files' level as for other clips.

import {
  hasPicture,
  clipEnd,
  clipTiming,
  MAX_NESTING,
  reversedFrom,
  sourceOffset,
  timingSpans,
  type Clip,
  type MediaItem,
  type Project,
  type Sequence,
} from "@renderly/core";

/** A stretch of a file inside a compound, in its nested sequence's time. */
export interface Piece {
  media: MediaItem;
  /** Which of the file's audio streams (sounds). */
  stream: number;
  start: number;
  end: number;
  /** The source time shown or heard at a nested sequence time inside the piece. */
  source(t: number): number;
}

export interface CompoundContents {
  /** A number of its own for each version of the contents: part of a drawing's cache key. */
  version: number;
  /** Footage, topmost first. */
  pictures: readonly Piece[];
  /** Every sound that plays (muted and unsoloed tracks, and clips turned off, left out). */
  sounds: readonly Piece[];
  /** Every media item used, once. */
  media: readonly MediaItem[];
}

const audioOf = (clip: Clip) =>
  (clip.components as { type: string; enabled?: boolean; stream?: number }[]).find(
    (c) => c.type === "audio",
  );

interface Found {
  pictures: Piece[];
  sounds: Piece[];
}

/**
 * An inner piece as clip `clip` of the sequence around it shows it: none when trimmed away, several
 * when a time remap (S9.6) passes it more than once.
 */
function through(piece: Piece, clip: Clip): Piece[] {
  if (clip.speed === 0) {
    if (clip.in < piece.start || clip.in >= piece.end) return [];
    const still = piece.source(clip.in);
    return [{ ...piece, start: clip.start, end: clipEnd(clip), source: () => still }];
  }
  const timing = clipTiming(clip);
  const source = (t: number) => piece.source(clip.in + sourceOffset(timing, t - clip.start));
  return timingSpans(timing, piece.start - clip.in, piece.end - clip.in).flatMap(([a, b]) => {
    const start = clip.start + Math.max(0, a);
    const end = clip.start + Math.min(clip.duration, b);
    return start < end ? [{ ...piece, start, end, source }] : [];
  });
}

function flatten(project: Project, sequence: Sequence, visited: Set<Sequence>, depth: number) {
  visited.add(sequence);
  const found: Found = { pictures: [], sounds: [] };
  const soloing = sequence.tracks.some(
    (track) => track.solo && (track.kind === "audio" || track.kind === "video"),
  );
  // Tracks from the top, so the first footage found at a time is the one on top.
  for (const track of [...sequence.tracks].reverse()) {
    if (track.kind !== "audio" && track.kind !== "video") continue;
    const shows = track.kind === "video" && !track.hidden;
    const sounds = !track.muted && (!soloing || track.solo);
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      const heard = sounds && clip.speed !== 0 && audioOf(clip)?.enabled !== false;
      if (clip.sequence !== undefined) {
        const nested = project.sequences.find((s) => s.id === clip.sequence);
        if (!nested || depth >= MAX_NESTING) continue;
        const inside = flatten(project, nested, visited, depth + 1);
        const placed = (pieces: Piece[]) => pieces.flatMap((p) => through(p, clip));
        if (shows) found.pictures.push(...placed(inside.pictures));
        if (heard) found.sounds.push(...placed(inside.sounds));
        continue;
      }
      const media = project.media.find((m) => m.id === clip.media);
      if (!media) continue;
      const timing = clipTiming(clip);
      // Played backwards (S9.5), a clip's source times count back from the end of its file.
      const reversed = reversedFrom(project, clip);
      const piece: Piece = {
        media,
        stream: Math.min(audioOf(clip)?.stream ?? 0, Math.max(0, (media.audio?.streams ?? 1) - 1)),
        start: clip.start,
        end: clipEnd(clip),
        source: (t) => {
          const s = clip.in + sourceOffset(timing, t - clip.start);
          return reversed === undefined ? s : reversed - s;
        },
      };
      if (shows && hasPicture(media)) found.pictures.push(piece);
      if (heard && media.audio) found.sounds.push(piece);
    }
  }
  return found;
}

/** Compounds' contents, worked out again only when a sequence inside them or the media changes. */
export class CompoundContentsCache {
  private readonly kept = new Map<
    string,
    { sequences: readonly Sequence[]; media: Project["media"]; contents: CompoundContents }
  >();
  private versions = 0;

  get(project: Project, id: string): CompoundContents | null {
    const entry = this.kept.get(id);
    if (
      entry &&
      entry.media === project.media &&
      entry.sequences.every((s) => project.sequences.includes(s))
    )
      return entry.contents;
    const sequence = project.sequences.find((s) => s.id === id);
    if (!sequence) {
      this.kept.delete(id);
      return null;
    }
    const visited = new Set<Sequence>();
    const { pictures, sounds } = flatten(project, sequence, visited, 1);
    const contents: CompoundContents = {
      version: ++this.versions,
      pictures,
      sounds,
      media: [...new Set([...pictures, ...sounds].map((p) => p.media))],
    };
    this.kept.set(id, { sequences: [...visited], media: project.media, contents });
    return contents;
  }
}

/** The footage on top at nested time `t`, or null where there is none. */
export const pictureAt = (contents: CompoundContents, t: number): Piece | null =>
  contents.pictures.find((p) => t >= p.start && t < p.end) ?? null;

/** The stretches of sound between nested times `from` and `to`, each in its file's time. */
export function soundsBetween(contents: CompoundContents, from: number, to: number) {
  const found: { piece: Piece; from: number; to: number }[] = [];
  for (const piece of contents.sounds) {
    const a = Math.max(from, piece.start);
    const b = Math.min(to, piece.end);
    if (a < b) found.push({ piece, from: piece.source(a), to: piece.source(b) });
  }
  return found;
}
