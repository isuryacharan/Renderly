import { describe, expect, it } from "vitest";
import { actionLabel, englishKeys, t } from "./index";
import { areas } from "./en";

describe("message catalogue", () => {
  it("keeps every area's keys under its own prefix, so no two areas share a key", () => {
    const seen = new Set<string>();
    for (const [area, messages] of Object.entries(areas)) {
      for (const key of Object.keys(messages)) {
        expect(key.startsWith(`${area}.`), `${key} is in the ${area} area`).toBe(true);
        expect(seen.has(key), `${key} is defined twice`).toBe(false);
        seen.add(key);
      }
    }
    expect(seen.size).toBe(englishKeys.length);
  });

  it("has no empty messages and balanced placeholders", () => {
    for (const messages of Object.values(areas))
      for (const [key, message] of Object.entries(messages)) {
        const forms = typeof message === "string" ? [message] : Object.values(message);
        for (const form of forms as string[]) {
          expect(form.trim().length, key).toBeGreaterThan(0);
          expect((form.match(/\{/g) ?? []).length, key).toBe((form.match(/\}/g) ?? []).length);
        }
      }
  });

  it("fills placeholders and picks plural forms", () => {
    expect(t("app.error.title")).toBe("Something went wrong");
    expect(t("app.hud.fps", { fps: 59.6 })).toBe("59.6 fps");
    expect(t("app.hud.dropped", { count: 1 })).toBe("1 dropped frame");
    expect(t("app.hud.dropped", { count: 3 })).toBe("3 dropped frames");
  });

  it("keeps action labels in English until a locale translates them", () => {
    expect(actionLabel("edit.undo", "Undo")).toBe("Undo");
  });
});
