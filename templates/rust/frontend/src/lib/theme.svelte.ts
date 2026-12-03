export type Theme = "light" | "dark";
const KEY = "fstack-starter:theme";

/** The theme app.html applied before first paint. */
export const theme = $state<{ current: Theme }>({
  current: typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light",
});

export function toggleTheme() {
  const next: Theme = theme.current === "dark" ? "light" : "dark";
  const apply = () => {
    document.documentElement.dataset.theme = next;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next === "dark" ? "#0e0e10" : "#fafafa");
    theme.current = next;
  };
  // Cross-fade the whole UI where the browser supports view transitions.
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && "startViewTransition" in document) document.startViewTransition(apply);
  else apply();
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* private mode */
  }
}
