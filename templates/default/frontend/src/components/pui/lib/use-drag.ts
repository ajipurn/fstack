import { bindDrag, type BindDragOptions } from "@ui-sdk/core";
import { useLayoutEffect, useRef, type PointerEvent } from "react";

/** One captured pointer per control. The SDK coalesces moves per frame and flushes the last move on release. */
export function useDrag() {
  const stop = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => stop.current?.(), []);
  return (event: PointerEvent, options: BindDragOptions) => {
    const node = event.currentTarget;
    if (!(node instanceof HTMLElement) || stop.current) return;
    stop.current = bindDrag(node, event.nativeEvent, {
      cancelOnEscape: true,
      ...options,
      onEnd(up, canceled) {
        stop.current = null;
        options.onEnd(up, canceled);
      },
    });
  };
}
