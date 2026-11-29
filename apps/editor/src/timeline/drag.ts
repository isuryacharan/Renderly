// Dragging media from the bin, and effects from the effects library (S3.4), onto the timeline.
// While a drag is over a page, the browser hides its data until the drop, so the id being
// dragged is also kept here for the drop preview.

export const MEDIA_DRAG_TYPE = "application/x-renderly-media";

let dragged: string | null = null;

export function startMediaDrag(event: DragEvent, mediaId: string): void {
  event.dataTransfer?.setData(MEDIA_DRAG_TYPE, mediaId);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
  dragged = mediaId;
  addEventListener("dragend", () => (dragged = null), { once: true });
}

/** The media id being dragged over the page, if the drag carries one. */
export function draggedMedia(event: DragEvent): string | null {
  if (!event.dataTransfer?.types.includes(MEDIA_DRAG_TYPE)) return null;
  return dragged;
}

export const EFFECT_DRAG_TYPE = "application/x-renderly-effect";

let draggedEffectKey: string | null = null;

/**
 * Starts dragging library item `key` (`pack/item@version`): an effect or a transition alike. The
 * timeline tells them apart by the key (a transition goes on a cut, an effect on a clip).
 */
export function startEffectDrag(event: DragEvent, key: string): void {
  event.dataTransfer?.setData(EFFECT_DRAG_TYPE, key);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
  draggedEffectKey = key;
  addEventListener("dragend", () => (draggedEffectKey = null), { once: true });
}

/** The library item being dragged over the page, if the drag carries one. */
export function draggedEffect(event: DragEvent): string | null {
  if (!event.dataTransfer?.types.includes(EFFECT_DRAG_TYPE)) return null;
  return draggedEffectKey ?? (event.dataTransfer.getData(EFFECT_DRAG_TYPE) || null);
}
