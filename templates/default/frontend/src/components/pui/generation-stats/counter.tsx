import { useEffect, useLayoutEffect, useRef } from "react";
import { Spring, Ticker } from "../lib/spring";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { DASH } from "./model";

/** ω fitted to the original's live first-token clock: it trails a steady count by 2/ω ≈ 140ms. */
const GLIDE_OMEGA = 14;

interface CounterProps {
  /** The value to glide to; null shows a dash. */
  value: number | null;
  /** Epoch ms. While set, the value counts up live as the time since then and `value` is ignored. */
  clock?: number | null;
  format: (n: number) => string;
  /** The smallest step the format shows, so the glide knows when it has arrived. */
  step?: number;
  className?: string;
}

/**
 * A number that glides toward each new value in tabular numerals and writes its own text, so counting re-renders
 * nothing else. A drop (a new request) cuts straight to the new value, and so does reduced motion.
 */
export function Counter({ value, clock = null, format, step = 1, className }: CounterProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  const props = useRef({ clock, format, reduced });
  props.current = { clock, format, reduced };
  const state = useRef<{ spring: Spring; ticker: Ticker; shown: boolean } | null>(null);
  if (!state.current) {
    const spring = new Spring(0, { omega: GLIDE_OMEGA, eps: step * 0.3 });
    const ticker = new Ticker((dt) => {
      const { clock, format, reduced } = props.current;
      if (clock != null) spring.target = Date.now() - clock;
      if (reduced) spring.snap();
      else spring.step(dt);
      write(format(spring.x));
      return clock != null || !spring.resting;
    });
    state.current = { spring, ticker, shown: false };
  }
  const write = (text: string) => {
    if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
  };

  useLayoutEffect(() => {
    const s = state.current!;
    const target = clock != null ? Math.max(0, Date.now() - clock) : value;
    if (target == null) {
      s.ticker.stop();
      s.shown = false;
      write(DASH);
      return;
    }
    const cut = !s.shown || reduced || target < s.spring.x - step / 2;
    s.shown = true;
    if (cut) {
      s.spring.snap(target);
      write(format(target));
      if (clock == null) {
        s.ticker.stop();
        return;
      }
    } else s.spring.target = target;
    s.ticker.kick();
  });

  useEffect(() => () => state.current?.ticker.stop(), []);
  return <span ref={ref} className={className} />;
}
