import { createVirtualizer } from "@ui-sdk/core";
import { useLayoutEffect, useMemo, useSyncExternalStore, type RefObject } from "react";

const noSubscription = () => () => {};
const empty = () => null;

interface VirtualRowsOptions {
  count: number;
  height: number;
  overscan: number;
  scrollMargin?: number;
  active?: number;
  editing?: number;
}

// The SDK owns scrolling and resizing. Keep focus and editors in the DOM separately
// so a distant pinned row never expands the range requested from a data source.
export function useVirtualRows(
  scroller: RefObject<HTMLDivElement | null>,
  { count, height, overscan, scrollMargin, active, editing }: VirtualRowsOptions,
) {
  const virtual = useMemo(() => count > 0 ? createVirtualizer({
    count: () => count,
    estimate: () => height,
    overscan,
    scrollMargin,
  }) : null, [count, height, overscan, scrollMargin]);

  const snapshot = virtual?.items ?? empty;
  const rows = useSyncExternalStore(virtual?.subscribe ?? noSubscription, snapshot, snapshot);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (view && virtual) return virtual.connect(view);
  }, [scroller, virtual]);

  const start = rows?.[0]?.index ?? 0;
  const end = rows ? start + rows.length : 0;
  const indices = rows?.map(row => row.index) ?? [];
  for (const index of [active, editing]) {
    if (index === undefined || index < 0 || index >= count || indices.includes(index)) continue;
    if (index < start) indices.unshift(index);
    else indices.push(index);
  }
  return { virtual, indices, start, end };
}
