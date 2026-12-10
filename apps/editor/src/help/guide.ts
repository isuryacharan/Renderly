// Where the user guide is (R.4, docs/decisions/0027-user-guide.md). The guide is the
// Markdown in docs/guide/; the app does not ship it. By default the help links open its pages in
// the public repository on GitHub, which shows Markdown as pages (owner, 2026-12-10). A build can
// set another address with `VITE_RENDERLY_GUIDE_URL` (a fork or a mirror): a folder whose
// `<page>.md` files are the guide's pages, or an address with `{page}` where the page's name goes
// (for a site that serves the guide as HTML: `https://example.org/guide/{page}.html`). Set to an
// empty string, it turns the help links off; they then say why.

/** The guide's pages, by topic: each is `docs/guide/<page>.md`. */
export const GUIDE_PAGES = {
  index: "README",
  start: "getting-started",
  timeline: "timeline",
  colour: "colour",
  audio: "audio",
  text: "text-and-captions",
  export: "export",
  storage: "storage",
  shortcuts: "shortcuts",
} as const;

export type GuideTopic = keyof typeof GUIDE_PAGES;

/** The guide's address when a build sets none: the repository's docs/guide/ on GitHub. */
export const DEFAULT_GUIDE =
  "https://github.com/isuryacharan/Renderly/blob/main/docs/guide/{page}.md";

/** The address of a topic's page under `base`, or null when there is no usable base. */
export function guidePageUrl(base: string | undefined, topic: GuideTopic): string | null {
  if (!base) return null;
  const page = GUIDE_PAGES[topic];
  const address = base.includes("{page}")
    ? base.replaceAll("{page}", page)
    : `${base}${base.endsWith("/") ? "" : "/"}${page}.md`;
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The guide address for a build's `VITE_RENDERLY_GUIDE_URL`: the default when it is not set,
 * none when it is set to an empty string, otherwise its value.
 */
export function guideAddress(setting: string | undefined): string | undefined {
  if (setting === undefined) return DEFAULT_GUIDE;
  return setting.trim() || undefined;
}

/** The guide address of this build, if it has one. */
export function configuredGuide(): string | undefined {
  return guideAddress(import.meta.env["VITE_RENDERLY_GUIDE_URL"] as string | undefined);
}

/** A topic's page in this build's guide, or null when the build has none. */
export function guideUrl(topic: GuideTopic): string | null {
  return guidePageUrl(configuredGuide(), topic);
}
