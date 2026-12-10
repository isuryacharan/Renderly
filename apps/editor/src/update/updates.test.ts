import { describe, expect, it } from "vitest";
import { updateStep, type UpdateSituation } from "./updates";

const at = (s: Partial<UpdateSituation>): UpdateSituation => ({
  waiting: true,
  projectHere: false,
  projectsElsewhere: 0,
  moment: "noticed",
  ...s,
});

describe("updateStep", () => {
  it("does nothing without a waiting version", () => {
    for (const moment of ["home", "hidden", "chosen", "noticed"] as const)
      expect(updateStep(at({ waiting: false, moment }))).toBe("none");
  });

  it("never applies by itself while a project is open in this tab", () => {
    for (const moment of ["home", "hidden", "noticed"] as const)
      expect(updateStep(at({ projectHere: true, moment }))).toBe("offer");
  });

  it("never applies while a project is open in another tab, even when asked", () => {
    for (const moment of ["home", "hidden", "noticed"] as const)
      expect(updateStep(at({ projectsElsewhere: 1, moment }))).toBe("offer");
    expect(updateStep(at({ projectsElsewhere: 2, moment: "chosen" }))).toBe("blocked");
    expect(updateStep(at({ projectsElsewhere: 1, projectHere: true, moment: "chosen" }))).toBe(
      "blocked",
    );
  });

  it("applies when the person chooses to, the project here being saved first", () => {
    expect(updateStep(at({ projectHere: true, moment: "chosen" }))).toBe("apply");
    expect(updateStep(at({ moment: "chosen" }))).toBe("apply");
  });

  it("applies by itself on the home screen or a hidden tab with no project open anywhere", () => {
    expect(updateStep(at({ moment: "home" }))).toBe("apply");
    expect(updateStep(at({ moment: "hidden" }))).toBe("apply");
    // Merely noticing it (the page is in use) only offers it.
    expect(updateStep(at({ moment: "noticed" }))).toBe("offer");
  });
});
