import { useCallback, useState, useSyncExternalStore } from "react";

/**
 * Who imports, edits and approves: one access key signs everyone in, so the dashboard asks
 * for a name once, keeps it in this browser and sends it as `reviewer` with every write
 * (stored as imported_by, edited_by, approved_by and in the audit log).
 */
const KEY = "fstack-starter:narratives:reviewer";
const EVENT = "app:narrative-reviewer";
export const MAX_REVIEWER = 160;

// Where storage refuses a write (private mode), the name lasts until the tab closes.
let memory = "";

/** A name as the API keeps it: spaces collapsed, at most MAX_REVIEWER characters. */
export const cleanReviewer = (name: string) => name.split(/\s+/).filter(Boolean).join(" ").slice(0, MAX_REVIEWER);

export function readReviewer(): string {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function writeReviewer(name: string) {
  const value = cleanReviewer(name);
  memory = value;
  try {
    if (value) localStorage.setItem(KEY, value);
    else localStorage.removeItem(KEY);
  } catch {
    // kept in memory
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === KEY) onChange();
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** The reviewer's name in this browser ("" until given), followed across tabs. */
export function useReviewer(): [string, (name: string) => void] {
  const name = useSyncExternalStore(subscribe, readReviewer, () => "");
  return [name, writeReviewer];
}

export type As = (action: (reviewer: string) => void) => void;

/**
 * `as(action)` runs `action` with the reviewer's name, asking for it first when this browser
 * has none; `change()` asks again. Render `<ReviewerDialog {...dialog} />` once in the page.
 */
export function useAsReviewer() {
  const [reviewer, setReviewer] = useReviewer();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<((name: string) => void) | null>(null);
  const as: As = useCallback(
    (action) => {
      if (reviewer) action(reviewer);
      else {
        setPending(() => action);
        setOpen(true);
      }
    },
    [reviewer],
  );
  const change = useCallback(() => {
    setPending(null);
    setOpen(true);
  }, []);
  const dialog = {
    open,
    current: reviewer,
    onOpenChange: (next: boolean) => {
      setOpen(next);
      if (!next) setPending(null);
    },
    onSave: (name: string) => {
      const clean = cleanReviewer(name);
      setReviewer(clean);
      setOpen(false);
      const action = pending;
      setPending(null);
      action?.(clean);
    },
  };
  return { reviewer, as, change, dialog };
}
