// Field paths walk only a value's own fields (security review, finding H1): a path from a project
// file or a command can never reach `Object.prototype`.

import { afterEach, describe, expect, it } from "vitest";
import { getPath, hasPath, safePath, setPath } from "./paths";
import { baseStyleAt, keyedStyle } from "./text";

const proto = Object.prototype as unknown as Record<string, unknown>;

afterEach(() => {
  // A failing check must not leave the pollution behind for the other tests.
  delete proto["polluted"];
});

describe("field paths", () => {
  it("read and write own fields and list elements", () => {
    const value = { style: { strokes: [{ width: 2 }] } };
    expect(getPath(value, "style.strokes.0.width")).toBe(2);
    expect(setPath(value, "style.strokes.0.width", 5)).toBe(true);
    expect(value.style.strokes[0]?.width).toBe(5);
    expect(hasPath(value, "style.strokes.0.width")).toBe(true);
  });

  it("refuse names that reach a prototype", () => {
    for (const path of [
      "__proto__.polluted",
      "a.__proto__.polluted",
      "constructor.prototype.polluted",
      "a.constructor.prototype.polluted",
      "__proto__",
    ]) {
      expect(safePath(path)).toBe(false);
      expect(setPath({ a: {} }, path, 1)).toBe(false);
      expect(hasPath({ a: {} }, path)).toBe(false);
      expect(getPath({ a: {} }, path)).toBeUndefined();
    }
    expect(proto["polluted"]).toBeUndefined();
  });

  it("do not walk inherited fields", () => {
    expect(hasPath({}, "toString")).toBe(false);
    expect(hasPath({ a: {} }, "a.toString")).toBe(false);
    expect(setPath({ a: {} }, "hasOwnProperty.x", 1)).toBe(false);
  });

  it("a text's keys from a project file cannot pollute Object.prototype", () => {
    const text = {
      style: { size: 10 },
      keys: { "style.__proto__.polluted": [{ t: 0, v: 5, ease: "linear" }] },
    } as unknown as Parameters<typeof baseStyleAt>[0];
    keyedStyle(text, 0);
    baseStyleAt(text, 0);
    expect(proto["polluted"]).toBeUndefined();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});
