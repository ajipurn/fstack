import { useOverlayScrollbars } from "overlayscrollbars-react";
import { useEffect, useRef } from "react";

/** The dashboard's overlay scrollbars: thin, shown while scrolling, out of the layout. */
export const scrollbars = {
  theme: "os-theme-app",
  autoHide: "move" as const,
  autoHideDelay: 700,
  autoHideSuspend: true,
  clickScroll: true,
};

/** Overlay scrollbars on an element React renders, while `active`. Put `host` on it and
 *  `viewport` on its one scrolling child: the library then scrolls that child and moves none
 *  of React's nodes. Inactive, the two are plain elements. */
export function useScrollbars(active: boolean) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [initialize, instance] = useOverlayScrollbars({
    options: { overflow: { x: "hidden", y: "scroll" }, scrollbars },
  });
  useEffect(() => {
    if (!active || !host.current || !viewport.current) return;
    initialize({ target: host.current, elements: { viewport: viewport.current } });
    return () => instance()?.destroy();
  }, [active, initialize, instance]);
  return { host, viewport };
}
