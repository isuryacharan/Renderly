import { describe, expect, it } from "vitest";
import { probe } from "./probe";

class FileSystemFileHandle {
  createWritable() {}
}

/** A browser scope with everything the start-up probe asks for. */
const full = () => ({
  VideoDecoder: function present() {},
  AudioWorkletNode: function present() {},
  crossOriginIsolated: true,
  SharedArrayBuffer,
  OffscreenCanvas: function present() {},
  FileSystemFileHandle,
  BroadcastChannel: function present() {},
  navigator: { storage: { getDirectory: () => undefined }, locks: {} },
});

describe("start-up probe", () => {
  it("finds nothing missing in a full browser, encoders or not", () => {
    expect(probe(full())).toEqual([]);
  });

  it("names what a browser without WebCodecs, worklets and OffscreenCanvas lacks", () => {
    const scope: Record<string, unknown> = full();
    delete scope["VideoDecoder"];
    delete scope["AudioWorkletNode"];
    delete scope["OffscreenCanvas"];
    const missing = probe(scope);
    expect(missing.map((m) => m.id)).toEqual(["webcodecs", "audioWorklet", "offscreenCanvas"]);
    expect(missing.every((m) => m.feature.length > 0 && m.why.length > 0)).toBe(true);
  });

  it("needs cross-origin isolation, not only SharedArrayBuffer", () => {
    expect(probe({ ...full(), crossOriginIsolated: false }).map((m) => m.id)).toEqual([
      "sharedMemory",
    ]);
  });

  it("needs writable files in browser storage", () => {
    expect(probe({ ...full(), FileSystemFileHandle: { prototype: {} } }).map((m) => m.id)).toEqual([
      "writableFiles",
    ]);
  });
});
