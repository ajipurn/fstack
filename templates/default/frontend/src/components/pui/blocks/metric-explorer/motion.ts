import { useLayoutEffect, useRef, type RefObject } from "react";
import { Spring, Ticker } from "../../lib/spring";

/**
 * One critically damped spring drives every moving part: the card-to-panel morph, the sliding
 * highlights, the chart's domain and line morphs, and the counter. ω = 17.5 rad/s settles in about
 * 0.6 s without overshoot.
 */
export const OMEGA = 17.5;

/**
 * Slides an absolutely positioned indicator under the selected child of a track. The first placement
 * and every resize snap; a change of selection springs x and width together.
 */
export function useIndicator(
  track: RefObject<HTMLElement | null>,
  indicator: RefObject<HTMLElement | null>,
  selector: string,
  selected: number,
  reduced: boolean,
) {
  const state = useRef<{ x: Spring; w: Spring; ticker: Ticker; placed: boolean } | null>(null);
  const latest = useRef({ selected, reduced });
  latest.current = { selected, reduced };
  if (!state.current) {
    const x = new Spring(0, { omega: OMEGA, eps: 0.01 });
    const w = new Spring(0, { omega: OMEGA, eps: 0.01 });
    const ticker = new Ticker((dt) => {
      x.step(dt);
      w.step(dt);
      write();
      return !(x.resting && w.resting);
    });
    state.current = { x, w, ticker, placed: false };
  }
  const write = () => {
    const el = indicator.current;
    const s = state.current!;
    if (!el) return;
    el.style.width = `${s.w.x}px`;
    el.style.transform = s.x.x ? `translateX(${s.x.x}px)` : "none";
  };

  const measure = (animate: boolean) => {
    const { selected, reduced } = latest.current;
    const item = track.current?.querySelectorAll<HTMLElement>(selector)[selected];
    const s = state.current!;
    if (!item) return;
    const x = item.offsetLeft;
    const w = item.offsetWidth;
    if (!animate || reduced || !s.placed) {
      s.x.snap(x);
      s.w.snap(w);
      s.placed = true;
      s.ticker.stop();
      write();
      return;
    }
    s.x.target = x;
    s.w.target = w;
    s.ticker.kick();
  };

  useLayoutEffect(() => {
    measure(true);
  });

  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(el);
    for (const child of el.querySelectorAll(selector)) ro.observe(child);
    return () => {
      ro.disconnect();
      state.current?.ticker.stop();
    };
  }, [track, selector]);
}
