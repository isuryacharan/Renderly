import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FLICKS_PER_SECOND, type FrameText, type GraphText } from "@renderly/core";
import { captionStyleFromItem, type CaptionStyleItemData } from "./caption-styles";
import { TextLayouts } from "./text-layouts";
import { frameTextFor, placedTransform } from "./text-scene";
import { IDENTITY } from "./timeline";

const DIR = join(import.meta.dirname, "..", "..", "..", "packs", "builtin", "captions", "styles");

describe("caption style items", () => {
  const items = readdirSync(DIR).map(
    (file) =>
      JSON.parse(readFileSync(join(DIR, file), "utf8")) as CaptionStyleItemData & { id: string },
  );

  it("turns each built-in style into core's style data, seconds into flicks", () => {
    expect(items.length).toBe(6);
    for (const item of items) {
      const style = captionStyleFromItem(item);
      expect(style.words.length).toBe(item.words?.length ?? 0);
      for (const [i, word] of (item.words ?? []).entries())
        if (word.duration !== undefined)
          expect(style.words[i]?.duration).toBe(Math.round(word.duration * FLICKS_PER_SECOND));
      if (item.pageIn)
        expect(style.pageIn?.duration).toBe(Math.round(item.pageIn.duration * FLICKS_PER_SECOND));
    }
  });

  it("places a caption by its style and leaves other texts where their clip puts them", () => {
    const style = captionStyleFromItem(items.find((i) => i.id === "lower-third")!);
    const frame = { caption: { placement: style.placement } } as FrameText;
    const size = { width: 1920, height: 1080 };
    const placed = placedTransform(frame, { width: 960, height: 108 }, IDENTITY, size);
    // 960 px fits within 60% of 1920 (1152): its left edge 6% in, its bottom 8% up.
    expect(placed.scaleX).toBe(1);
    expect(placed.x).toBeCloseTo(-0.5 + 0.06 + 0.25, 9);
    expect(placed.y).toBeCloseTo(0.5 - 0.08 - 0.05, 9);
    expect(placedTransform({} as FrameText, { width: 960, height: 108 }, IDENTITY, size)).toBe(
      IDENTITY,
    );
  });

  it("draws a caption in the style item given by key, only the pinned copy", () => {
    const karaoke = items.find((i) => i.id === "karaoke")!;
    const S = FLICKS_PER_SECOND;
    const key = "test.captions/karaoke@1.0.0";
    const text = (hash: string): GraphText => ({
      content: "",
      style: captionStyleFromItem({}).base as unknown as GraphText["style"],
      runs: [],
      boxMode: "auto",
      width: 960,
      duration: 2 * S,
      caption: {
        words: [
          { start: 0, end: S / 2, text: "Hello" },
          { start: S / 2, end: S, text: "there" },
        ],
        in: 0,
        timing: { duration: 2 * S, span: 2 * S },
        item: { key, hash },
      },
    });
    const size = { width: 1920, height: 1080 };
    const layouts = new TextLayouts();
    const at = (hash: string) =>
      JSON.stringify(frameTextFor(text(hash), S / 4, size, layouts.captionStyle));
    const plain = at("sha256-a");
    layouts.setItem(key, { type: "captionStyle", hash: "sha256-a", def: karaoke });
    const styled = at("sha256-a");
    expect(styled).not.toBe(plain);
    expect(JSON.parse(styled).caption.animators.length).toBe(karaoke.words?.length);
    // Another copy than the pinned one is not drawn; an app pack (no pin) takes any copy.
    expect(at("sha256-b")).not.toBe(styled);
    expect(JSON.parse(at("")).caption.animators.length).toBe(karaoke.words?.length);
    // An item of another type under the key is not a caption style.
    layouts.setItem(key, { type: "textAnimation", hash: "sha256-a", def: karaoke });
    expect(JSON.parse(at("sha256-a")).caption.animators.length).toBe(0);
  });
});
