import { useLayoutEffect, useState, type RefObject } from "react";
import { useVirtualRows } from "./use-virtual-rows";

// Options share one measured height, including custom two-line renderers.
// Only open, long lists need a virtualizer or a scroll subscription.
export function useOptionLayout(
  scroller: RefObject<HTMLDivElement | null>, count: number, active: number, query?: string, gap = 0,
) {
  const [height, setHeight] = useState(36);
  const [viewport, setViewport] = useState(280);
  // The overlay scrollbar transfers menu padding onto the viewport.
  const [padding, setPadding] = useState(8);
  const { virtual, indices } = useVirtualRows(scroller, {
    count: count > 60 ? count : 0, height: height + gap, overscan: 5, active, scrollMargin: padding,
  });
  const first = indices[0];

  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view || !count) return;
    const row = view.querySelector<HTMLElement>('[role="option"]');
    const measure = () => {
      // The menu can be scaling in. Measure the layout box, not its animated bounds.
      if (row?.offsetHeight) setHeight(parseFloat(getComputedStyle(row).height) || row.offsetHeight);
      const style = getComputedStyle(view);
      setPadding(parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
      if (view.clientHeight) setViewport(view.clientHeight);
    };
    const observer = new ResizeObserver(measure);
    if (row) observer.observe(row);
    observer.observe(view);
    measure();
    return () => observer.disconnect();
  }, [scroller, count, first, query]);

  return {
    virtual, indices, height, viewport, padding,
    listStyle: virtual ? { position: "relative" as const, height: virtual.size() - gap } : undefined,
    styleAt: (index: number) => virtual
      ? { position: "absolute" as const, top: index * (height + gap), insetInline: 0 }
      : undefined,
  };
}

export function useOptionWindow(
  scroller: RefObject<HTMLDivElement | null>, count: number, active: number,
  selected = -1, query?: string,
) {
  const { virtual, indices, height, viewport, padding, listStyle, styleAt } =
    useOptionLayout(scroller, count, active, query);

  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view || !count) return;
    const target = active >= 0 ? active : query ? -1 : selected;
    if (virtual) {
      virtual.scrollToIndex(Math.max(0, target), { align: target < 0 ? "start" : active < 0 ? "center" : "auto" });
    } else if (active < 0) {
      view.scrollTop = Math.max(0, target * height - (viewport - height) / 2);
    } else {
      const top = active * height;
      if (top < view.scrollTop) view.scrollTop = top;
      if (top + height > view.scrollTop + viewport - padding) view.scrollTop = top + height - viewport + padding;
    }
  }, [scroller, count, virtual, active, query, selected, viewport, height, padding]);

  return {
    pageSize: Math.max(1, Math.floor(viewport / height) - 1),
    listStyle,
    mapOptions<T>(options: readonly T[], render: (option: T, index: number, style?: React.CSSProperties) => React.ReactNode) {
      return virtual
        ? indices.map(i => render(options[i], i, styleAt(i)))
        : options.map((option, i) => render(option, i));
    },
  };
}

// Arrows wrap, pages clamp. Stop as soon as the target is known instead of
// allocating an array of every enabled option for each key press.
export function nextOption(options: readonly { disabled?: boolean }[], active: number, key: string, pageSize: number) {
  const paging = key === "PageUp" || key === "PageDown";
  const hasActive = active >= 0 && active < options.length;
  const forward = key.endsWith("Down") || key === "Home" || (paging && !hasActive);
  const step = forward ? 1 : -1;
  let remaining = paging && (hasActive || key === "PageDown") ? pageSize : 1;
  let next = hasActive && key !== "Home" && key !== "End" ? active : forward ? -1 : options.length;
  let target = hasActive ? active : -1;
  for (let visited = 0; visited < options.length; visited++) {
    next += step;
    if (next < 0 || next >= options.length) {
      if (paging) break;
      next = forward ? 0 : options.length - 1;
    }
    if (options[next].disabled) continue;
    target = next;
    if (--remaining === 0) break;
  }
  return target;
}
