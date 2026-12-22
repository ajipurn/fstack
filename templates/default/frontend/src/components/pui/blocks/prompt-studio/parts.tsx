import { isComposing } from "@ui-sdk/core";
import { useDismissLayer } from "../../lib/use-dismiss-layer";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { usePuiPortalProps } from "../../theme/theme";
import { createPortal } from "react-dom";
import { Swap as Crossfade } from "../../lib/swap";
import { FAST, SMOOTH, useSprings } from "./motion";
import styles from "./prompt-studio.module.css";

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/**
 * A label that crossfades when `value` changes: the old copy fades out in 100ms while the new one
 * rises 2px into place over 160ms, and the box springs to the new width.
 */
export function Swap({ value, children, className, reduced }: { value: string; children: ReactNode; className?: string; reduced: boolean }) {
  return (
    <Crossfade swapKey={value} reduced={reduced} className={cx(styles.swap, className)} itemClassName={styles.swapItem} width={{ omega: FAST, eps: 0.01 }}>
      {children}
    </Crossfade>
  );
}

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** A count whose digits roll in a fixed tabular slot. Columns are keyed from the right so units stay put. */
export function Roll({ value }: { value: number }) {
  const digits = [...String(value)];
  return (
    <span className={styles.roll}>
      <span className={styles.srOnly}>{value}</span>
      <span className={styles.rollDigits} aria-hidden="true">
        {digits.map((d, i) => (
          <span key={digits.length - i} className={styles.rollCol}>
            <span className={styles.rollStrip} style={{ "--d": d } as CSSProperties}>
              {DIGITS.map((g) => (
                <span key={g}>{g}</span>
              ))}
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * A box that follows its content's height on the smooth spring. While `hold` is set it never
 * shrinks below the height it had when the hold began.
 */
export function AutoHeight({ children, className, hold = false, reduced }: { children: ReactNode; className?: string; hold?: boolean; reduced: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const held = useRef<number | null>(null);
  const live = useRef({ reduced });
  live.current = { reduced };
  const height = useSprings(1, SMOOTH, ([h]) => {
    if (outer.current) outer.current.style.height = `${h}px`;
  });
  const sync = (animate: boolean) => {
    const el = inner.current;
    if (!el) return;
    const h = Math.max(Math.ceil(el.getBoundingClientRect().height), held.current ?? 0);
    height.set([h], animate && placed.current && !live.current.reduced);
    placed.current = true;
  };

  useLayoutEffect(() => {
    held.current = hold ? (outer.current?.getBoundingClientRect().height ?? 0) : null;
    sync(true);
  }, [hold]);

  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => sync(true));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={outer} className={cx(styles.autoHeight, className)}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

/**
 * A non-modal popover anchored under a chip, in a portal layer that carries the block's tokens.
 * Escape closes it and returns focus to the chip; a press or focus outside closes it in place.
 */
export function Popover({
  open,
  anchor,
  align,
  label,
  className,
  onClose,
  initialFocus,
  reduced,
  children,
}: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  align: "start" | "end";
  label: string;
  className?: string;
  onClose: () => void;
  initialFocus: () => HTMLElement | null | undefined;
  reduced: boolean;
  children: ReactNode;
}) {
  const portal = usePuiPortalProps();
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const popper = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (open || !present) return;
    const id = setTimeout(() => setPresent(false), reduced ? 0 : 160);
    return () => clearTimeout(id);
  }, [open, present, reduced]);

  useLayoutEffect(() => {
    if (!present) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = popper.current;
      if (!a || !el) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const x = Math.min(Math.max(8, align === "start" ? a.left : a.right - w), innerWidth - w - 8);
      const below = a.bottom + 6;
      const y = below + h > innerHeight - 8 && a.top - 6 - h >= 8 ? a.top - 6 - h : below;
      const px = (v: number) => Math.round(v * devicePixelRatio) / devicePixelRatio;
      el.style.transform = `translate(${px(x)}px, ${px(y)}px)`;
    };
    place();
    addEventListener("resize", place);
    addEventListener("scroll", place, true);
    return () => {
      removeEventListener("resize", place);
      removeEventListener("scroll", place, true);
    };
  }, [present, anchor, align]);

  useLayoutEffect(() => {
    if (open) initialFocus()?.focus({ preventScroll: true });
  }, [open]);

  useDismissLayer(open, content, restore => {
    close.current();
    if (restore) anchor.current?.focus();
  }, anchor);

  if (!present) return null;
  return createPortal(
    <div {...portal} className={styles.layer}>
      <div ref={popper} className={styles.popper}>
        <div
          ref={content}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          className={cx(styles.menu, className)}
          data-state={open ? "open" : "closed"}
          style={{ transformOrigin: align === "start" ? "0 0" : "100% 0" }}
          onKeyDown={(e) => {
            if (isComposing(e)) return;
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close.current();
            anchor.current?.focus();
          }}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (open && next && !content.current?.contains(next) && !anchor.current?.contains(next)) close.current();
          }}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
