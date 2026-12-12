import { useCallback, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
/** The viewer's choice: a theme, or the system's (also what nothing stored means). */
export type ThemePreference = Theme | "system";
const KEY = "fstack-starter:theme";
const EVENT = "app:theme";
const SYSTEM = "(prefers-color-scheme: dark)";

/** What is stored, else "system" (index.html applies the same rule before the first paint). */
function preference(): ThemePreference {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

const resolve = (choice: ThemePreference): Theme => (choice === "system" ? (matchMedia(SYSTEM).matches ? "dark" : "light") : choice);

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0e0e10" : "#fafafa");
}

/** Cross-fade the whole UI when the browser supports view transitions. */
export function withTransition(change: () => void) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && "startViewTransition" in document) {
    (document as Document & { startViewTransition: (cb: () => void) => unknown }).startViewTransition(change);
  } else {
    change();
  }
}

/** The viewer's theme preference and its setter. "system" follows the system's light or dark
 *  as it changes. */
export function useTheme(): [ThemePreference, (next: ThemePreference) => void] {
  const theme = useSyncExternalStore((onChange) => {
    const media = matchMedia(SYSTEM);
    const onSystem = () => {
      if (preference() !== "system") return;
      applyTheme(resolve("system"));
      onChange();
    };
    window.addEventListener(EVENT, onChange);
    media.addEventListener("change", onSystem);
    return () => {
      window.removeEventListener(EVENT, onChange);
      media.removeEventListener("change", onSystem);
    };
  }, preference);
  const set = useCallback((next: ThemePreference) => {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      /* private mode */
    }
    // A view transition runs its callback later: announce the change once it's applied.
    withTransition(() => {
      applyTheme(resolve(next));
      window.dispatchEvent(new Event(EVENT));
    });
  }, []);
  return [theme, set];
}
