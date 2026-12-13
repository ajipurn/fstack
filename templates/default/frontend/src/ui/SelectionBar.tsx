import { SelectionToolbar, type SelectionToolbarProps } from "pui/selection-toolbar";
import { createPortal } from "react-dom";

/**
 * pui's SelectionToolbar where the dashboard floats it: centred at the foot of the window,
 * over the page, while `count` is above zero. Portalled: a transformed ancestor (a route
 * transition) would pin a fixed bar to the page.
 */
export function SelectionBar(props: SelectionToolbarProps) {
  return createPortal(
    <div className="selection-dock">
      <SelectionToolbar {...props} />
    </div>,
    document.body,
  );
}
