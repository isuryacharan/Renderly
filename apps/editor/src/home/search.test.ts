import { describe, expect, it } from "vitest";
import { fold, matchProjects } from "./search";

const names = [
  "Café trip",
  "Holiday edit",
  "Wedding: final cut",
  "holiday B-roll",
  "Trip to Ōsaka",
];
const find = (query: string) => matchProjects(names, query, (n) => n);

describe("finding projects by name", () => {
  it("lists every project for an empty or blank query, in their order", () => {
    expect(find("")).toEqual(names);
    expect(find("   ")).toEqual(names);
  });

  it("matches every word in any order, ignoring case and accents", () => {
    expect(find("holiday")).toEqual(["Holiday edit", "holiday B-roll"]);
    expect(find("cafe")).toEqual(["Café trip"]);
    expect(find("TRIP")).toEqual(["Café trip", "Trip to Ōsaka"]);
    expect(find("osaka trip")).toEqual(["Trip to Ōsaka"]);
    expect(find("final wed")).toEqual(["Wedding: final cut"]);
    expect(find("b-roll")).toEqual(["holiday B-roll"]);
  });

  it("finds nothing when a word is missing", () => {
    expect(find("holiday wedding")).toEqual([]);
    expect(find("zzz")).toEqual([]);
  });

  it("folds names for comparing", () => {
    expect(fold("  Ünïcode   Name ")).toBe("unicode name");
  });
});
