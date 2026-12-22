import { isComposing, isRTL, matchesShortcut, nearestInDirection } from "@ui-sdk/core";
import type { KeyboardEvent as ReactKey } from "react";

// PUI accepts both modifiers, including an external Control keyboard on a Mac.
export function command(event: KeyboardEvent | ReactKey, key: string) {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return !isComposing(native) && matchesShortcut(native, `meta+${key} ctrl+${key}`);
}

/** Logical navigation for single-row tabs, radio groups and segmented controls. */
export function groupIndex(event: ReactKey, index: number, count: number, vertical = false) {
  if (!count || isComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return -1;
  switch (event.key) {
    case "Home": return 0;
    case "End": return count - 1;
    case "ArrowDown": return vertical ? (index + 1) % count : -1;
    case "ArrowUp": return vertical ? (index + count - 1) % count : -1;
    case "ArrowRight":
    case "ArrowLeft": {
      const forward = (event.key === "ArrowRight") !== isRTL(event.currentTarget);
      return (index + (forward ? 1 : count - 1)) % count;
    }
    default: return -1;
  }
}

// In wrapping groups use physical positions for vertical arrows. A single line
// keeps the same previous/next shortcuts and wrapping as a horizontal group.
export function focusGroup(event: ReactKey, items: HTMLElement[]) {
  const index = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement);
  if (index === -1) return;
  let next = groupIndex(event, index, items.length, true);
  if (next === -1) return;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const boxes = items.map((item, i) => ({ key: String(i), rect: item.getBoundingClientRect() }));
    const from = boxes[index].rect;
    const candidates = boxes.filter(({ rect }) => rect.bottom <= from.top || rect.top >= from.bottom);
    const key = nearestInDirection(from, candidates, [0, event.key === "ArrowDown" ? 1 : -1]);
    if (key !== undefined) next = Number(key);
  }
  event.preventDefault();
  items[next].focus();
}

// Physical horizontal tracks share the same key increments. Each control applies
// its own snapping, limits and animation (including overshoot feedback).
export function rangeTarget(event: ReactKey, value: number, min: number, max: number, step: number, page: number) {
  if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
  switch (event.key) {
    case "Home": return min;
    case "End": return max;
    case "ArrowRight":
    case "ArrowUp": return value + (event.shiftKey ? page : step);
    case "ArrowLeft":
    case "ArrowDown": return value - (event.shiftKey ? page : step);
    case "PageUp": return value + page;
    case "PageDown": return value - page;
  }
}
