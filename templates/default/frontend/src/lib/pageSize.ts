import { useCallback, useSyncExternalStore } from "react";

/** Rows per page a paged table offers, unless it passes its own. */
export const PAGE_SIZES: readonly number[] = [25, 50, 100];

const KEY = "fstack-starter:page-size";
const EVENT = "app:page-size";

// Where storage refuses a write (private mode, full), the size lasts until the tab closes.
const memory = new Map<string, string>();

const keyOf = (scope?: string) => (scope ? `${KEY}:${scope}` : KEY);

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

/** The stored rows per page, when it is one of `sizes`; else the first size. */
export function readPageSize(scope?: string, sizes: readonly number[] = PAGE_SIZES): number {
  const size = Number(stored(keyOf(scope)));
  return sizes.includes(size) ? size : sizes[0];
}

export function writePageSize(size: number, scope?: string) {
  const key = keyOf(scope);
  try {
    localStorage.setItem(key, String(size));
  } catch {
    memory.set(key, String(size));
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  // Other tabs write the same keys: follow them too.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(KEY)) onChange();
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Rows per page, kept per browser and followed across its tabs. Every paged table shares one
 * size unless it names a `scope`. `usePager` (src/ui/pager.ts) hands both to pui's Pagination.
 */
export function usePageSize(scope?: string, sizes: readonly number[] = PAGE_SIZES): [number, (size: number) => void] {
  const size = useSyncExternalStore(
    subscribe,
    () => readPageSize(scope, sizes),
    () => sizes[0],
  );
  const set = useCallback((next: number) => writePageSize(next, scope), [scope]);
  return [size, set];
}

/** How many pages `total` rows fill; at least one. */
export const pageCount = (total: number, size: number) => Math.max(1, Math.ceil(total / size));
