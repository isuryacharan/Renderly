import { describe, expect, it } from "vitest";
import { DEFAULT_SCOPES, SCOPES_KEY, ScopeChoice, parseScopes } from "./settings";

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

describe("scope choice", () => {
  it("reads anything it does not understand as the default, and keeps the panel's order", () => {
    expect(parseScopes(null)).toEqual(DEFAULT_SCOPES);
    expect(parseScopes({ version: 2, kinds: ["parade"] })).toEqual(DEFAULT_SCOPES);
    expect(parseScopes({ version: 1, kinds: "parade" })).toEqual(DEFAULT_SCOPES);
    expect(parseScopes({ version: 1, kinds: ["vectorscope", "nonsense", "histogram"] })).toEqual([
      "histogram",
      "vectorscope",
    ]);
    expect(parseScopes({ version: 1, kinds: [] })).toEqual([]);
  });

  it("toggles a scope, tells listeners and keeps the choice across a reload", () => {
    const storage = memoryStorage({ [SCOPES_KEY]: "{broken" });
    const choice = new ScopeChoice(storage);
    expect(choice.current).toEqual(DEFAULT_SCOPES);
    let told = 0;
    const stop = choice.subscribe(() => told++);
    choice.toggle("histogram");
    choice.toggle("waveform");
    stop();
    choice.toggle("parade");
    expect(told).toBe(2);
    expect(choice.current).toEqual(["histogram", "parade", "vectorscope"]);
    expect(new ScopeChoice(storage).current).toEqual(["histogram", "parade", "vectorscope"]);
  });
});
