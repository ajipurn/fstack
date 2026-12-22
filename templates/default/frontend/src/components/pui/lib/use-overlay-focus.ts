import { useRef } from "react";

/** Controlled overlays can be opened by actions that aren't Radix triggers. */
export function useOverlayFocus(
  modal: boolean,
  onOpen?: (event: Event) => void,
  onClose?: (event: Event) => void,
) {
  const origin = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement;
      origin.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpen?.(event);
    },
    onCloseAutoFocus(event: Event) {
      onClose?.(event);
      if (!event.defaultPrevented && modal && origin.current?.isConnected) {
        event.preventDefault();
        origin.current.focus({ preventScroll: true });
      }
    },
  };
}
