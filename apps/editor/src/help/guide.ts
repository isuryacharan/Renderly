// Where the user guide is (R.4, docs/decisions/0026-user-guide.md). The guide is the
// Markdown in docs/guide/; the app does not ship it. A build links to it only when given an
// address at build time with `VITE_RENDERLY_GUIDE_URL`: a folder whose `<page>.md` files are the
// guide's pages (for example the repository's docs/guide/ folder on its code host, which shows
// Markdown as pages), or an address with `{page}` where the page's name goes (for a site that
// serves the guide as HTML: `https://example.org/guide/{page}.html`). Without one the help links
// are off and say why, and nothing is asked of the network.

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

/** The guide address this build was given, if any. */
export function configuredGuide(): string | undefined {
  return (import.meta.env["VITE_RENDERLY_GUIDE_URL"] as string | undefined) || undefined;
}

/** A topic's page in this build's guide, or null when the build has none. */
export function guideUrl(topic: GuideTopic): string | null {
  return guidePageUrl(configuredGuide(), topic);
}
