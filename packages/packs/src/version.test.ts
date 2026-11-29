import { describe, expect, it } from "vitest";
import { compareVersions, parseRange, parseVersion, satisfies } from "./index";

describe("versions", () => {
  it("parses MAJOR.MINOR.PATCH only", () => {
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
    for (const bad of ["1.2", "01.2.3", "1.2.3-beta", "1.2.3+build", "v1.2.3", "1.2.3.4", ""])
      expect(parseVersion(bad)).toBeNull();
    expect(compareVersions([1, 10, 0], [1, 9, 9])).toBeGreaterThan(0);
  });

  it.each([
    [">=1.0", "1.0.0", true],
    [">=1.0", "0.9.9", false],
    [">1.2.3", "1.2.3", false],
    ["<2", "1.99.0", true],
    ["<2", "2.0.0", false],
    ["<=1.4", "1.4.0", true],
    ["1.2.3", "1.2.3", true],
    ["=1.2.3", "1.2.4", false],
    ["^1.2", "1.9.0", true],
    ["^1.2", "2.0.0", false],
    ["^1.2", "1.1.0", false],
    ["~1.2", "1.2.9", true],
    ["~1.2", "1.3.0", false],
    [">=1.2 <1.5", "1.4.0", true],
    [">=1.2 <1.5", "1.5.0", false],
  ])("%s accepts %s: %s", (range, version, expected) => {
    const parsed = parseRange(range);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(satisfies(parseVersion(version)!, parsed.range)).toBe(expected);
  });

  it("refuses ranges it cannot read", () => {
    for (const bad of ["", "latest", ">= 1.0", "1.x", "*"]) expect(parseRange(bad).ok).toBe(false);
  });
});
