// Which scopes the scopes panel shows (S6.4), kept in this browser's localStorage as
// `{ version: 1, kinds }`. The panel shows them stacked in the fixed order of SCOPE_KINDS.

import { SCOPE_KINDS, type ScopeKind } from "@renderly/engine";

export const SCOPES_KEY = "renderly:scopes:v1";
export const DEFAULT_SCOPES: readonly ScopeKind[] = ["waveform", "vectorscope"];

/** Stored settings: anything not understood reads as the default; kinds keep the panel's order. */
export function parseScopes(raw: unknown): ScopeKind[] {
  const value = raw as { version?: unknown; kinds?: unknown } | null;
  if (!value || value.version !== 1 || !Array.isArray(value.kinds)) return [...DEFAULT_SCOPES];
  const kinds = value.kinds as unknown[];
  return SCOPE_KINDS.filter((kind) => kinds.includes(kind));
}

export class ScopeChoice {
  private kinds: ScopeKind[];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Storage | null = safeStorage()) {
    let raw: unknown;
    try {
      raw = JSON.parse(this.storage?.getItem(SCOPES_KEY) ?? "null");
    } catch {
      raw = null;
    }
    this.kinds = parseScopes(raw);
  }

  get current(): readonly ScopeKind[] {
    return this.kinds;
  }

  shows(kind: ScopeKind): boolean {
    return this.kinds.includes(kind);
  }

  toggle(kind: ScopeKind): void {
    const on = !this.shows(kind);
    this.kinds = SCOPE_KINDS.filter((k) => (k === kind ? on : this.kinds.includes(k)));
    try {
      this.storage?.setItem(SCOPES_KEY, JSON.stringify({ version: 1, kinds: this.kinds }));
    } catch {
      // private mode or full: the choice lasts for this page only
    }
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
