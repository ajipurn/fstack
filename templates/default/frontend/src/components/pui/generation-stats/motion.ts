import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Spring, Ticker } from "../lib/spring";
import { useReducedMotion } from "../lib/use-reduced-motion";

/** The breakdown and the error row: ω = 17.4 rad/s, fitted to the original (about 260ms to read as open). */
const HEIGHT_OMEGA = 17.4;
const FADE = "opacity 160ms cubic-bezier(0.22, 1, 0.36, 1)";

/**
 * Opens and closes an element's height on the spring while it fades over 160ms. At rest an open element is
 * `height: auto` and a closed one `height: 0px`. The first open animates from zero.
 */
export function useCollapse<T extends HTMLElement>(open: boolean, onClosed: () => void) {
  const ref = useRef<T>(null);
  const reduced = useReducedMotion();
  const latest = useRef({ open, onClosed });
  latest.current = { open, onClosed };
  const anim = useRef<{ spring: Spring; ticker: Ticker; mounted: boolean } | null>(null);
  if (!anim.current) {
    // At rest within half a pixel and 2px/s, so a close finishes about 0.6s after it starts, as in the original.
    const spring = new Spring(0, { omega: HEIGHT_OMEGA, eps: 0.5, restSpeed: 2 });
    const ticker = new Ticker((dt) => {
      const el = ref.current;
      if (!el) return false;
      if (latest.current.open) spring.target = el.scrollHeight;
      spring.step(dt);
      if (spring.resting) {
        settle(el, latest.current.open);
        return false;
      }
      el.style.height = `${Math.max(0, spring.x)}px`;
      return true;
    });
    anim.current = { spring, ticker, mounted: false };
  }
  const settle = (el: HTMLElement, isOpen: boolean) => {
    el.style.height = isOpen ? "auto" : "0px";
    if (!isOpen) latest.current.onClosed();
  };

  useLayoutEffect(() => {
    const el = ref.current;
    const a = anim.current!;
    if (!el) return;
    const first = !a.mounted;
    a.mounted = true;
    if (reduced) {
      a.ticker.stop();
      el.style.transition = "";
      el.style.opacity = open ? "1" : "0";
      a.spring.snap(open ? el.scrollHeight : 0);
      settle(el, open);
      return;
    }
    if (!a.ticker.running) a.spring.x = first ? 0 : el.getBoundingClientRect().height;
    a.spring.target = open ? el.scrollHeight : 0;
    el.style.height = `${a.spring.x}px`;
    if (first) {
      el.style.opacity = "0";
      void el.offsetHeight;
    }
    el.style.transition = FADE;
    el.style.opacity = open ? "1" : "0";
    a.ticker.kick();
  }, [open, reduced]);

  useEffect(() => () => anim.current?.ticker.stop(), []);
  return ref;
}

/** True while the element is on screen (or before the observer has reported). */
export function useOnScreen(ref: RefObject<HTMLElement | null>) {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return onScreen;
}
