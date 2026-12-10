// The viewer's layout tools in its header (S5.5): the rulers button and the align menu, and the
// actions' view of them (`layoutTools` in the actions context).

import { Icon, MenuButton, type MenuEntry } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { ViewStore } from "@renderly/core";
import { ALIGN_ACTIONS } from "../actions/layout-tool-actions";
import { actionItem, useActions } from "../actions/react";
import { rulersSetting } from "./layout-tools";
import type { ViewerOverlay } from "./overlay";

/** Attaches the layout tools to the actions: rulers, align to the frame, measured texts. */
export function useLayoutTools(overlay: RefObject<ViewerOverlay | null>): void {
  const actions = useActions();
  const rulers = useSyncExternalStore(rulersSetting.subscribe, rulersSetting.get);
  const [toFrame, setToFrame] = useState(false);
  useEffect(() => {
    actions.attach({
      layoutTools: {
        rulers,
        setRulers: (on) => rulersSetting.set(on),
        toFrame,
        setToFrame,
        shares: (clips) => overlay.current?.shares(clips) ?? {},
      },
    });
  }, [actions, overlay, rulers, toFrame]);
}

/** The align and distribute menu; it follows the selection so its items say what they can do. */
export function AlignMenu({ view }: { view: ViewStore }) {
  const actions = useActions();
  // Re-render when the selection or the project changes (enabled states).
  useSyncExternalStore(
    (listener) => view.select((s) => s.selection, listener),
    () => view.get().selection,
  );
  useSyncExternalStore(
    (listener) => actions.ctx.store.subscribe(listener),
    () => actions.ctx.store.project,
  );
  const toggle = (id: string): MenuEntry => ({
    ...actionItem(actions, id),
    checked: actions.isPressed(id) ?? false,
  });
  const items: MenuEntry[] = [
    ...ALIGN_ACTIONS.slice(0, 3).map((id) => actionItem(actions, id)),
    "separator",
    ...ALIGN_ACTIONS.slice(3).map((id) => actionItem(actions, id)),
    "separator",
    actionItem(actions, "layout.distributeX"),
    actionItem(actions, "layout.distributeY"),
    "separator",
    toggle("layout.alignToFrame"),
    "separator",
    toggle("viewer.rulers"),
    actionItem(actions, "viewer.clearGuides"),
  ];
  return (
    <MenuButton
      className="r-button r-button--ghost r-button--sm r-button--icon"
      label={<Icon name="align-left" />}
      aria-label="Align and guides"
      tooltip="Align and guides"
      items={items}
    />
  );
}
