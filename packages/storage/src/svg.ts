// SVG files become pictures at import (decision 0064). The file is shown by an <img> from a local
// address, which the browser draws in its secure static mode: scripts do not run, and nothing the
// file refers to (pictures, fonts, styles) is fetched; outside pictures are left out. What is drawn is kept as a PNG inside the
// project, so later the app never opens the SVG again. Editable SVG import is S10.6.

/** The longer side an SVG is drawn at: sharp when zoomed into a 1080p or 4K frame. */
const SVG_SIDE = 4096;
/** Larger files are refused: drawing one could hold the page for long. */
const MAX_SVG_BYTES = 20 * 1024 * 1024;

export const isSvg = (file: File) =>
  file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");

/** The size an SVG of `width` × `height` is drawn at: its shape, the longer side at SVG_SIDE. */
export function svgSize(width: number, height: number): { width: number; height: number } {
  const scale = SVG_SIDE / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const INSIDE = /^\s*(data:|#)/i;

/**
 * The SVG without its scripts and without the pictures it would take from outside the file: the
 * browser never fetches those here, but would draw its broken-picture icon in their place.
 */
async function selfContained(file: File): Promise<Blob> {
  const doc = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
  // Not well-formed: left to the browser, which refuses it.
  if (doc.getElementsByTagName("parsererror").length > 0) return file;
  for (const element of [...doc.querySelectorAll("script, image, feImage, use")]) {
    const href =
      element.getAttribute("href") ??
      element.getAttributeNS("http://www.w3.org/1999/xlink", "href") ??
      "";
    if (element.localName === "script" || (href && !INSIDE.test(href))) element.remove();
  }
  return new Blob([new XMLSerializer().serializeToString(doc)]);
}

/** The picture of an SVG file, as a PNG file. Throws with a plain reason when it has none. */
export async function drawSvg(file: File): Promise<File> {
  if (file.size > MAX_SVG_BYTES) throw new Error("This SVG is too large to draw (over 20 MB).");
  const content = await selfContained(file);
  const url = URL.createObjectURL(new Blob([content], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error("This browser cannot draw this SVG. Save it as a PNG and import that.");
    });
    if (!image.naturalWidth || !image.naturalHeight)
      throw new Error("This SVG has no size. Save it as a PNG and import that.");
    const size = svgSize(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext("2d")?.drawImage(image, 0, 0, size.width, size.height);
    // Reading the picture back is refused for some SVGs (HTML inside one, in some browsers).
    const png = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob(resolve, "image/png");
      } catch {
        resolve(null);
      }
    });
    if (!png)
      throw new Error("This browser cannot draw this SVG. Save it as a PNG and import that.");
    return new File([png], file.name.replace(/\.svg$/i, "") + ".png", {
      type: "image/png",
      lastModified: file.lastModified,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
