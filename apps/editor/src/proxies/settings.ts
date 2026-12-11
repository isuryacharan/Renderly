// Whether proxies are on (S9.1, decision 0047): view state, kept per project in this browser,
// never in the project. `{ version: 1, on: { [projectId]: true } }` under `renderly:proxies:v1`;
// anything else reads as every project off.

export const PROXY_SETTINGS_KEY = "renderly:proxies:v1";

export interface ProxySettings {
  version: 1;
  /** Projects with proxies on, by id. */
  on: Record<string, true>;
}

export function parseProxySettings(text: string | null): ProxySettings {
  const empty: ProxySettings = { version: 1, on: {} };
  if (!text) return empty;
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object") return empty;
    const { version, on } = value as { version?: unknown; on?: unknown };
    if (version !== 1 || !on || typeof on !== "object" || Array.isArray(on)) return empty;
    const kept: Record<string, true> = {};
    for (const [id, flag] of Object.entries(on)) if (flag === true && id) kept[id] = true;
    return { version: 1, on: kept };
  } catch {
    return empty;
  }
}

/** The settings with `project` switched on or off (a new object). */
export function withProxies(settings: ProxySettings, project: string, on: boolean): ProxySettings {
  const next = Object.fromEntries(Object.entries(settings.on).filter(([id]) => id !== project));
  if (on) next[project] = true;
  return { version: 1, on: next };
}

export function proxiesOn(
  project: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): boolean {
  return parseProxySettings(storage.getItem(PROXY_SETTINGS_KEY)).on[project] === true;
}

export function setProxiesOn(
  project: string,
  on: boolean,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): void {
  const next = withProxies(parseProxySettings(storage.getItem(PROXY_SETTINGS_KEY)), project, on);
  storage.setItem(PROXY_SETTINGS_KEY, JSON.stringify(next));
}
