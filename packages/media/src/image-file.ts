// Image files (decision 0064): which format a file's first bytes say it is, and what the import
// needs to know of it (size as shown, its animation, a thumbnail). A picture has to be decoded
// whole to be read at all, so this reads the file through the browser's decoders as a Blob.

export type ImageFormat = "png" | "jpeg" | "webp" | "avif" | "gif";

export interface ProbedImage {
  /** Size as shown: the file's own orientation (EXIF) is applied. */
  width: number;
  height: number;
  format: ImageFormat;
  /** Frames of an animated picture, and one loop of them in microseconds. */
  animation?: { frames: number; loop: number };
}

/** The part of the browser's ImageDecoder used here (TypeScript's library does not have it yet). */
export interface ImageDecoderLike {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  completed: Promise<void>;
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close(): void;
}
type ImageDecoderClass = new (init: {
  data: ReadableStream<Uint8Array>;
  type: string;
}) => ImageDecoderLike;

/** A frame with no length of its own lasts a tenth of a second, as browsers show such pictures. */
export const frameMicros = (frame: { duration: number | null }) =>
  frame.duration && frame.duration > 0 ? frame.duration : 100_000;

/** A decoder with the whole file read, or null where the browser has none. The caller closes it. */
export async function openAnimation(file: Blob, mime: string): Promise<ImageDecoderLike | null> {
  const Decoder = (globalThis as { ImageDecoder?: ImageDecoderClass }).ImageDecoder;
  if (!Decoder) return null;
  const decoder = new Decoder({ data: file.stream() as ReadableStream<Uint8Array>, type: mime });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    return decoder;
  } catch (error) {
    decoder.close();
    throw error;
  }
}

/** The type a decoder is told for a format. */
export const imageMime = (format: ImageFormat) => `image/${format}`;

/** What a file's first bytes say: an image format, "heic" (no browser here reads it), or null. */
export function imageFormatOf(head: Uint8Array): ImageFormat | "heic" | null {
  const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head[0] === 0x89 && text(1, 4) === "PNG") return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (text(0, 4) === "GIF8") return "gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  if (text(4, 8) !== "ftyp") return null;
  // An ISO file: its major brand, a version, then the brands it can also be read as.
  const size = ((head[2] ?? 0) << 8) | (head[3] ?? 0);
  const brands = [text(8, 12)];
  for (let at = 16; at + 4 <= Math.min(size, head.length); at += 4) brands.push(text(at, at + 4));
  if (brands.some((b) => b === "avif" || b === "avis")) return "avif";
  return /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(brands[0] as string) ? "heic" : null;
}

/** The longer side of a thumbnail's width (as a video's). */
const THUMBNAIL_WIDTH = 320;

/** Reads an image file. Throws when the browser cannot decode it. */
export async function readImage(
  file: Blob,
  format: ImageFormat,
  withThumbnail: boolean,
): Promise<{ image: ProbedImage; thumbnail?: Blob }> {
  // The sniffed type, whatever the file is called.
  const typed =
    file.type === imageMime(format) ? file : file.slice(0, file.size, imageMime(format));
  const bitmap = await createImageBitmap(typed, { imageOrientation: "from-image" });
  try {
    const { width, height } = bitmap;
    const animation = format === "jpeg" ? undefined : await readAnimation(typed, format);
    let thumbnail: Blob | undefined;
    if (withThumbnail && typeof OffscreenCanvas !== "undefined") {
      const scale = Math.min(1, THUMBNAIL_WIDTH / width, THUMBNAIL_WIDTH / height);
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(width * scale)),
        Math.max(1, Math.round(height * scale)),
      );
      const context = canvas.getContext("2d");
      if (context) {
        context.imageSmoothingQuality = "high";
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        // WebP keeps the transparency (a browser that cannot write it gives a PNG).
        thumbnail = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
      }
    }
    return {
      image: { width, height, format, ...(animation ? { animation } : {}) },
      ...(thumbnail ? { thumbnail } : {}),
    };
  } finally {
    bitmap.close();
  }
}

/** The frames and loop of an animated picture; undefined for a still or an unreadable one. */
async function readAnimation(file: Blob, format: ImageFormat): Promise<ProbedImage["animation"]> {
  const decoder = await openAnimation(file, imageMime(format)).catch(() => null);
  if (!decoder) return undefined;
  try {
    const frames = decoder.tracks.selectedTrack?.frameCount ?? 1;
    if (frames < 2) return undefined;
    let loop = 0;
    for (let frameIndex = 0; frameIndex < frames; frameIndex++) {
      const { image } = await decoder.decode({ frameIndex });
      loop += frameMicros(image);
      image.close();
    }
    return { frames, loop };
  } catch {
    // A damaged animation still shows its first frame.
    return undefined;
  } finally {
    decoder.close();
  }
}
