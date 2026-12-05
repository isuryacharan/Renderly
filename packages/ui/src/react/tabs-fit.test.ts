import { describe, expect, it } from "vitest";
import { fitTabs } from "./tabs-fit";

const base = { widths: [50, 60, 70, 80], gap: 10, more: 40, current: 0 };

describe("fitTabs", () => {
  it("shows every tab when they fit, without room for More", () => {
    // 50 + 60 + 70 + 80 + 3 gaps = 290.
    expect(fitTabs({ ...base, available: 290 })).toEqual([0, 1, 2, 3]);
  });

  it("keeps room for More when some do not fit", () => {
    // Room 289 - 40 = 249: 50, 60, 70 with two gaps = 200; adding 80 = 290.
    expect(fitTabs({ ...base, available: 289 })).toEqual([0, 1, 2]);
    // Room 160 - 40 = 120: 50 and 60 with a gap = 120.
    expect(fitTabs({ ...base, available: 160 })).toEqual([0, 1]);
  });

  it("always shows the current tab, in place of the last ones", () => {
    // Room 120: 50 + 10 + 80 = 140 does not fit, so only the current tab.
    expect(fitTabs({ ...base, available: 160, current: 3 })).toEqual([3]);
    // Room 160: 50 + 10 + 80 = 140 fits, 60 more does not.
    expect(fitTabs({ ...base, available: 200, current: 3 })).toEqual([0, 3]);
  });

  it("shows the current tab even when nothing fits", () => {
    expect(fitTabs({ ...base, available: 10, current: 2 })).toEqual([2]);
    expect(fitTabs({ ...base, available: 10, current: 0 })).toEqual([0]);
  });

  it("returns tabs in their order", () => {
    const shown = fitTabs({ ...base, available: 240, current: 2 });
    expect(shown).toEqual([...shown].sort((a, b) => a - b));
  });
});
