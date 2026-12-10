// The graph editor's own state (S5.3): whether it shows (in the timeline's place), which graph,
// which property, and whether clips show their curve lane. View state, kept in this tab only;
// the graph mode and the lane are remembered in this browser.

export type GraphMode = "value" | "speed";

export interface GraphState {
  open: boolean;
  mode: GraphMode;
  /** The chosen property's id (`graphProperties`), or null for the clip's first. */
  property: string | null;
  /** Clips on the timeline show the chosen property's curve. */
  lane: boolean;
}

const STORAGE_KEY = "renderly:graph:v1";

function remembered(): Pick<GraphState, "mode" | "lane"> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as unknown;
    if (raw && typeof raw === "object") {
      const { mode, lane } = raw as Record<string, unknown>;
      return { mode: mode === "speed" ? "speed" : "value", lane: lane === true };
    }
  } catch {
    // Storage can be unavailable (a private window): the defaults do.
  }
  return { mode: "value", lane: false };
}

type Listener = () => void;

class GraphStore {
  private state: GraphState = { open: false, property: null, ...remembered() };
  private readonly listeners = new Set<Listener>();

  get(): GraphState {
    return this.state;
  }

  set(change: Partial<GraphState>): void {
    this.state = { ...this.state, ...change };
    if ("mode" in change || "lane" in change)
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ mode: this.state.mode, lane: this.state.lane }),
        );
      } catch {
        // Not kept: the setting still applies to this tab.
      }
    for (const listener of [...this.listeners]) listener();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** The one graph editor of this tab. */
export const graphState = new GraphStore();
