import { bindLayer } from "@ui-sdk/core";
import { useLayoutEffect, useRef, type RefObject } from "react";

type ElementRef = RefObject<HTMLElement | null>;

// Keep the stack order stable while props change. An anchor can live outside a portalled menu.
export function useDismissLayer(
  open: boolean, surface: ElementRef, dismiss: (restoreFocus: boolean) => void,
  anchor?: ElementRef | HTMLElement,
  portalSelector?: string,
) {
  const latest = useRef(dismiss);
  useLayoutEffect(() => { latest.current = dismiss; });
  useLayoutEffect(() => {
    const node = surface.current;
    if (!open || !node) return;
    return bindLayer(node, {
      contains: target => {
        const trigger = anchor && ("current" in anchor ? anchor.current : anchor);
        return !!trigger?.contains(target) ||
          !!(portalSelector && target instanceof Element && target.closest(portalSelector));
      },
      onDismiss: reason => latest.current(reason === "escape-key"),
    });
  }, [open, surface, anchor, portalSelector]);
}
