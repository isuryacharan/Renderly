// Whether ranges that cannot play at full rate are rendered by themselves (S9.3, decision 0055):
// this browser's choice, `{ version: 1, auto }` under `renderly:prerender:v1`. On unless turned
// off; automated browsers (`navigator.webdriver`) start with it off, so checks of live playback
// stay checks of live playback.

export const PRERENDER_SETTINGS_KEY = "renderly:prerender:v1";

type Store = Pick<Storage, "getItem" | "setItem">;
const storage = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** The stored choice, or null when there is none that can be read. */
export function parseAutoRender(text: string | null): boolean | null {
  try {
    const value = JSON.parse(text ?? "null") as { version?: unknown; auto?: unknown } | null;
    return value?.version === 1 && typeof value.auto === "boolean" ? value.auto : null;
  } catch {
    return null;
  }
}

export function autoRender(
  store: Pick<Store, "getItem"> | null = storage(),
  automated: boolean = typeof navigator !== "undefined" && navigator.webdriver === true,
): boolean {
  let text: string | null = null;
  try {
    text = store?.getItem(PRERENDER_SETTINGS_KEY) ?? null;
  } catch {
    // Storage is blocked: the default.
  }
  return parseAutoRender(text) ?? !automated;
}

export function setAutoRender(auto: boolean, store: Store | null = storage()): void {
  try {
    store?.setItem(PRERENDER_SETTINGS_KEY, JSON.stringify({ version: 1, auto }));
  } catch {
    // Private mode or full: remembered for this page only.
  }
}
