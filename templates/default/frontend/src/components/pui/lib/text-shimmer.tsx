import { useEffect, useRef } from "react";
import { useReducedMotion } from "./use-reduced-motion";
import styles from "./text-shimmer.module.css";

/** A bell-shaped band 4.4em wide: [offset from the band's leading edge in em, share of the highlight]. */
const BAND: [number, number][] = [
  [-4.4, 0],
  [-3.3, 50],
  [-2.64, 90],
  [-2.2, 100],
  [-1.76, 90],
  [-1.1, 50],
  [0, 0],
];

/** The band `p` of the way across (0 parks it just before the text), at `strength` of its full brightness. */
function gradient(p: number, strength: number) {
  const pct = (p * 100).toFixed(2);
  const lead = p * 4.4;
  const mix = (share: number) => `color-mix(in oklab, var(--ts-highlight) ${(share * strength).toFixed(1)}%, var(--ts-base))`;
  const stops = BAND.map(([em, share]) => `${mix(share)} calc(${pct}% + ${(lead + em).toFixed(3)}em)`);
  return `linear-gradient(90deg, var(--ts-base), ${stops.join(", ")}, var(--ts-base))`;
}

export interface TextShimmerProps {
  children: string;
  className?: string;
  /** Sweeps while true. An inactive label shows in its own colour. */
  active?: boolean;
  /** Ends in an ellipsis instead of overflowing its slot. */
  truncate?: boolean;
  /** How the label sits in its line. */
  display?: "block" | "inline" | "inline-block";
  /** Milliseconds a pass takes. */
  sweep?: number;
  /** Milliseconds of rest between passes. */
  pause?: number;
  /** Milliseconds before the first pass, so a label that rises in settles first. */
  delay?: number;
  /** Milliseconds over which the band fades in on the first pass; 0 starts it at full brightness. */
  ramp?: number;
  /** Under reduced motion: "plain" shows the label in its own colour, "muted" parks the band so it reads in the muted base. */
  reducedTone?: "plain" | "muted";
}

/**
 * A working label: a light band in the text's own colour sweeps across a muted copy of it, with a short rest between
 * passes. It only runs while on screen and while the page is visible, and resumes where it stopped.
 */
export function TextShimmer({
  children,
  className,
  active = true,
  truncate,
  display = "block",
  sweep = 1800,
  pause = 600,
  delay = 160,
  ramp = 0,
  reducedTone = "plain",
}: TextShimmerProps) {
  const label = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  const sweeping = active && !reduced;

  useEffect(() => {
    const el = label.current;
    if (!el || !sweeping) return;
    let raf = 0;
    let t = -delay;
    let last = 0;
    let onScreen = true;
    const cycle = sweep + pause;
    const frame = (now: number) => {
      raf = 0;
      if (last) t += Math.min(now - last, 64);
      last = now;
      const phase = ((t % cycle) + cycle) % cycle;
      const strength = ramp ? Math.min(1, Math.max(0, t) / ramp) : 1;
      el.style.backgroundImage = gradient(t < 0 || phase > sweep ? 0 : phase / sweep, strength);
      schedule();
    };
    const schedule = () => {
      if (!raf && onScreen && document.visibilityState === "visible") raf = requestAnimationFrame(frame);
    };
    const halt = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    };
    const io = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry.isIntersecting;
        if (onScreen) schedule();
        else halt();
      },
      { rootMargin: "64px" },
    );
    io.observe(el);
    const onVisibility = () => (document.visibilityState === "visible" ? schedule() : halt());
    document.addEventListener("visibilitychange", onVisibility);
    el.style.backgroundImage = gradient(0, ramp ? 0 : 1);
    schedule();
    return () => {
      halt();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      el.style.backgroundImage = "";
    };
  }, [sweeping, sweep, pause, delay, ramp]);

  const state = sweeping ? "active" : active && reducedTone === "muted" ? "muted" : "idle";
  return (
    <span
      className={className ? `${styles.shimmer} ${className}` : styles.shimmer}
      data-state={state}
      data-display={display}
      data-truncate={truncate || undefined}
      aria-busy={active || undefined}
    >
      <span className={styles.stage}>
        <span ref={label} className={styles.label}>
          {children}
        </span>
      </span>
    </span>
  );
}
