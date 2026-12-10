import { describe, expect, it } from "vitest";
import { freeName, safeName } from "./save";

describe("download names", () => {
  it("keeps a plain name and replaces characters no system allows", () => {
    expect(safeName("Holiday edit.mp4")).toBe("Holiday edit.mp4");
    expect(safeName('a/b\\c:d*e?f"g<h>i|j.mp4')).toBe("a_b_c_d_e_f_g_h_i_j.mp4");
    expect(safeName("  ")).toBe("export");
  });

  it("numbers a name already taken, before the extension", () => {
    expect(freeName("cut.mp4", new Set())).toBe("cut.mp4");
    expect(freeName("cut.mp4", new Set(["cut.mp4"]))).toBe("cut (2).mp4");
    expect(freeName("cut.mp4", new Set(["cut.mp4", "cut (2).mp4"]))).toBe("cut (3).mp4");
    expect(freeName("notes", new Set(["notes"]))).toBe("notes (2)");
  });
});
