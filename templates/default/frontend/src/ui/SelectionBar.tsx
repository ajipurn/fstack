import { SelectionToolbar, type SelectionToolbarProps } from "pui/selection-toolbar";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * pui's SelectionToolbar where the dashboard floats it: at the foot of the window, centred
 * over the page's content area (`.app-content`, beside the sidebar or under the header), so
 * it sits under the table, while `count` is above zero. Portalled: a transformed ancestor
 * (a route transition) would pin a fixed bar to the page.
 */
export function SelectionBar(props: SelectionToolbarProps) {
  const box = useContentBox();
  return createPortal(
    <div className="selection-dock" style={box && { left: box.left, width: box.width, right: "auto" }}>
      <SelectionToolbar {...props} />
    </div>,
    document.body,
  );
}

/** Where `.app-content` sits across the window, kept as the sidebar opens and closes. */
function useContentBox() {
  const [box, setBox] = useState<{ left: number; width: number }>();
  useLayoutEffect(() => {
    const content = document.querySelector<HTMLElement>(".app-content");
    if (!content) return;
    const measure = () => {
      const { left, width } = content.getBoundingClientRect();
      setBox((was) => (was?.left === left && was.width === width ? was : { left, width }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return box;
}
