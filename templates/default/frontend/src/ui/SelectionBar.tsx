import { SelectionToolbar, type SelectionToolbarProps } from "@/components/pui/blocks/selection-toolbar/selection-toolbar";
import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * pui's SelectionToolbar where the dashboard floats it, as a dark bar (`inverted`) so a
 * selection with something to do with it stands out from the page: at the foot of the window, centred
 * over `anchor` (the table its rows are ticked in), or over the page's content area
 * (`.app-content`) without one, while `count` is above zero. A page with a menu of its own
 * beside the table (Configure) gives the anchor. Portalled: a transformed ancestor (a route
 * transition) would pin a fixed bar to the page.
 */
export function SelectionBar({ anchor, ...props }: SelectionToolbarProps & { anchor?: RefObject<HTMLElement | null> }) {
  const box = useBox(anchor);
  return createPortal(
    <div className="selection-dock" style={box && { left: box.left, width: box.width, right: "auto" }}>
      <SelectionToolbar appearance="inverted" {...props} />
    </div>,
    document.body,
  );
}

/** Where `anchor` (else `.app-content`) sits across the window, kept as it resizes. */
function useBox(anchor?: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState<{ left: number; width: number }>();
  useLayoutEffect(() => {
    const target = anchor?.current ?? document.querySelector<HTMLElement>(".app-content");
    if (!target) return;
    const measure = () => {
      const { left, width } = target.getBoundingClientRect();
      setBox((was) => (was?.left === left && was.width === width ? was : { left, width }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [anchor]);
  return box;
}
