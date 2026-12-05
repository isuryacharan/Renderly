import { describe, expect, it } from "vitest";
import { speechModel } from "./catalogue";
import { isOutOfMemory, modelFits, modelMemoryMb, probeWasmMemoryMb } from "./memory";

describe("isOutOfMemory", () => {
  it("knows the runtime's ways of saying it ran out of memory", () => {
    for (const message of [
      "Can't create a session. ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc",
      "Can't create a session. failed to allocate a buffer of size 352791798.",
      "RangeError: WebAssembly.Memory(): could not allocate memory",
      "Aborted(OOM)",
      "Out of memory",
      "RangeError: Array buffer allocation failed",
    ])
      expect(isOutOfMemory(message), message).toBe(true);
  });

  it("leaves other failures alone", () => {
    for (const message of [
      "Whisper base is not downloaded",
      "This file has no sound that can be read",
      "Can't create a session. ERROR_CODE: 1, ERROR_MESSAGE: Load model from x failed",
      "The AI worker failed",
      "Room for improvement",
    ])
      expect(isOutOfMemory(message), message).toBe(false);
  });
});

describe("modelMemoryMb", () => {
  it("is twice the weights, so only base fits in a 32-bit browser's 1 GB", () => {
    const base = speechModel("whisper-base")!;
    const small = speechModel("whisper-small")!;
    const turbo = speechModel("whisper-large-v3-turbo")!;
    // Measured in a 32-bit Chrome that gives WebAssembly 1,024 MB: base loads, small and turbo
    // fail to make their sessions (docs/decisions/0016-speech-recognition.md).
    expect(modelFits(base, 1024)).toBe(true);
    expect(modelFits(small, 1024)).toBe(false);
    expect(modelFits(turbo, 1024)).toBe(false);
    expect(modelMemoryMb(base)).toBeLessThan(modelMemoryMb(small));
    expect(modelMemoryMb(small)).toBeLessThan(modelMemoryMb(turbo));
    // A 64-bit browser (4 GB for one memory) holds every model.
    for (const m of [base, small, turbo]) expect(modelFits(m, 4096)).toBe(true);
  });

  it("counts only the weights", () => {
    expect(
      modelMemoryMb({
        files: [
          { path: "onnx/a.onnx", size: 100 * 1024 * 1024, sha256: "" },
          { path: "onnx/a.onnx_data", size: 50 * 1024 * 1024, sha256: "" },
          { path: "tokenizer.json", size: 900 * 1024 * 1024, sha256: "" },
        ],
      }),
    ).toBe(300);
  });
});

describe("probeWasmMemoryMb", () => {
  it("grows up to the limit it is given, in 64 MB steps", () => {
    expect(probeWasmMemoryMb(256)).toBe(256);
    expect(probeWasmMemoryMb(100)).toBe(64);
  });
});
