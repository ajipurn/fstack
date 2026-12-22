import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Keeps the thread stuck to its bottom while it grows, gliding there on a soft lerp instead of jumping a line at a time.
 * Scrolling up releases it; `away` then asks for the jump-to-latest button. Also publishes the scroller's height as
 * `--chat-viewport`, so the last turn can fill the view and a new question starts at its top.
 */
export function useFollow(scroller: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, reduced: boolean) {
  const [away, setAway] = useState(false);
  const state = useRef({ stuck: true, raf: 0, top: 0, reduced });
  useLayoutEffect(() => {
    state.current.reduced = reduced;
  }, [reduced]);

  const follow = useCallback(() => {
    const st = state.current;
    if (st.raf) return;
    const step = () => {
      st.raf = 0;
      const el = scroller.current;
      if (!el || !st.stuck) return;
      const target = el.scrollHeight - el.clientHeight;
      const gap = target - el.scrollTop;
      if (gap <= 1 || st.reduced) {
        el.scrollTop = target;
        st.top = el.scrollTop;
        return;
      }
      el.scrollTop += Math.max(1, gap * 0.22);
      st.top = el.scrollTop;
      st.raf = requestAnimationFrame(step);
    };
    st.raf = requestAnimationFrame(step);
  }, [scroller]);

  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const st = state.current;
    const gapOf = () => el.scrollHeight - el.clientHeight - el.scrollTop;
    const measure = () => {
      el.style.setProperty("--chat-viewport", `${el.clientHeight}px`);
      if (st.stuck) follow();
      else setAway(gapOf() > 48);
    };
    const onScroll = () => {
      const gap = gapOf();
      if (el.scrollTop < st.top - 2) st.stuck = false;
      if (gap < 2) st.stuck = true;
      st.top = el.scrollTop;
      setAway(!st.stuck && gap > 48);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && el.scrollHeight > el.clientHeight) st.stuck = false;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(inner);
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(st.raf);
      st.raf = 0;
    };
  }, [scroller, content, follow]);

  /** Sticks to the bottom and glides there. */
  const stick = useCallback(() => {
    state.current.stuck = true;
    setAway(false);
    follow();
  }, [follow]);

  /** Puts the thread at a saved position at once, or at its bottom for null. */
  const place = useCallback(
    (top: number | null) => {
      const el = scroller.current;
      const st = state.current;
      if (!el) return;
      cancelAnimationFrame(st.raf);
      st.raf = 0;
      st.stuck = top == null;
      el.scrollTop = top ?? el.scrollHeight;
      st.top = el.scrollTop;
      setAway(top != null && el.scrollHeight - el.clientHeight - el.scrollTop > 48);
    },
    [scroller],
  );

  /** Where to reopen the thread later: null while it is stuck to the bottom. */
  const position = useCallback(() => (state.current.stuck ? null : (scroller.current?.scrollTop ?? null)), [scroller]);

  return { away, stick, place, position };
}
