import { OverlayScrollbarsComponent, useOverlayScrollbars, type OverlayScrollbarsComponentProps } from "overlayscrollbars-react";
import { useEffect, type ComponentPropsWithoutRef } from "react";
import { scrollbars } from "./scrollbars";

type Axis = "vertical" | "horizontal" | "both";

function overflow(axis: Axis) {
  return {
    x: axis === "vertical" ? ("hidden" as const) : ("scroll" as const),
    y: axis === "horizontal" ? ("hidden" as const) : ("scroll" as const),
  };
}

/** Thin overlay scrollbars that don't shift layout. `events` are the library's (`initialized`
 *  hands over the scrolling viewport). */
export function ScrollArea({
  axis = "vertical",
  ...props
}: ComponentPropsWithoutRef<"div"> & { axis?: Axis; events?: OverlayScrollbarsComponentProps["events"] }) {
  return <OverlayScrollbarsComponent {...props} defer options={{ overflow: overflow(axis), scrollbars }} />;
}

/** Page-level scrollbars on <body>. Mount once. */
export function BodyScrollbars() {
  const [initialize, instance] = useOverlayScrollbars({
    options: { overflow: { x: "hidden", y: "scroll" }, scrollbars },
  });
  useEffect(() => {
    initialize({ target: document.body, cancel: { body: null } });
    return () => instance()?.destroy();
  }, [initialize, instance]);
  return null;
}
