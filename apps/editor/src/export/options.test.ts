import { FLICKS_PER_SECOND } from "@renderly/core";
import { describe, expect, it } from "vitest";
import {
  CONTAINER_AUDIO,
  CONTAINER_CODECS,
  DEFAULT_CHOICE,
  PRESETS,
  RATES,
  applyPreset,
  aspectMismatch,
  fileName,
  fileType,
  frameCount,
  gifSize,
  outputSize,
  toSettings,
  validChoice,
} from "./options";
import {
  blamedEncoders,
  encoderRecord,
  lastChoice,
  rememberChoice,
  rememberEncoders,
  usableKbps,
} from "./memory";

const basis = {
  width: 1920,
  height: 1080,
  fps: [30, 1] as const,
  background: undefined,
  luts: undefined,
};

describe("export options", () => {
  it("keeps the sequence's shape at every size, on even pixels", () => {
    expect(outputSize(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(outputSize(1920, 1080, 2160)).toEqual({ width: 3840, height: 2160 });
    expect(outputSize(1080, 1920, 1080)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize(1000, 750, 360)).toEqual({ width: 480, height: 360 });
    expect(outputSize(1081, 607, 0)).toEqual({ width: 1082, height: 608 });
    expect(gifSize(1920, 1080, 480)).toEqual({ width: 480, height: 270 });
    expect(gifSize(320, 180, 640)).toEqual({ width: 320, height: 180 });
  });

  it("offers only frame rates that are whole flicks a frame", () => {
    for (const { value } of RATES) {
      const [num, den] = value.split("/").map(Number) as [number, number];
      expect(Number.isInteger((FLICKS_PER_SECOND * den) / num)).toBe(true);
    }
  });

  it("makes video settings from a choice", () => {
    const settings = toSettings(
      { ...DEFAULT_CHOICE, rate: "30000/1001", size: 720, quality: "bitrate", videoMbps: 8 },
      basis,
      { from: 0, to: FLICKS_PER_SECOND },
    );
    expect(settings).toMatchObject({
      width: 1280,
      height: 720,
      frameRate: [30000, 1001],
      fps: 30,
      container: "mp4",
      videoCodec: "avc",
      audioCodec: "aac",
      videoBitrate: 8_000_000,
      audioBitrate: 192_000,
      range: { from: 0, to: FLICKS_PER_SECOND },
    });
    expect(settings.quality).toBeUndefined();
    expect(frameCount(settings, { from: 0, to: FLICKS_PER_SECOND })).toBe(30);
    expect(toSettings(DEFAULT_CHOICE, basis, null)).toMatchObject({
      quality: "high",
      frameRate: [30, 1],
    });
    expect(toSettings(DEFAULT_CHOICE, basis, null).range).toBeUndefined();
  });

  it("makes sound-only and GIF settings", () => {
    expect(
      toSettings({ ...DEFAULT_CHOICE, kind: "audio", audioFormat: "wav" }, basis, null),
    ).toMatchObject({
      audioOnly: true,
      container: "wav",
      audioCodec: "pcm-s16",
    });
    expect(
      toSettings({ ...DEFAULT_CHOICE, kind: "audio", audioFormat: "m4a" }, basis, null),
    ).toMatchObject({
      container: "mp4",
      audioCodec: "aac",
    });
    expect(
      toSettings({ ...DEFAULT_CHOICE, kind: "audio", audioFormat: "ogg" }, basis, null),
    ).toMatchObject({
      container: "ogg",
      audioCodec: "opus",
    });
    const gif = toSettings(
      { ...DEFAULT_CHOICE, kind: "gif", gifWidth: 320, gifFps: 10 },
      basis,
      null,
    );
    expect(gif).toMatchObject({ container: "gif", width: 320, height: 180, frameRate: [10, 1] });
  });

  it("has presets whose codecs fit their containers", () => {
    for (const preset of PRESETS) {
      const choice = applyPreset(DEFAULT_CHOICE, preset.id);
      expect(choice.preset).toBe(preset.id);
      expect(CONTAINER_CODECS[choice.container]).toContain(choice.videoCodec);
      expect(CONTAINER_AUDIO[choice.container]).toContain(choice.audioCodec);
    }
    expect(applyPreset(DEFAULT_CHOICE, "nonsense").preset).toBe("custom");
    const vertical = PRESETS.find((p) => p.id === "vertical");
    expect(aspectMismatch(vertical, 1920, 1080)).toBe(true);
    expect(aspectMismatch(vertical, 1080, 1920)).toBe(false);
  });

  it("names files safely with the right extension", () => {
    expect(fileName('Holiday: "best" bits', DEFAULT_CHOICE)).toBe("Holiday best bits.mp4");
    expect(fileName("", { ...DEFAULT_CHOICE, kind: "gif" })).toBe("Export.gif");
    expect(fileType({ ...DEFAULT_CHOICE, container: "webm" })).toMatchObject({
      extension: "webm",
      mime: "video/webm",
    });
    expect(fileType({ ...DEFAULT_CHOICE, kind: "frame" }).extension).toBe("png");
  });

  it("reads back only valid saved choices", () => {
    expect(validChoice(null)).toEqual(DEFAULT_CHOICE);
    expect(validChoice({ size: 777, quality: "best", rate: "7/1", kind: "gif" })).toEqual({
      ...DEFAULT_CHOICE,
      kind: "gif",
    });
    // A codec that does not fit the container falls back to one that does.
    expect(validChoice({ container: "webm", videoCodec: "avc", audioCodec: "aac" })).toMatchObject({
      container: "webm",
      videoCodec: "vp9",
      audioCodec: "opus",
    });
  });
});

describe("export memory", () => {
  const storage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
  };

  it("remembers the last choice and which encoders worked", () => {
    const store = storage();
    expect(lastChoice(store)).toEqual(DEFAULT_CHOICE);
    rememberChoice({ ...DEFAULT_CHOICE, size: 720, kind: "audio" }, store);
    expect(lastChoice(store)).toMatchObject({ size: 720, kind: "audio" });
    rememberEncoders(["video:avc", "audio:aac"], "worked", store);
    rememberEncoders(["video:hevc"], "failed", store);
    expect(encoderRecord(store)).toEqual({
      "video:avc": "worked",
      "audio:aac": "worked",
      "video:hevc": "failed",
    });
    // Both survive each other's writes.
    expect(lastChoice(store).size).toBe(720);
  });

  it("picks a bitrate the encoder takes, and blames only a named encoder", () => {
    expect(usableKbps(256, [96, 128, 192])).toBe(192);
    expect(usableKbps(64, [96, 128])).toBe(96);
    expect(usableKbps(128, [96, 128])).toBe(128);
    expect(usableKbps(320, [])).toBe(320);
    const keys = ["video:avc", "audio:aac"];
    expect(
      blamedEncoders(
        keys,
        "This specific encoder configuration (mp4a.40.2, 256000 bps) is not supported",
      ),
    ).toEqual(["audio:aac"]);
    expect(blamedEncoders(keys, "QuotaExceededError: the disk is full")).toEqual([]);
  });

  it("copes with broken or missing storage", () => {
    const broken = {
      getItem: () => "{not json",
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(lastChoice(broken)).toEqual(DEFAULT_CHOICE);
    expect(() => rememberChoice(DEFAULT_CHOICE, broken)).not.toThrow();
    expect(encoderRecord(null)).toEqual({});
  });
});
