import { useSyncExternalStore } from "react";
import { usePuiTheme } from "../theme/theme";

// One live media query for every control and every animation frame.
const preference = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

/** Whether the viewer asks for reduced motion right now; false where there is no window. */
export const prefersReducedMotion = () => preference?.matches ?? false;

const subscribe = (notify: () => void) => {
  preference?.addEventListener("change", notify);
  return () => preference?.removeEventListener("change", notify);
};

/** Respect both the nearest theme and the live system preference. */
export function useReducedMotion() {
  const system = useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
  return usePuiTheme().motion === "reduced" || system;
}
