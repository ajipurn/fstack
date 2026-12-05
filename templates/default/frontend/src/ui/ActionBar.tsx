import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Toolbar } from "react-aria-components";
import { count as format } from "../lib/format";
import { Button } from "./Button";
import { Morph } from "./Morph";
import { useHideInert } from "./useHideInert";

/**
 * Bulk actions for the rows ticked in a list: a bar that floats at the bottom of the viewport
 * while `count` is above zero and slides away (inert) when it isn't. `children` are sm Buttons,
 * the main action last. Clear and Escape untick everything through `onClear`. Focus left in the
 * bar as it hides goes back to where it came from (the list's row, else its grid).
 */
export function ActionBar({
  count,
  onClear,
  label = "Selected rows",
  children,
}: {
  count: number;
  onClear: () => void;
  label?: string;
  children?: ReactNode;
}) {
  // Keep the last count while the bar slides away, instead of flashing "0".
  const [shown, setShown] = useState(count);
  if (count > 0 && count !== shown) setShown(count);
  const open = count > 0;
  const hide = useHideInert<HTMLDivElement>(open);
  // Portalled: a transformed ancestor (a route transition) would pin a fixed bar to the page.
  return createPortal(
    <div
      {...hide}
      className="action-bar"
      data-open={open || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClear();
      }}
    >
      <Toolbar aria-label={label} className="action-bar-inner">
        <span className="action-bar-count">
          <Morph>{format(shown)}</Morph> selected
        </span>
        <span className="action-bar-sep" aria-hidden="true" />
        <Button size="sm" variant="ghost" onPress={onClear}>
          Clear
        </Button>
        {children}
      </Toolbar>
    </div>,
    document.body,
  );
}
