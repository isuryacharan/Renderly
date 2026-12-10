import { describe, expect, it } from "vitest";
import { anyMissing, features, FEATURES } from "./features";

/** Capability records as a full Chromium browser and a browser without file pickers answer. */
const full = {
  showDirectoryPicker: true,
  showOpenFilePicker: true,
  showSaveFilePicker: true,
  "dataTransfer.getAsFileSystemHandle": true,
  FileSystemObserver: true,
  "webcodecs.VideoEncoder": true,
  "webcodecs.AudioEncoder": true,
  "webgpu.adapter": true,
  "css.zoom": true,
  "fullscreen.enabled": true,
};
const limited = {
  ...full,
  showDirectoryPicker: false,
  showOpenFilePicker: false,
  showSaveFilePicker: false,
  "dataTransfer.getAsFileSystemHandle": false,
  FileSystemObserver: false,
  "webgpu.adapter": false,
};

const byId = (caps: Record<string, boolean | null>) =>
  Object.fromEntries(features(caps).map((f) => [f.id, f.available]));

describe("browser features", () => {
  it("lists every feature, in order, available in a full browser", () => {
    const list = features(full);
    expect(list.map((f) => f.id)).toEqual(FEATURES);
    expect(list.every((f) => f.available === true)).toBe(true);
    expect(anyMissing(list)).toBe(false);
  });

  it("marks what a browser without file pickers and WebGPU lacks", () => {
    expect(byId(limited)).toEqual({
      diskFolders: false,
      linkFiles: false,
      chooseSaveLocation: false,
      liveChanges: false,
      videoExport: true,
      soundExport: true,
      speechGpu: false,
      interfaceScale: true,
      fullscreen: true,
    });
    expect(anyMissing(features(limited))).toBe(true);
  });

  it("links files when a drop gives handles, even without the open picker", () => {
    expect(byId({ ...limited, "dataTransfer.getAsFileSystemHandle": true }).linkFiles).toBe(true);
  });

  it("leaves a feature unknown while its question is unanswered", () => {
    const quick: Record<string, boolean | null> = { ...full };
    delete quick["webgpu.adapter"];
    expect(byId(quick).speechGpu).toBeNull();
    expect(byId({ ...full, "webcodecs.VideoEncoder": null }).videoExport).toBeNull();
    expect(anyMissing(features(quick))).toBe(false);
  });
});
