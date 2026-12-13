import { describe, expect, it } from "vitest";
import { inspectorTabs, rememberTab, shownTab, storedTab, TAB_KEY } from "./tabs";

const none = { pictures: 0, adjustments: 0, clips: 0, timed: 0, sounding: 0 };

describe("inspector tabs", () => {
  it("show only the groups the selection has", () => {
    // A video clip with sound.
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, timed: 1, sounding: 1 })).toEqual([
      "video",
      "animation",
      "colour",
      "effects",
      "transition",
      "audio",
      "speed",
    ]);
    // An audio clip.
    expect(inspectorTabs({ ...none, timed: 1, sounding: 1 })).toEqual(["audio", "speed"]);
    // An adjustment layer: its amount, its grade and effects; no transition, sound or speed.
    expect(inspectorTabs({ ...none, adjustments: 1, clips: 1 })).toEqual([
      "video",
      "colour",
      "effects",
    ]);
    // A text clip: its Text tab first; no colour, transition, sound or speed.
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, texts: 1 })).toEqual([
      "text",
      "video",
      "animation",
      "effects",
    ]);
    // A null (S7.3): its transform and animation only.
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, nulls: 1 })).toEqual([
      "video",
      "animation",
    ]);
    // A compound clip (S7.2) with sound inside: no transition of its own.
    const compound = { ...none, pictures: 1, clips: 1, timed: 1, sounding: 1, compounds: 1 };
    expect(inspectorTabs(compound)).toEqual([
      "video",
      "animation",
      "colour",
      "effects",
      "audio",
      "speed",
    ]);
    // A generator (S12.1): its Generator tab first; a picture without a transition or speed.
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, generators: 1 })).toEqual([
      "generator",
      "video",
      "animation",
      "colour",
      "effects",
    ]);
    // A camera (S7.4): its viewfinder and camera moves only.
    expect(inspectorTabs({ ...none, clips: 1, cameras: 1 })).toEqual(["video", "animation"]);
    // A shape (S10.3): its parts first; no colour or transition.
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, shapes: 1 })).toEqual([
      "shape",
      "video",
      "animation",
      "effects",
    ]);
    // A text clip with a video clip: what either has.
    expect(inspectorTabs({ ...none, pictures: 2, clips: 2, texts: 1, timed: 1 })).toEqual([
      "text",
      "video",
      "animation",
      "colour",
      "effects",
      "transition",
      "speed",
    ]);
    // Caption clips: their Captions tab; with a video clip, it comes first.
    expect(inspectorTabs({ ...none, captions: 2 })).toEqual(["captions"]);
    expect(inspectorTabs({ ...none, pictures: 1, clips: 1, timed: 1, captions: 1 })[0]).toBe(
      "captions",
    );
    expect(inspectorTabs(none)).toEqual([]);
  });

  it("keep the tab chosen last while the selection has it, else show the first", () => {
    expect(shownTab(["video", "colour", "audio"], "audio")).toBe("audio");
    expect(shownTab(["audio", "speed"], "colour")).toBe("audio");
    expect(shownTab([], "colour")).toBe("video");
  });

  it("remember the tab in storage, ignoring what it does not know", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(storedTab(storage)).toBe("video");
    rememberTab("speed", storage);
    expect(values.get(TAB_KEY)).toBe("speed");
    expect(storedTab(storage)).toBe("speed");
    values.set(TAB_KEY, "toString");
    expect(storedTab(storage)).toBe("video");
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(storedTab(broken)).toBe("video");
    expect(() => rememberTab("audio", broken)).not.toThrow();
  });
});
