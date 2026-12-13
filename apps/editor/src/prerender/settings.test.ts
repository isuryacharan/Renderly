import { describe, expect, it } from "vitest";
import { autoRender, parseAutoRender, PRERENDER_SETTINGS_KEY, setAutoRender } from "./settings";

const memory = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

describe("automatic rendering", () => {
  it("is on until turned off, and off in an automated browser until turned on", () => {
    const store = memory();
    expect(autoRender(store, false)).toBe(true);
    expect(autoRender(store, true)).toBe(false);
    setAutoRender(false, store);
    expect(autoRender(store, false)).toBe(false);
    setAutoRender(true, store);
    expect(autoRender(store, true)).toBe(true);
    expect(JSON.parse(store.getItem(PRERENDER_SETTINGS_KEY) ?? "")).toEqual({
      version: 1,
      auto: true,
    });
  });

  it("reads anything it does not know as no choice", () => {
    for (const text of [null, "", "{", "null", '{"version":2,"auto":false}', '{"version":1}'])
      expect(parseAutoRender(text)).toBeNull();
  });
});
