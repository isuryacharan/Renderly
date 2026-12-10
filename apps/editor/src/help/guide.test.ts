import { newProject, ProjectStore, ViewStore } from "@renderly/core";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helpActions } from "../actions/help-actions";
import { Actions, type ActionContext } from "../actions/registry";
import { DEFAULT_GUIDE, GUIDE_PAGES, guideAddress, guidePageUrl } from "./guide";

const root = join(import.meta.dirname, "..", "..", "..", "..");

function actionsWith(url: (topic: keyof typeof GUIDE_PAGES) => string | null) {
  const ctx: ActionContext = {
    store: new ProjectStore(newProject("Help")),
    view: new ViewStore(),
    readOnly: false,
    timeline: null,
    link: null,
    bin: null,
    viewer: null,
    showShortcuts: () => {},
    navigateHome: () => {},
  };
  const actions = new Actions(ctx);
  actions.register(helpActions(url));
  return actions;
}

afterEach(() => vi.unstubAllGlobals());

describe("user guide pages", () => {
  it("every page the app links to is in docs/guide/", () => {
    for (const page of Object.values(GUIDE_PAGES))
      expect(existsSync(join(root, "docs", "guide", `${page}.md`)), page).toBe(true);
  });

  it("a folder address gets the page's Markdown file; a {page} address gets the name", () => {
    expect(guidePageUrl("https://example.org/docs/guide/", "export")).toBe(
      "https://example.org/docs/guide/export.md",
    );
    expect(guidePageUrl("https://example.org/docs/guide", "text")).toBe(
      "https://example.org/docs/guide/text-and-captions.md",
    );
    expect(guidePageUrl("https://example.org/help/{page}.html", "index")).toBe(
      "https://example.org/help/README.html",
    );
  });

  it("a build that sets no address links to the guide on GitHub", () => {
    expect(guideAddress(undefined)).toBe(DEFAULT_GUIDE);
    expect(guidePageUrl(guideAddress(undefined), "text")).toBe(
      "https://github.com/isuryacharan/Renderly/blob/main/docs/guide/text-and-captions.md",
    );
    expect(guidePageUrl(guideAddress(undefined), "index")).toBe(
      "https://github.com/isuryacharan/Renderly/blob/main/docs/guide/README.md",
    );
  });

  it("a build's own address overrides the default", () => {
    const mirror = guideAddress("https://mirror.example.org/renderly/guide/");
    expect(guidePageUrl(mirror, "export")).toBe(
      "https://mirror.example.org/renderly/guide/export.md",
    );
  });

  it("an empty address turns the links off", () => {
    expect(guideAddress("")).toBeUndefined();
    expect(guideAddress("  ")).toBeUndefined();
    expect(guidePageUrl(guideAddress(""), "index")).toBeNull();
  });

  it("no address, or one that is not http(s), gives no page", () => {
    expect(guidePageUrl(undefined, "index")).toBeNull();
    expect(guidePageUrl("", "index")).toBeNull();
    expect(guidePageUrl("javascript:alert(1)//", "index")).toBeNull();
    expect(guidePageUrl("not a url", "index")).toBeNull();
  });
});

describe("help actions", () => {
  it("are off with a reason when the build has no guide", () => {
    const actions = actionsWith(() => null);
    expect(actions.isEnabled("help.guide")).toBe(false);
    expect(actions.whyDisabled("help.guide")).toMatch(/no address for the user guide/);
    expect(actions.run("help.guide")).toBe(false);
  });

  it("open the topic's page in a new tab", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    const actions = actionsWith((topic) => guidePageUrl("https://example.org/guide/", topic));
    expect(actions.whyDisabled("help.guideExport")).toBeNull();
    expect(actions.run("help.guideExport")).toBe(true);
    expect(open).toHaveBeenCalledWith(
      "https://example.org/guide/export.md",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("have no default keys", () => {
    for (const action of helpActions(() => null)) expect(action.keys).toBeUndefined();
  });
});
