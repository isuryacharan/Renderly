import { describe, expect, it } from "vitest";
import {
  LAYOUT_KEY,
  LAYOUT_KEY_V1,
  LAYOUT_PRESETS,
  LayoutStore,
  MAX_SAVED,
  parseLayoutSettings,
  upgradeV1,
} from "./layouts";

function memoryStorage(seed: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(seed));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

describe("layout settings", () => {
  it("upgrade version 1's sizes, with both panels shown", () => {
    expect(upgradeV1({ library: 344, inspector: 384, timeline: 312 })).toEqual({
      version: 2,
      current: {
        library: 344,
        inspector: 384,
        timeline: 312,
        showLibrary: true,
        showInspector: true,
        scopes: 320,
        showScopes: false,
      },
      saved: [],
    });
    expect(upgradeV1(null).current).toEqual(LAYOUT_PRESETS.edit);
    // A broken size takes the default; an out-of-range one is clamped.
    expect(upgradeV1({ library: "wide", inspector: 9999 }).current).toMatchObject({
      library: 280,
      inspector: 640,
    });
  });

  it("prefer version 2 and drop broken saved layouts", () => {
    const parsed = parseLayoutSettings(
      {
        version: 2,
        current: { ...LAYOUT_PRESETS.colour },
        saved: [
          { name: "  My   grade ", layout: { ...LAYOUT_PRESETS.colour } },
          { name: "My grade", layout: {} },
          { name: 4 },
          null,
          { name: "", layout: {} },
        ],
      },
      { library: 500 },
    );
    expect(parsed.current).toEqual(LAYOUT_PRESETS.colour);
    expect(parsed.saved).toEqual([{ name: "My grade", layout: LAYOUT_PRESETS.colour }]);
  });
});

describe("LayoutStore", () => {
  it("reads version 1, then keeps everything under version 2 across a reload", () => {
    const storage = memoryStorage({
      [LAYOUT_KEY_V1]: JSON.stringify({ library: 300, inspector: 320, timeline: 280 }),
    });
    const store = new LayoutStore(storage);
    expect(store.current.library).toBe(300);
    expect(store.matching()).toBeNull();
    store.applyPreset("colour");
    expect(store.matching()).toBe("colour");
    store.set({ timeline: 240 });
    expect(store.matching()).toBeNull();
    expect(store.save("Grade, short timeline")).toEqual({ ok: true });
    store.applyPreset("vertical");
    const again = new LayoutStore(storage);
    expect(again.matching()).toBe("vertical");
    expect(again.saved.map((s) => s.name)).toEqual(["Grade, short timeline"]);
    expect(again.applySaved("Grade, short timeline")).toBe(true);
    expect(again.current).toEqual({ ...LAYOUT_PRESETS.colour, timeline: 240 });
    expect(JSON.parse(storage.getItem(LAYOUT_KEY) ?? "").version).toBe(2);
  });

  it("replaces a layout saved under the same name, refuses an empty name and a 21st", () => {
    const store = new LayoutStore(memoryStorage());
    expect(store.save("   ")).toMatchObject({ ok: false });
    store.save("A");
    store.set({ library: 400 });
    store.save("A");
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]?.layout.library).toBe(400);
    for (let i = 1; i < MAX_SAVED; i++) store.save(`L${i}`);
    expect(store.saved).toHaveLength(MAX_SAVED);
    expect(store.save("One more")).toMatchObject({ ok: false });
    // Replacing one that exists is still allowed at the limit.
    expect(store.save("A")).toEqual({ ok: true });
    store.remove("A");
    expect(store.saved).toHaveLength(MAX_SAVED - 1);
  });

  it("hides and shows side panels, and the presets differ", () => {
    const store = new LayoutStore(memoryStorage());
    store.set({ showLibrary: false });
    expect(store.current.showLibrary).toBe(false);
    const presets = Object.values(LAYOUT_PRESETS).map((p) => JSON.stringify(p));
    expect(new Set(presets).size).toBe(presets.length);
  });

  it("reads layouts stored before the scopes with the scopes hidden; Colour shows them", () => {
    const old = {
      library: 300,
      inspector: 320,
      timeline: 260,
      showLibrary: true,
      showInspector: true,
    };
    const store = new LayoutStore(
      memoryStorage({ [LAYOUT_KEY]: JSON.stringify({ version: 2, current: old, saved: [] }) }),
    );
    expect(store.current.showScopes).toBe(false);
    expect(store.current.scopes).toBe(LAYOUT_PRESETS.edit.scopes);
    store.applyPreset("colour");
    expect(store.current.showScopes).toBe(true);
    expect(store.matching()).toBe("colour");
    store.set({ scopes: 10_000 });
    expect(store.current.scopes).toBeLessThanOrEqual(640);
  });

  it("has a captions preset: a wide library, no inspector, a medium timeline", () => {
    const store = new LayoutStore(memoryStorage());
    store.applyPreset("captions");
    expect(store.matching()).toBe("captions");
    expect(store.current.showLibrary).toBe(true);
    expect(store.current.showInspector).toBe(false);
    expect(store.current.library).toBeGreaterThan(LAYOUT_PRESETS.edit.library);
    expect(store.current.timeline).toBeLessThan(LAYOUT_PRESETS.edit.timeline);
    expect(store.current.timeline).toBeGreaterThan(LAYOUT_PRESETS.colour.timeline);
  });
});
