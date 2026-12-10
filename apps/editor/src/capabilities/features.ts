// Features that depend on the browser, and what Renderly does without each (R.3, decision record
// 0026). Pure: it reads a capability record (measure.ts), so it is unit-tested with made-up
// browsers. Each feature that is missing says, in a sentence, what the person gets instead.

import type { Capabilities } from "./measure";

export type FeatureId =
  | "diskFolders"
  | "linkFiles"
  | "chooseSaveLocation"
  | "liveChanges"
  | "videoExport"
  | "soundExport"
  | "speechGpu"
  | "interfaceScale"
  | "fullscreen";

export interface Feature {
  id: FeatureId;
  /** null: not known yet (the question takes time, as WebGPU's does). */
  available: boolean | null;
}

const yes = (caps: Capabilities, ...keys: string[]): boolean | null => {
  const values = keys.map((key) => caps[key]);
  if (values.some((v) => v === true)) return true;
  return values.some((v) => v === null || v === undefined) ? null : false;
};

/** The order features are listed in. */
export const FEATURES: readonly FeatureId[] = [
  "diskFolders",
  "linkFiles",
  "chooseSaveLocation",
  "liveChanges",
  "videoExport",
  "soundExport",
  "speechGpu",
  "interfaceScale",
  "fullscreen",
];

export function features(caps: Capabilities): Feature[] {
  const available: Record<FeatureId, boolean | null> = {
    diskFolders: yes(caps, "showDirectoryPicker"),
    linkFiles: yes(caps, "showOpenFilePicker", "dataTransfer.getAsFileSystemHandle"),
    chooseSaveLocation: yes(caps, "showSaveFilePicker"),
    liveChanges: yes(caps, "FileSystemObserver"),
    videoExport: yes(caps, "webcodecs.VideoEncoder"),
    soundExport: yes(caps, "webcodecs.AudioEncoder"),
    speechGpu: caps["webgpu.adapter"] === undefined ? null : yes(caps, "webgpu.adapter"),
    interfaceScale: yes(caps, "css.zoom"),
    fullscreen: yes(caps, "fullscreen.enabled"),
  };
  return FEATURES.map((id) => ({ id, available: available[id] }));
}

/** Whether any feature is known to be missing (the home screen then offers the list). */
export const anyMissing = (list: readonly Feature[]): boolean =>
  list.some((f) => f.available === false);
