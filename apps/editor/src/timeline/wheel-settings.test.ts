import { describe, expect, it } from "vitest";
import {
  DEFAULT_WHEEL,
  parseWheelSettings,
  trackChoices,
  WHEEL_STORAGE_KEY,
  WheelStore,
  withZoom,
} from "./wheel-settings";

/** A localStorage stand-in. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

describe("wheel settings", () => {
  it("default to Ctrl, Cmd or Alt zooming and Shift scrolling the tracks", () => {
    expect(DEFAULT_WHEEL).toEqual({ version: 1, zoom: "mod-alt", tracks: "shift" });
    expect(parseWheelSettings(null)).toEqual(DEFAULT_WHEEL);
  });

  it("keep valid settings and refuse anything else", () => {
    expect(parseWheelSettings({ version: 1, zoom: "shift", tracks: "alt" })).toEqual({
      version: 1,
      zoom: "shift",
      tracks: "alt",
    });
    expect(parseWheelSettings({ version: 2, zoom: "shift", tracks: "alt" })).toEqual(DEFAULT_WHEEL);
    expect(parseWheelSettings({ version: 1, zoom: "hyper", tracks: "alt" })).toEqual(DEFAULT_WHEEL);
    expect(parseWheelSettings({ version: 1, zoom: "alt", tracks: "mod-alt" })).toEqual(
      DEFAULT_WHEEL,
    );
    // Two choices sharing a modifier: one could never be used.
    expect(parseWheelSettings({ version: 1, zoom: "mod-alt", tracks: "alt" })).toEqual(
      DEFAULT_WHEEL,
    );
  });

  it("move the tracks modifier off a zoom one that takes it", () => {
    expect(trackChoices("mod-alt")).toEqual(["shift"]);
    expect(trackChoices("shift")).toEqual(["alt", "mod"]);
    expect(withZoom(DEFAULT_WHEEL, "shift")).toEqual({ version: 1, zoom: "shift", tracks: "alt" });
    expect(withZoom({ version: 1, zoom: "shift", tracks: "mod" }, "alt").tracks).toBe("mod");
    expect(withZoom({ version: 1, zoom: "shift", tracks: "alt" }, "mod-alt").tracks).toBe("shift");
  });

  it("survive a new store over the same storage, as after a reload", () => {
    const storage = memoryStorage();
    const store = new WheelStore(storage);
    let told = 0;
    store.subscribe(() => told++);
    expect(store.set({ version: 1, zoom: "alt", tracks: "shift" })).toBe(true);
    expect(told).toBe(1);
    expect(JSON.parse(storage.getItem(WHEEL_STORAGE_KEY) ?? "null")).toEqual({
      version: 1,
      zoom: "alt",
      tracks: "shift",
    });
    expect(new WheelStore(storage).get()).toEqual({ version: 1, zoom: "alt", tracks: "shift" });
    storage.setItem(WHEEL_STORAGE_KEY, "not json");
    store.reload();
    expect(store.get()).toEqual(DEFAULT_WHEEL);
  });
});
