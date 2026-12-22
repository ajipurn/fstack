import { useLayoutEffect, useRef } from "react";
import { motionTokens } from "./motion-tokens";
import { useReducedMotion } from "./use-reduced-motion";

// The marker can be inset from its item, so measure the pseudo-element itself.
function markerBox(item: HTMLElement) {
  const style = getComputedStyle(item, "::after");
  // offsetLeft/Top round each item independently, causing a jump with fractional glyph widths.
  const bounds = item.getBoundingClientRect();
  const px = (value: string, fallback: number) => Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback;
  return {
    x: bounds.left + px(style.left, 0),
    y: bounds.top + px(style.top, 0),
    w: px(style.width, bounds.width),
    h: px(style.height, bounds.height),
    transform: style.transform,
  };
}

// Move just the painted marker. Focus, labels and hit areas stay in place.
function moveMarker(from: HTMLElement, to: HTMLElement) {
  if (!from.isConnected || !to.offsetWidth || !to.offsetHeight ||
      typeof KeyframeEffect === "undefined" || !("pseudoElement" in KeyframeEffect.prototype)) return;
  const start = markerBox(from);
  const end = markerBox(to);
  // Start from the painted position, including a glide that is still running.
  const matrix = start.transform === "none" ? new DOMMatrix() : new DOMMatrix(start.transform);
  const x = start.x - end.x + matrix.e;
  const y = start.y - end.y + matrix.f;
  const w = end.w ? start.w * matrix.a / end.w : 1;
  const h = end.h ? start.h * matrix.d / end.h : 1;
  return to.animate([
    { transform: `translate(${x}px, ${y}px) scale(${w}, ${h})` },
    { transform: "none" },
  ], {
    pseudoElement: "::after",
    duration: motionTokens.spring.morph.visualDuration * 1000,
    easing: `cubic-bezier(${motionTokens.ease.enter})`,
  });
}

// Reveal in the strip only. scrollIntoView can move a surrounding dialog or the entire page.
export function useScrollStrip(enabled = true) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current;
    if (!enabled || !strip) return;
    let marker: Animation | undefined;
    let current: HTMLElement | null = null;
    function sync() {
      if (!strip) return;
      const focused = strip.querySelector<HTMLElement>(":focus");
      const next = strip.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"]');
      if (current !== next) {
        const previous = marker;
        marker = !reduced && current && next ? moveMarker(current, next) : undefined;
        previous?.cancel();
        current = next;
      }
      const selected = focused ?? next ?? strip.querySelector<HTMLElement>('[aria-current="page"]');
      if (selected && strip.scrollWidth > strip.clientWidth) {
        const bounds = strip.getBoundingClientRect();
        const item = selected.getBoundingClientRect();
        const shift = item.left < bounds.left ? item.left - bounds.left - 4 :
          item.right > bounds.right ? item.right - bounds.right + 4 : 0;
        if (shift) strip.scrollLeft += shift;
      }
    }
    sync();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(strip);
    const selection = new MutationObserver(sync);
    selection.observe(strip, { subtree: true, childList: true, attributeFilter: ["aria-selected", "aria-pressed", "aria-current"] });
    strip.addEventListener("focusin", sync);
    return () => {
      marker?.cancel();
      resize?.disconnect();
      selection.disconnect();
      strip.removeEventListener("focusin", sync);
    };
  }, [enabled, reduced]);
  return ref;
}
