"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  type AnimationPlaybackControls,
  type Variants,
} from "motion/react";
import { IconX } from "@tabler/icons-react";
import { Button, IconButton } from "../../button/button";
import { motionTokens } from "../../lib/motion-tokens";
import { usePuiPortalProps } from "../../theme/theme";
import { Tooltip } from "../../tooltip/tooltip";
import "../../lib/pui-foundation.css";
import control from "../../lib/control.module.css";
import styles from "./selection-toolbar.module.css";

export interface SelectionAction {
  /** Button text. Also the React key, so keep labels unique. */
  label: string;
  icon?: ReactNode;
  /** Runs the action on your selection; the bar does not know which items are selected. */
  onClick: () => void;
  /** Draws the action in the danger color, for deletes and other actions that lose data. */
  destructive?: boolean;
}

export interface SelectionToolbarProps {
  /** Number of selected items. The bar mounts above 0 and leaves at 0. */
  count: number;
  /** Bulk actions rendered as buttons after the count. */
  actions: SelectionAction[];
  /** Called by the clear button. Reset your selection here. */
  onClear: () => void;
  /** Singular noun for screen readers, which hear "7 projects selected"; an s is added when count is not 1. The bar shows "7 selected". */
  noun?: string;
  /**
   * "inline" (the default) draws the bar where it renders. "floating" portals it to the foot of the viewport, above the
   * safe area, centred over `anchor` and following its box as it resizes or the page scrolls.
   */
  placement?: "inline" | "floating";
  /** With "floating": the element the bar centres over, such as the table's panel. Without it, the viewport. */
  anchor?: HTMLElement | null | RefObject<HTMLElement | null>;
  /** The buttons' size on the control ramp, and the bar around them. */
  size?: "sm" | "md";
  /** "raised" sits on a raised surface; "inverted" is a dark bar that stands out over busy content. */
  appearance?: "raised" | "inverted";
  className?: string;
}

const { duration, ease, spring, blur } = motionTokens;

const textIn = { duration: duration.standard, ease: ease.enter };
const textOut = { duration: duration.fast, ease: ease.standard };
// Reduced motion keeps plain 100ms fades and drops every movement.
const fade = { duration: duration.instant, ease: "easeOut" } as const;
const blurred = `blur(${blur.subtle}px)`;

const barMotion: Variants = {
  hidden: { opacity: 0, y: 10, scale: 0.97 },
  shown: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      ...spring.smooth,
      opacity: { duration: duration.fast, ease: ease.enter },
    },
  },
  // Leaves faster than it arrives: a short tween instead of the spring.
  gone: {
    opacity: 0,
    y: 6,
    scale: 0.98,
    transition: {
      ...textOut,
      opacity: { duration: duration.exit, ease: ease.standard },
    },
  },
};
const barReduced: Variants = {
  hidden: { opacity: 0, y: 0, scale: 1 },
  shown: { opacity: 1, y: 0, scale: 1, transition: fade },
  gone: { opacity: 0, transition: fade },
};

/** `custom` is the roll direction: 1 when the count grew, -1 when it shrank. */
const digits: Variants = {
  enter: (direction: number) => ({
    opacity: 0,
    filter: blurred,
    y: `${0.6 * direction}em`,
  }),
  center: {
    opacity: 1,
    filter: "blur(0px)",
    y: 0,
    transition: { y: spring.snappy, opacity: textIn, filter: textIn },
  },
  exit: (direction: number) => ({
    opacity: 0,
    filter: blurred,
    y: `${-0.6 * direction}em`,
    transition: textOut,
  }),
};
const digitsReduced: Variants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: fade },
  exit: { opacity: 0, transition: fade },
};

/** The left edge and width of the anchor's box within the viewport, or the whole viewport. */
function useAnchorBox(anchor: SelectionToolbarProps["anchor"], enabled: boolean) {
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const target = () => (anchor && "current" in anchor ? anchor.current : anchor) ?? null;
    const measure = () => {
      const node = target();
      const viewport = document.documentElement.clientWidth;
      if (!node) return setBox({ left: 0, width: viewport });
      const rect = node.getBoundingClientRect();
      const left = Math.max(0, rect.left);
      setBox({ left, width: Math.max(0, Math.min(viewport, rect.right) - left) });
    };
    measure();
    const node = target();
    const observer = node && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (node) observer?.observe(node);
    window.addEventListener("resize", measure);
    // Any scroller can move the anchor sideways, such as a page that scrolls horizontally.
    window.addEventListener("scroll", measure, { capture: true, passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, { capture: true });
    };
  }, [enabled, anchor]);
  return box;
}

/** A bar that appears while items are selected, showing a rolling count, bulk actions and a clear button. */
export function SelectionToolbar({
  count,
  actions,
  onClear,
  noun = "item",
  placement = "inline",
  anchor,
  size = "sm",
  appearance = "raised",
  className,
}: SelectionToolbarProps) {
  const reduced = useReducedMotion();
  const floating = placement === "floating";
  const box = useAnchorBox(anchor, floating);
  const portal = usePuiPortalProps();
  // The floating dock portals to the body, which only exists after the first commit.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Escape clears the selection while focus is in the bar, without closing a dialog around it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    onClear();
  };

  const bar = (
    <AnimatePresence initial={false}>
      {count > 0 && (
        <motion.div
          key="bar"
          role="toolbar"
          aria-label="Selection actions"
          aria-keyshortcuts="Escape"
          className={[styles.bar, control[size], className].filter(Boolean).join(" ")}
          data-appearance={appearance}
          data-placement={placement}
          data-size={size}
          variants={reduced ? barReduced : barMotion}
          initial="hidden"
          animate="shown"
          exit="gone"
          onKeyDown={onKeyDown}
        >
          <SelectionCount count={count} noun={noun} reduced={reduced} />
          <span className={styles.divider} aria-hidden="true" />
          <div className={styles.actions}>
            {actions.map((action) => (
              <Button
                key={action.label}
                variant={action.destructive ? "ghost-danger" : "ghost"}
                size={size}
                className={action.destructive ? styles.danger : undefined}
                onClick={action.onClick}
              >
                {action.icon && (
                  <span className={styles.actionIcon} aria-hidden="true">
                    {action.icon}
                  </span>
                )}
                {action.label}
              </Button>
            ))}
          </div>
          <Tooltip content="Clear selection">
            <IconButton variant="ghost" size={size} className={styles.clear} aria-label="Clear selection" onClick={onClear}>
              <IconX size={16} strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden="true" />
            </IconButton>
          </Tooltip>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (!floating) return bar;
  if (!mounted || !box) return null;
  const dock = { "--_left": `${box.left}px`, "--_width": `${box.width}px` } as CSSProperties;
  return createPortal(
    <div {...portal} className={styles.dock} style={dock} data-slot="selection-dock">
      {bar}
    </div>,
    document.body,
  );
}

function SelectionCount({
  count,
  noun,
  reduced,
}: {
  count: number;
  noun: string;
  reduced: boolean;
}) {
  // The direction is derived during render, so the entering and the leaving number agree on it in the same commit.
  const [roll, setRoll] = useState({ count, direction: 1 });
  if (roll.count !== count)
    setRoll({ count, direction: count > roll.count ? 1 : -1 });

  // The slot's width follows the text's natural width on a spring, so the actions slide instead of jumping.
  const rowRef = useRef<HTMLSpanElement>(null);
  const width = useMotionValue<number | "auto">("auto");
  useLayoutEffect(() => {
    let measured = false;
    let spring: AnimationPlaybackControls | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      spring?.stop();
      if (!measured || reduced) {
        measured = true;
        width.jump(next);
        return;
      }
      spring = animate(width, next, motionTokens.spring.morph);
    });
    observer.observe(rowRef.current!);
    return () => {
      observer.disconnect();
      spring?.stop();
    };
  }, [reduced, width]);

  return (
    <span className={styles.count}>
      <motion.span
        className={styles.countSlot}
        aria-hidden="true"
        style={{ width }}
      >
        <span ref={rowRef} className={styles.countRow}>
          <span className={styles.countNumber}>
            <AnimatePresence
              mode="popLayout"
              initial={false}
              custom={roll.direction}
            >
              <motion.span
                key={count}
                className={styles.digits}
                custom={roll.direction}
                variants={reduced ? digitsReduced : digits}
                initial="enter"
                animate="center"
                exit="exit"
              >
                {count}
              </motion.span>
            </AnimatePresence>
          </span>
          <span className={styles.words}> selected</span>
        </span>
      </motion.span>
      <span className={styles.srOnly} aria-live="polite">
        {`${count} ${noun}${count === 1 ? "" : "s"} selected`}
      </span>
    </span>
  );
}
