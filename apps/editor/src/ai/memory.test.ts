import { SPEECH_MODELS, speechModel } from "@renderly/ai";
import { describe, expect, it } from "vitest";
import { failureText, smallerModels, startingModel, tooBigText } from "./memory";

const base = speechModel("whisper-base")!;
const small = speechModel("whisper-small")!;
const turbo = speechModel("whisper-large-v3-turbo")!;
const BAD_ALLOC = "Can't create a session. ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc";

describe("a speech model too big for this browser", () => {
  it("fits: nothing to say", () => {
    expect(tooBigText(turbo, SPEECH_MODELS, Infinity)).toBeNull();
    expect(tooBigText(base, SPEECH_MODELS, 1024)).toBeNull();
  });

  it("does not fit: plain words, and the models that do", () => {
    const text = tooBigText(turbo, SPEECH_MODELS, 1024)!;
    expect(text).toMatch(
      /^Whisper large v3 turbo is too big for this browser: it needs about \d+ MB/,
    );
    expect(text).toContain("this browser gives it only 1024 MB.");
    expect(text).toContain("Use Whisper base instead, or a 64-bit browser.");
    expect(text).not.toMatch(/bad_alloc|session/);
  });

  it("suggests every smaller model that fits, largest first", () => {
    expect(smallerModels(turbo, SPEECH_MODELS, 2048).map((m) => m.id)).toEqual([
      "whisper-small",
      "whisper-base",
    ]);
    expect(smallerModels(turbo, SPEECH_MODELS, 1024).map((m) => m.id)).toEqual(["whisper-base"]);
    expect(smallerModels(base, SPEECH_MODELS, Infinity)).toEqual([]);
    expect(tooBigText(turbo, SPEECH_MODELS, 1100)).toContain(
      "Use Whisper base instead, or a 64-bit browser.",
    );
  });

  it("when nothing fits, says a 64-bit browser can run it", () => {
    expect(tooBigText(base, SPEECH_MODELS, 128)).toMatch(/A 64-bit browser can run it\.$/);
  });

  it("turns the runtime's out-of-memory failure into the same words", () => {
    expect(failureText(BAD_ALLOC, turbo, SPEECH_MODELS, 1024)).toBe(
      "This browser ran out of memory while loading Whisper large v3 turbo. Use Whisper base instead, or a 64-bit browser.",
    );
    // A browser that measured enough memory and still ran out: every smaller model is offered.
    expect(
      failureText(
        "Can't create a session. failed to allocate a buffer of size 334207912.",
        turbo,
        SPEECH_MODELS,
        Infinity,
      ),
    ).toBe(
      "This browser ran out of memory while loading Whisper large v3 turbo. Use Whisper small or Whisper base instead, or a 64-bit browser.",
    );
    expect(failureText(BAD_ALLOC, small, SPEECH_MODELS, 1024)).toContain("Use Whisper base");
  });

  it("starts a window on the default when it fits, else the largest downloaded one that fits", () => {
    const all = [base, small, turbo];
    expect(startingModel(all, turbo.id, Infinity)).toBe(turbo.id);
    expect(startingModel(all, turbo.id, 1300)).toBe(small.id);
    expect(startingModel(all, turbo.id, 1024)).toBe(base.id);
    expect(startingModel([turbo, small], turbo.id, 1024)).toBe(turbo.id);
    expect(startingModel([small], turbo.id, 1024)).toBe(small.id);
    expect(startingModel([], turbo.id, 1024)).toBeNull();
  });

  it("leaves other failures as they are", () => {
    expect(failureText("Whisper base is not downloaded", base, SPEECH_MODELS, 1024)).toBe(
      "Whisper base is not downloaded",
    );
  });
});
