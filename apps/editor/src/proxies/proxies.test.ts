import { describe, expect, it } from "vitest";
import { LagWatch, proxySuggestion } from "./proxies";
import { parseProxySettings, proxiesOn, setProxiesOn, withProxies } from "./settings";

const memory = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

describe("proxy settings", () => {
  it("reads only well-formed settings, keeping projects switched on", () => {
    expect(parseProxySettings(null)).toEqual({ version: 1, on: {} });
    expect(parseProxySettings("nonsense")).toEqual({ version: 1, on: {} });
    expect(parseProxySettings('{"version":2,"on":{"a":true}}')).toEqual({ version: 1, on: {} });
    expect(parseProxySettings('{"version":1,"on":["a"]}')).toEqual({ version: 1, on: {} });
    expect(parseProxySettings('{"version":1,"on":{"a":true,"b":false,"c":1}}')).toEqual({
      version: 1,
      on: { a: true },
    });
  });

  it("switches one project without touching the others", () => {
    const storage = memory();
    setProxiesOn("p1", true, storage);
    setProxiesOn("p2", true, storage);
    setProxiesOn("p1", false, storage);
    expect(proxiesOn("p1", storage)).toBe(false);
    expect(proxiesOn("p2", storage)).toBe(true);
    expect(withProxies({ version: 1, on: { a: true } }, "a", false)).toEqual({
      version: 1,
      on: {},
    });
  });
});

describe("the suggestion", () => {
  const base = { on: false, dismissed: false, lagging: false };
  it("long-GOP footage on the timeline without a proxy", () => {
    expect(proxySuggestion({ ...base, candidates: [{ longestGap: 2 }] })).toBe("long-gop");
    expect(proxySuggestion({ ...base, candidates: [{ longestGap: 0.5 }] })).toBe(null);
    expect(proxySuggestion({ ...base, candidates: [{ longestGap: null }] })).toBe(null);
  });
  it("lagging playback wins, while a candidate remains", () => {
    expect(proxySuggestion({ ...base, lagging: true, candidates: [{ longestGap: 2 }] })).toBe(
      "lagging",
    );
    expect(proxySuggestion({ ...base, lagging: true, candidates: [] })).toBe(null);
  });
  it("never once dismissed", () => {
    expect(proxySuggestion({ ...base, dismissed: true, candidates: [{ longestGap: 2 }] })).toBe(
      null,
    );
  });
});

describe("LagWatch", () => {
  it("says so on the second play that struggles, once", () => {
    const watch = new LagWatch();
    const second = (playing: boolean, dropped: number, late = 0) =>
      watch.update({ playing, dropped, late });
    expect(second(true, 0)).toBe(false);
    expect(second(true, 2)).toBe(false); // 2 in a second: fine
    expect(second(true, 6)).toBe(false); // first struggling play
    expect(second(true, 20)).toBe(false); // same play again
    expect(second(false, 0)).toBe(false);
    expect(second(true, 1, 1)).toBe(false);
    expect(second(true, 3, 2)).toBe(true); // second play struggles
    expect(second(false, 0)).toBe(false);
    expect(second(true, 9)).toBe(false); // said once only
  });
});
