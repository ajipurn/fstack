import { motion, useReducedMotion, type Transition } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** A row's place in the scrolling list, in the list's own coordinates (it scrolls with it). */
type Box = { x: number; y: number; w: number; h: number };

const ROWS = "a, button[aria-expanded]";
// pui's UserMenu glide (motion tokens: a critically damped spring), and its gentler page move.
const SNAPPY: Transition = { type: "spring", visualDuration: 0.16, bounce: 0 };
const SMOOTH: Transition = { type: "spring", visualDuration: 0.26, bounce: 0 };
const NONE: Transition = { duration: 0 };

/** The part of `row` its folds leave in view, or null while a fold hides any of it. */
function boxOf(row: HTMLElement, list: HTMLElement): Box | null {
  const rect = row.getBoundingClientRect();
  if (!rect.height) return null;
  for (let el = row.parentElement; el && el !== list; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === "visible") continue;
    const clip = el.getBoundingClientRect();
    if (rect.top < clip.top - 0.5 || rect.bottom > clip.bottom + 0.5) return null;
  }
  const origin = list.getBoundingClientRect();
  return { x: rect.left - origin.left, y: rect.top - origin.top + list.scrollTop, w: rect.width, h: rect.height };
}

const at = (box: Box) => ({ x: box.x, y: box.y, width: box.w, height: box.h, opacity: 1 });

/**
 * Motion for pui's NavSidebar rows, as pui's UserMenu moves: one hover highlight that glides
 * from row to row under the pointer, and the current row's highlight (the same fill) gliding
 * to the next current row. Both live in the sidebar's scrolling list (a portal), so they
 * scroll with the rows; they follow a folder as it folds, and sit still under reduced motion.
 */
export function SidebarGlide({ list, current }: { list: HTMLElement; current?: string }) {
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<{ box: Box; glide: boolean } | null>(null);
  const [active, setActive] = useState<{ box: Box; glide: boolean } | null>(null);
  const shown = useRef<string | undefined>(undefined);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>(ROWS) : null;
      const box = row && list.contains(row) ? boxOf(row, list) : null;
      // Glide only from a row the highlight is already on; a fresh entry lands in place.
      setHover((was) => (box ? { box, glide: was !== null } : null));
    };
    const leave = () => setHover(null);
    list.addEventListener("pointermove", move);
    list.addEventListener("pointerleave", leave);
    return () => {
      list.removeEventListener("pointermove", move);
      list.removeEventListener("pointerleave", leave);
    };
  }, [list]);

  // The current row: it glides when the page changes, and tracks its row while a folder above
  // it folds (the list resizes) without lagging behind.
  useLayoutEffect(() => {
    const measure = () => {
      const row = list.querySelector<HTMLElement>('a[aria-current="page"]');
      const box = row ? boxOf(row, list) : null;
      const moved = shown.current !== current;
      shown.current = current;
      setActive((was) => (box ? { box, glide: moved && was !== null } : null));
    };
    measure();
    const resize = new ResizeObserver(measure);
    for (const child of list.children) resize.observe(child);
    return () => resize.disconnect();
  }, [list, current]);

  const move = (glide: boolean, spring: Transition) => (glide && !reduced ? spring : NONE);
  return createPortal(
    <>
      <motion.div
        aria-hidden="true"
        className="side-glide side-glide-current"
        initial={false}
        animate={active ? at(active.box) : { opacity: 0 }}
        transition={active ? { default: move(active.glide, SMOOTH), opacity: NONE } : NONE}
      />
      <motion.div
        aria-hidden="true"
        className="side-glide side-glide-hover"
        initial={false}
        animate={hover ? at(hover.box) : { opacity: 0 }}
        transition={hover ? { default: move(hover.glide, SNAPPY), opacity: { duration: reduced ? 0 : 0.13 } } : { duration: reduced ? 0 : 0.13 }}
      />
    </>,
    list,
  );
}
