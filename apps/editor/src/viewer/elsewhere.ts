import type { ViewStore } from "@renderly/core";

/**
 * True while the viewer shows something other than the timeline's clips: a library item (source
 * preview) or a suggestion (S16.2). There is nothing of the timeline's to grab or edit in it then.
 */
export const elsewhere = (view: Pick<ViewStore, "get">): boolean => {
  const { source, suggestion } = view.get();
  return source !== null || suggestion !== null;
};
