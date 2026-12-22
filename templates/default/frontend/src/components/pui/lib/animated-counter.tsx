import { useLayoutEffect, useRef, useState } from "react";
import { Spring, Ticker, type SpringConfig } from "./spring";
import { useReducedMotion } from "./use-reduced-motion";
import styles from "./animated-counter.module.css";

/** One place in the number: a digit column keyed by its place, or a fixed symbol. */
interface Part {
  key: string;
  digit: boolean;
  char: string;
}

const NUMBER = /^([^\d]*)(\d[\d,]*)(?:\.(\d+))?(.*)$/;

/** Digits are keyed by place; a group comma is keyed by how many digits sit to its right. */
function parse(text: string): Part[] {
  const m = NUMBER.exec(text);
  if (!m) return [{ key: "text", digit: false, char: text }];
  const [, prefix, int, frac = "", suffix] = m;
  const parts: Part[] = [];
  if (prefix) parts.push({ key: "prefix", digit: false, char: prefix });
  let right = int.replace(/,/g, "").length;
  for (const c of int) {
    if (c === ",") parts.push({ key: `g${right}`, digit: false, char: c });
    else parts.push({ key: `i${--right}`, digit: true, char: c });
  }
  if (frac) parts.push({ key: "dot", digit: false, char: "." });
  [...frac].forEach((c, k) => parts.push({ key: `f${k}`, digit: true, char: c }));
  if (suffix) parts.push({ key: "suffix", digit: false, char: suffix });
  return parts;
}

const numeric = (text: string) => parseFloat(text.replace("−", "-").replace(/[^\d.-]/g, "")) || 0;

/** A column of the merged layout: where its digit rolls from and to, or that it enters or leaves. */
interface Column extends Part {
  from: number | null;
  to: number | null;
}

/** Union of both layouts, digits aligned on the decimal point; the new value's symbols win. */
function merge(from: string, to: string): Column[] {
  const a = parse(from);
  const b = parse(to);
  const digitOf = (parts: Part[], key: string) => {
    const p = parts.find((q) => q.key === key);
    return p ? +p.char : null;
  };
  const sym = (key: string) => b.find((p) => p.key === key) ?? a.find((p) => p.key === key);
  const places = (parts: Part[], prefix: string) => parts.filter((p) => p.key[0] === prefix).length;
  const ints = Math.max(places(a, "i"), places(b, "i"));
  const fracs = Math.max(places(a, "f"), places(b, "f"));
  const cols: Column[] = [];
  const pushSym = (key: string) => {
    const p = sym(key);
    if (p) cols.push({ ...p, from: null, to: null });
  };
  const pushDigit = (key: string) => {
    const from = digitOf(a, key);
    const to = digitOf(b, key);
    cols.push({ key, digit: true, char: String(to ?? from), from, to });
  };
  pushSym("text");
  pushSym("prefix");
  for (let k = ints - 1; k >= 0; k--) {
    pushSym(`g${k + 1}`);
    pushDigit(`i${k}`);
  }
  if (fracs) pushSym("dot");
  for (let k = 0; k < fracs; k++) pushDigit(`f${k}`);
  pushSym("suffix");
  return cols;
}

const mod10 = (n: number) => String(((n % 10) + 10) % 10);

/** ω = 17.5 rad/s, critically damped: a roll settles in about 0.6 s without overshoot. */
const ROLL: SpringConfig = { omega: 17.5 };

export interface AnimatedCounterProps {
  /** The number as shown, such as "$4,642.07", "12%" or "3 pts". */
  value: string;
  /** Shown on first paint, rolling to `value` on mount. */
  initial?: string;
  /** Swap at once instead of rolling. Defaults to the viewer's reduced-motion preference. */
  reduced?: boolean;
  /** The spring the digits roll on. */
  spring?: SpringConfig;
  /** Blur, in px, of a digit halfway through its turn. */
  blur?: number;
  /**
   * "keep" shows every space ("3 pts" never wraps away from its number); "collapse" drops a symbol's leading space
   * from view, so "100 GB" shows as "100GB" while the screen-reader copy still reads the space.
   */
  spaces?: "keep" | "collapse";
}

/**
 * A number whose digits roll like an odometer to the new value: each column turns through the digits in between,
 * upward when the value grows and downward when it shrinks, on a spring.
 */
export function AnimatedCounter({ value: text, initial, reduced: reducedProp, spring = ROLL, blur = 2, spaces = "keep" }: AnimatedCounterProps) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedProp ?? prefersReduced;
  const visible = (t: string) => (spaces === "keep" ? t.replace(/ /g, "\u00a0") : t);
  const value = visible(text);
  const [from, setFrom] = useState(() => (reduced ? value : visible(initial ?? text)));
  const columns = merge(from, value);
  const els = useRef(new Map<string, HTMLSpanElement>());
  const draw = useRef<() => void>(() => {});
  const settle = useRef<() => void>(() => {});
  const anim = useRef<{ p: Spring; ticker: Ticker } | null>(null);
  if (!anim.current) {
    const p = new Spring(1, { ...spring, eps: 0.0005 });
    const ticker = new Ticker((dt) => {
      p.step(dt);
      draw.current();
      if (!p.resting) return true;
      settle.current();
      return false;
    });
    anim.current = { p, ticker };
  }

  // Glyph text is written here, never by React, so a roll and a re-render cannot fight over it.
  draw.current = () => {
    const p = anim.current!.p.x;
    const up = numeric(value) >= numeric(from);
    for (const col of columns) {
      const el = els.current.get(col.key);
      if (!el || !col.digit) continue;
      const [sizer, a, b] = el.children as unknown as HTMLElement[];
      if (col.from === null || col.to === null) {
        // Entering or leaving: the column opens or closes while its digit stays put.
        const shown = col.from === null ? p : 1 - p;
        a.textContent = String(col.to ?? col.from);
        b.textContent = "";
        el.style.width = shown < 1 ? `${sizer.offsetWidth * shown}px` : "";
        el.style.opacity = shown < 1 ? String(shown * shown) : "";
        continue;
      }
      let end = col.to;
      if (up && end < col.from) end += 10;
      if (!up && end > col.from) end -= 10;
      const v = col.from + (end - col.from) * p;
      const lo = Math.floor(v + 1e-9);
      const f = Math.min(1, Math.max(0, v - lo));
      a.textContent = mod10(lo);
      b.textContent = f > 0 ? mod10(lo + 1) : "";
      if (f === 0) {
        a.style.cssText = b.style.cssText = "";
        continue;
      }
      const blurOut = blur ? `; filter: blur(${(blur * f).toFixed(2)}px)` : "";
      const blurIn = blur ? `; filter: blur(${(blur * (1 - f)).toFixed(2)}px)` : "";
      a.style.cssText = `transform: translateY(${-f}em); opacity: ${1 - f}${blurOut}`;
      b.style.cssText = `transform: translateY(${1 - f}em); opacity: ${f}${blurIn}`;
    }
  };
  // When the roll settles, the merged layout collapses to the new value.
  settle.current = () => {
    if (from !== value) setFrom(value);
  };

  useLayoutEffect(() => {
    const a = anim.current!;
    if (from === value) {
      a.ticker.stop();
      a.p.snap(1);
      draw.current();
      return;
    }
    if (reduced) {
      setFrom(value);
      return;
    }
    a.p.snap(0);
    a.p.target = 1;
    draw.current();
    a.ticker.kick();
  }, [from, value, reduced]);

  useLayoutEffect(() => () => anim.current?.ticker.stop(), []);

  return (
    <span className={styles.counter} data-spaces={spaces}>
      <span className={styles.srOnly}>{value}</span>
      <span className={styles.value} aria-hidden="true">
        {columns.map((col) =>
          col.digit ? (
            <span
              key={col.key}
              className={styles.column}
              ref={(el) => {
                if (el) els.current.set(col.key, el);
                else els.current.delete(col.key);
              }}
            >
              <span className={styles.sizer}>0</span>
              <span className={styles.glyph} />
              <span className={`${styles.glyph} ${styles.next}`} />
            </span>
          ) : (
            <span key={col.key} className={styles.symbol}>
              {col.char}
            </span>
          ),
        )}
      </span>
    </span>
  );
}
