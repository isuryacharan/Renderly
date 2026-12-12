import { describe, expect, it } from "vitest";
import {
  isAllIntra,
  longestKeyGap,
  needsProxy,
  proxyBitrate,
  proxyEncoderConfigs,
  proxySize,
  REVERSE_BOX,
} from "./proxy";

describe("which sources get a proxy", () => {
  it("only sources larger than 960×540 on either side, in either orientation", () => {
    expect(needsProxy(3840, 2160)).toBe(true);
    expect(needsProxy(1920, 1080)).toBe(true);
    expect(needsProxy(1080, 1920)).toBe(true);
    expect(needsProxy(1280, 720)).toBe(true);
    expect(needsProxy(960, 540)).toBe(false);
    expect(needsProxy(540, 960)).toBe(false);
    expect(needsProxy(640, 360)).toBe(false);
    expect(needsProxy(960, 600)).toBe(true);
    expect(needsProxy(1000, 400)).toBe(true);
  });
});

describe("proxy size", () => {
  it("fits the box with the aspect ratio kept, sides even", () => {
    expect(proxySize(3840, 2160)).toEqual({ width: 960, height: 540 });
    expect(proxySize(1920, 1080)).toEqual({ width: 960, height: 540 });
    expect(proxySize(4096, 2160)).toEqual({ width: 960, height: 506 });
    expect(proxySize(1080, 1920)).toEqual({ width: 540, height: 960 });
    expect(proxySize(1920, 800)).toEqual({ width: 960, height: 400 });
    expect(proxySize(1440, 1080)).toEqual({ width: 720, height: 540 });
  });

  it("keeps the ratio to under one proxy pixel for many sizes", () => {
    for (let w = 962; w <= 8192; w += 37)
      for (const h of [541, 720, 1080, 1440, 2160, 3000]) {
        const size = proxySize(w, h);
        expect(size.width % 2).toBe(0);
        expect(size.height % 2).toBe(0);
        expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(960);
        expect(Math.min(size.width, size.height)).toBeLessThanOrEqual(540);
        // Each side within one pixel of the exact scale: the ratio is kept to under a pixel.
        const landscape = w >= h;
        const fit = Math.min(1, (landscape ? 960 : 540) / w, (landscape ? 540 : 960) / h);
        expect(Math.abs(size.width - w * fit)).toBeLessThanOrEqual(1);
        expect(Math.abs(size.height - h * fit)).toBeLessThanOrEqual(1);
      }
  });

  it("fits another box: a reverse copy keeps 1080p (S9.5)", () => {
    expect(proxySize(3840, 2160, REVERSE_BOX)).toEqual({ width: 1920, height: 1080 });
    expect(proxySize(2160, 3840, REVERSE_BOX)).toEqual({ width: 1080, height: 1920 });
    expect(proxySize(1920, 1080, REVERSE_BOX)).toEqual({ width: 1920, height: 1080 });
    expect(proxySize(1280, 720, REVERSE_BOX)).toEqual({ width: 1280, height: 720 });
  });

  it("does not grow a frame inside the box", () => {
    expect(proxySize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(proxySize(641, 361)).toEqual({ width: 642, height: 362 });
  });
});

describe("encoder settings", () => {
  it("0.3 bits per pixel per frame, High profile first", () => {
    expect(proxyBitrate({ width: 960, height: 540 }, 60)).toBe(9_331_200);
    expect(proxyBitrate({ width: 960, height: 540 }, NaN)).toBe(4_665_600);
    const configs = proxyEncoderConfigs({ width: 960, height: 540 }, 59.94);
    expect(configs.map((c) => c.codec)).toEqual(["avc1.640028", "avc1.4D4028", "avc1.42E028"]);
    expect(configs[0]).toMatchObject({ width: 960, height: 540, framerate: 59.94 });
  });
});

describe("keyframe spacing", () => {
  const packets = (keys: string, fps = 60) =>
    [...keys].map((c, i) => ({ timestamp: i / fps, key: c === "K" }));

  it("all-intra only when every packet read is a key packet", () => {
    expect(isAllIntra([true, true, true])).toBe(true);
    expect(isAllIntra([true, false, true])).toBe(false);
    expect(isAllIntra([])).toBe(false);
  });

  it("the longest gap between keyframes", () => {
    expect(longestKeyGap(packets("KKKK"))).toBeCloseTo(1 / 60);
    expect(longestKeyGap(packets("K" + "d".repeat(119) + "K" + "d".repeat(59)))).toBeCloseTo(2);
    // One keyframe among 3 s of packets: at least the span read.
    expect(longestKeyGap(packets("K" + "d".repeat(179)))).toBeCloseTo(179 / 60);
    expect(longestKeyGap([])).toBe(0);
  });
});
