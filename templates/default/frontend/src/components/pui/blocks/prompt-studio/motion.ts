import { useEffect, useRef } from "react";
import { Spring, Ticker } from "../../lib/spring";

/** Critically damped, by angular frequency: the smooth spring (heights, the Production marker), the
 * highlight spring (tabs and segmented controls) and the fast one (label widths). */
export const SMOOTH = 17.5;
export const FAST = 25;

/** One spring per value, written to the DOM on every frame by `write`. */
export function useSprings(count: number, omega: number, write: (x: number[]) => void) {
  const ref = useRef<{ springs: Spring[]; ticker: Ticker } | null>(null);
  const writer = useRef(write);
  writer.current = write;
  if (!ref.current) {
    const springs = Array.from({ length: count }, () => new Spring(0, { omega, eps: 0.01 }));
    const ticker = new Ticker((dt) => {
      for (const s of springs) s.step(dt);
      writer.current(springs.map((s) => s.x));
      return !springs.every((s) => s.resting);
    });
    ref.current = { springs, ticker };
  }
  useEffect(() => () => ref.current?.ticker.stop(), []);
  const s = ref.current;
  return {
    /** Moves to `to`, or jumps there when `animate` is false. */
    set(to: number[], animate: boolean) {
      to.forEach((v, i) => (animate ? (s.springs[i].target = v) : s.springs[i].snap(v)));
      if (animate) s.ticker.kick();
      else {
        s.ticker.stop();
        writer.current(s.springs.map((sp) => sp.x));
      }
    },
    get value() {
      return s.springs.map((sp) => sp.x);
    },
    get target() {
      return s.springs.map((sp) => sp.target);
    },
  };
}
