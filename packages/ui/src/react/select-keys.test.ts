import { describe, expect, it } from "vitest";
import { moveHighlight, typeahead, type KeyOption } from "./select-keys";

const options: KeyOption[] = [
  { label: "Normal" },
  { label: "Multiply" },
  { label: "Screen", disabled: true },
  { label: "Overlay" },
  { label: "Soft light" },
  { label: "Saturation" },
  { label: "Écran" },
];

describe("select keys", () => {
  it("move one enabled option at a time and stop at the ends", () => {
    expect(moveHighlight(options, 0, "ArrowDown")).toBe(1);
    expect(moveHighlight(options, 1, "ArrowDown")).toBe(3); // skips the disabled one
    expect(moveHighlight(options, 3, "ArrowUp")).toBe(1);
    expect(moveHighlight(options, 6, "ArrowDown")).toBe(6);
    expect(moveHighlight(options, 0, "ArrowUp")).toBe(0);
  });

  it("start from the first or last option when nothing is highlighted", () => {
    expect(moveHighlight(options, -1, "ArrowDown")).toBe(0);
    expect(moveHighlight(options, -1, "ArrowUp")).toBe(6);
  });

  it("go to the ends with Home and End, ten at a time with Page keys", () => {
    expect(moveHighlight(options, 3, "Home")).toBe(0);
    expect(moveHighlight(options, 3, "End")).toBe(6);
    expect(moveHighlight(options, 0, "PageDown")).toBe(6);
    expect(moveHighlight(options, 6, "PageUp")).toBe(0);
    const first = [{ label: "a", disabled: true }, { label: "b" }, { label: "c", disabled: true }];
    expect(moveHighlight(first, -1, "Home")).toBe(1);
    expect(moveHighlight(first, -1, "End")).toBe(1);
  });

  it("ignore other keys and lists with nothing enabled", () => {
    expect(moveHighlight(options, 0, "x")).toBeNull();
    expect(moveHighlight([{ label: "a", disabled: true }], 0, "ArrowDown")).toBeNull();
    expect(moveHighlight([], -1, "Home")).toBeNull();
  });

  it("find the next option starting with a typed letter, wrapping round", () => {
    expect(typeahead(options, 0, "s")).toBe(4); // Screen is disabled
    expect(typeahead(options, 4, "s")).toBe(5);
    expect(typeahead(options, 5, "s")).toBe(4);
    expect(typeahead(options, 0, "S")).toBe(4); // case aside
  });

  it("cycle through options of one letter when it is typed again", () => {
    expect(typeahead(options, 4, "ss")).toBe(5);
    expect(typeahead(options, 5, "sss")).toBe(4);
  });

  it("match a longer search from the current option, accents aside", () => {
    expect(typeahead(options, 4, "so")).toBe(4);
    expect(typeahead(options, 4, "sa")).toBe(5);
    expect(typeahead(options, 0, "ec")).toBe(6);
    expect(typeahead(options, 0, "ov")).toBe(3);
  });

  it("find nothing for a search no label starts with", () => {
    expect(typeahead(options, 0, "z")).toBeNull();
    expect(typeahead(options, 0, "scr")).toBeNull(); // only a disabled one matches
    expect(typeahead(options, 0, " ")).toBeNull();
  });
});
