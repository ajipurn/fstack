import { OverlayScrollbars } from "overlayscrollbars";
import "overlayscrollbars/overlayscrollbars.css";
import s from "./overlay-scrollbars.module.css";

/**
 * A ref that draws the PUI overlay scrollbar for an element that already scrolls inside its parent.
 * Scrolling, focus and the element's children stay native and owned by React: no wrappers are added.
 * Put the padding on the parent. OverlayScrollbars moves it onto the scrolling element and overrides its own.
 */
export function overlayScrollbars(viewport: HTMLElement | null) {
  return attach(viewport, "y");
}

/**
 * The same for an element that scrolls sideways, such as a wide table. The parent becomes a flex row, so the element
 * needs `flex: 1` and `min-width: 0` to stay inside it.
 */
export function overlayScrollbarsX(viewport: HTMLElement | null) {
  return attach(viewport, "x");
}

function attach(viewport: HTMLElement | null, axis: "x" | "y") {
  const target = viewport?.parentElement;
  if (!viewport || !target) return;
  const instance = OverlayScrollbars({ target, elements: { viewport, padding: false, content: false } }, {
    overflow: axis === "y" ? { x: "hidden" } : { y: "hidden" },
    scrollbars: { theme: s.scrollbar, autoHide: "never" },
  });
  return () => instance.destroy();
}
