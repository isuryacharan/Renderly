import { describe, expect, it } from "vitest";
import { href, parseRoute } from "./route";

describe("routes", () => {
  it("reads and writes the store's routes (the web store's deep link lands on a pack)", () => {
    expect(parseRoute("#/store")).toEqual({ name: "store", pack: null });
    expect(parseRoute("#/store/")).toEqual({ name: "store", pack: null });
    expect(parseRoute("#/store/test.credits")).toEqual({ name: "store", pack: "test.credits" });
    expect(href({ name: "store", pack: "community.vhs" })).toBe("#/store/community.vhs");
    expect(parseRoute(href({ name: "store", pack: "a.b-c" }))).toEqual({
      name: "store",
      pack: "a.b-c",
    });
  });

  it("keeps the other routes as they were", () => {
    expect(parseRoute("#/")).toEqual({ name: "home" });
    expect(parseRoute("#/project/browser/my%20film")).toEqual({
      name: "editor",
      place: "browser",
      folder: "my film",
    });
    expect(parseRoute("#/store/a/b")).toEqual({ name: "home" });
  });
});
