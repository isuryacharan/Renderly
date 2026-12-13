// Image files on their way to the engine (decision 0064): the preview and an export are given each
// image clip's file by its key, with the type its own bytes said at import.

import type { Project } from "@renderly/core";
import { mediaImageKey, type MediaImageData } from "@renderly/engine";

/** What the engine is given for the image media item drawn by `key`. */
export function imageData(project: Project, key: string, file: File): MediaImageData {
  const image = project.media.find((m) => mediaImageKey(m.id) === key)?.image;
  return {
    file,
    mime: `image/${image?.format ?? "png"}`,
    animated: image?.animation !== undefined,
  };
}
