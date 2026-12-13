import { useCallback, useState } from "react";

const KEY = "fstack-starter:column-widths";

// Where storage refuses a write (private mode, full), the widths last until the tab closes.
const memory = new Map<string, string>();

/** Widths stored for `scope`: whole pixels per column key, anything else dropped. */
function read(scope: string): Record<string, number> {
  let raw: string | null | undefined;
  try {
    raw = localStorage.getItem(`${KEY}:${scope}`) ?? memory.get(scope);
  } catch {
    raw = memory.get(scope);
  }
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, width]) => typeof width === "number" && width > 0));
  } catch {
    return {};
  }
}

function write(scope: string, widths: Record<string, number>) {
  const value = JSON.stringify(widths);
  try {
    localStorage.setItem(`${KEY}:${scope}`, value);
  } catch {
    memory.set(scope, value);
  }
}

/**
 * A table's resizable columns, at the widths its reader dragged them to, kept per browser
 * for `scope` (the table's own name, as `usePager` and `useLocalTable` take). Spread the
 * result on the DataTable.
 */
export function useColumnWidths(scope: string) {
  const [columnWidths, setWidths] = useState(() => read(scope));
  const onColumnWidthsChange = useCallback(
    (next: Record<string, number>) => {
      setWidths(next);
      write(scope, next);
    },
    [scope],
  );
  return { resizable: true, columnWidths, onColumnWidthsChange };
}
