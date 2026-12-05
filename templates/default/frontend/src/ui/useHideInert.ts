import { useLayoutEffect, useRef, type FocusEvent } from "react";

/**
 * For a bar that hides itself and goes `inert` once its work is done (ActionBar, SaveBar).
 * `inert` would drop the focus it holds to the page's start; instead focus goes back to where
 * it came from, or to that element's grid when its row is gone. Spread the result on the bar.
 */
export function useHideInert<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const from = useRef<{ element: HTMLElement; grid: HTMLElement | null } | null>(null);
  // The bar has focus, or had it until it fell to the page (a button disabled under it).
  const holding = useRef(false);

  // A layout effect, so focus moves before `inert` lands and before the browser repaints.
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    if (!open) {
      const active = document.activeElement;
      const dropped = holding.current && (active === null || active === document.body);
      if (dropped || bar.contains(active)) {
        const back = [from.current?.element, from.current?.grid].find((el) => el?.isConnected && !el.closest("[inert]"));
        back?.focus({ preventScroll: true });
      }
      holding.current = false;
      from.current = null;
    }
    bar.toggleAttribute("inert", !open);
  }, [open]);

  const onFocus = (event: FocusEvent<T>) => {
    holding.current = true;
    const origin = event.relatedTarget;
    if (origin instanceof HTMLElement && !event.currentTarget.contains(origin)) {
      from.current = { element: origin, grid: origin.closest<HTMLElement>('[role="grid"]') };
    }
  };
  const onBlur = (event: FocusEvent<T>) => {
    // Gone somewhere else on purpose; a drop to nothing still counts as the bar's.
    const next = event.relatedTarget;
    if (next instanceof Node && !event.currentTarget.contains(next)) holding.current = false;
  };
  return { ref, onFocus, onBlur };
}
