// Proxies (S9.1, decision 0048): a small, all-intra H.264 copy of a large video source that the
// preview reads instead of the original. Pure: sizes, settings and the H.264 configurations to
// try. The transcode itself is `proxy-transcode.ts`.

/** The box a proxy fits within, on the source's coded frame (portrait frames turn the box). */
export const PROXY_BOX = { long: 960, short: 540 } as const;

/**
 * The box of a reverse copy (S9.5, decision 0052): larger than a proxy's, since it stands in for
 * the original only while the picture moves, without anyone having asked for smaller pictures.
 */
export const REVERSE_BOX = { long: 1920, short: 1080 } as const;

/** Bits per pixel per frame of a proxy (0.3 is 9.3 Mbit/s at 960×540, 60 fps). */
export const PROXY_BITS_PER_PIXEL = 0.3;

/**
 * The settings a proxy is made with, as part of its file name: box, codec, every frame a
 * keyframe, and a version for changes that make older proxies unusable.
 */
export const PROXY_SETTINGS = "p540-avc-i1-v1";

export interface Size {
  width: number;
  height: number;
}

/** True when a source of this size gets a proxy: larger than the box on either side. */
export function needsProxy(width: number, height: number): boolean {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  return long > PROXY_BOX.long || short > PROXY_BOX.short;
}

/**
 * The proxy's size for a coded frame of this size: within the box, the same aspect ratio, each
 * side even (H.264 4:2:0) and at least 2. A frame within the box keeps its size (made even).
 */
export function proxySize(
  width: number,
  height: number,
  box: { readonly long: number; readonly short: number } = PROXY_BOX,
): Size {
  const landscape = width >= height;
  const boxW = landscape ? box.long : box.short;
  const boxH = landscape ? box.short : box.long;
  const fit = Math.min(1, boxW / width, boxH / height);
  const even = (n: number) => Math.max(2, 2 * Math.round((n * fit) / 2));
  return { width: even(width), height: even(height) };
}

/** The proxy's bitrate in bits a second for its size and the source's frame rate. */
export function proxyBitrate(size: Size, fps: number): number {
  const rate = Number.isFinite(fps) && fps > 0 ? Math.min(fps, 240) : 30;
  return Math.round(size.width * size.height * rate * PROXY_BITS_PER_PIXEL);
}

/** H.264 profiles to try, best first: High, Main, Constrained Baseline (all level 4.0). */
export const PROXY_CODECS = ["avc1.640028", "avc1.4D4028", "avc1.42E028"] as const;
/** The same at level 5.1, for pictures larger than a proxy's. */
const LARGE_CODECS = ["avc1.640033", "avc1.4D4033", "avc1.42E033"] as const;

/** The encoder configurations to try for a proxy, in order. */
export function proxyEncoderConfigs(size: Size, fps: number): VideoEncoderConfig[] {
  const large = Math.max(size.width, size.height) > PROXY_BOX.long;
  return (large ? LARGE_CODECS : PROXY_CODECS).map((codec) => ({
    codec,
    width: size.width,
    height: size.height,
    bitrate: proxyBitrate(size, fps),
    ...(Number.isFinite(fps) && fps > 0 ? { framerate: fps } : {}),
    latencyMode: "quality",
    avc: { format: "avc" },
  }));
}

/**
 * True when every packet is a key packet: what makes a scrub frame-exact with one decode. `keys`
 * are the key flags of the first packets of a file (as many as were read).
 */
export function isAllIntra(keys: readonly boolean[]): boolean {
  return keys.length > 0 && keys.every(Boolean);
}

/**
 * The longest time between two keyframes among the first packets, in seconds: a file over one
 * second is "long-GOP" (decision 0048's suggestion). `packets` are timestamps and key flags in
 * decode order; with fewer than two keyframes the span of the packets read counts.
 */
export function longestKeyGap(packets: readonly { timestamp: number; key: boolean }[]): number {
  const keys = packets.filter((p) => p.key).map((p) => p.timestamp);
  const times = packets.map((p) => p.timestamp);
  if (times.length === 0) return 0;
  const last = Math.max(...times);
  const [firstKey] = keys;
  if (firstKey === undefined || keys.length < 2) return last - (firstKey ?? times[0] ?? 0);
  let gap = 0;
  let previous = firstKey;
  for (const key of keys.slice(1)) {
    gap = Math.max(gap, key - previous);
    previous = key;
  }
  return Math.max(gap, last - previous);
}

/** Over this many seconds between keyframes, footage is long-GOP. */
export const LONG_GOP_SECONDS = 1;
