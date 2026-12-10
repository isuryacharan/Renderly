// The interface scale is CSS `zoom` on the root element (decision 0025). Under zoom, an element's
// own CSS pixels (clientWidth, contentRect, style lengths) are its zoom times smaller than the
// window's (clientX, getBoundingClientRect, innerWidth). Code that mixes the two divides or
// multiplies by the element's zoom from here.

/**
 * The element's effective CSS zoom (1 where the browser does not report it). An element that is
 * not rendered (`display: none`, a closed popover) reads 1: measure a shown one.
 */
export function cssZoom(element: Element | null | undefined): number {
  const zoom = (element as { currentCSSZoom?: unknown } | null | undefined)?.currentCSSZoom;
  return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/**
 * A pointer position in the element's own CSS pixels, from its top-left corner: what the element
 * draws in. `clientX - rect.left` alone is in window pixels, which differ under zoom.
 */
export function localPoint(
  element: Element,
  event: { clientX: number; clientY: number },
): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  const zoom = cssZoom(element);
  return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
}

/** The inverse of `localPoint`: where a point in the element's own pixels is in the window. */
export function windowPoint(element: Element, x: number, y: number): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  const zoom = cssZoom(element);
  return { x: rect.left + x * zoom, y: rect.top + y * zoom };
}
