"use client";

import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState,
  type ComponentPropsWithoutRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import * as Box from "@radix-ui/react-checkbox";
import { motion } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { useReducedMotion } from "../lib/use-reduced-motion";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import styles from "./checkbox.module.css";

export interface CheckboxProps extends Omit<ComponentPropsWithoutRef<typeof Box.Root>, "onCheckedChange"> {
  label?: ReactNode;
  description?: ReactNode;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: "sm" | "md" | "lg";
}

type Mark = "unchecked" | "checked" | "indeterminate";
// Tabler's check and minus drawn through three points each, so the check folds flat into the dash and back.
const shapes = { checked: "M5 12L10 17L20 7", indeterminate: "M5 12L12 12L19 12" };
const markOf = (state: Box.CheckedState | undefined): Mark =>
  state === "indeterminate" ? state : state === true ? "checked" : "unchecked";

export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
  { label, description, indeterminate, onCheckedChange, size = "md", className, id, ...props }, ref,
) {
  const generated = useId();
  const key = id ?? generated;
  const hint = description != null ? key + "-hint" : undefined;
  const root = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => root.current!, []);
  const reduced = useReducedMotion();
  const still = useRef(reduced);
  still.current = reduced;
  // Follow the state Radix renders, so uncontrolled boxes and form resets animate too.
  const [mark, setMark] = useState(() => markOf(indeterminate ? "indeterminate" : props.checked ?? props.defaultChecked));
  // While the fill grows the box stays light, and takes the colour once the fill lands.
  const [filling, setFilling] = useState(false);
  useLayoutEffect(() => {
    const button = root.current;
    if (!button) return;
    const current = (): Mark => {
      const state = button.dataset.state;
      return state === "checked" || state === "indeterminate" ? state : "unchecked";
    };
    let shown = current();
    let timer = 0;
    const land = () => {
      clearTimeout(timer);
      setFilling(false);
    };
    const read = () => {
      const next = current();
      const grow = shown === "unchecked" && next !== "unchecked" && !still.current;
      shown = next;
      setMark(next);
      clearTimeout(timer);
      setFilling(grow);
      // A box that is hidden mid-change never ends its transition.
      if (grow) timer = window.setTimeout(land, 1000);
    };
    const landed = (event: TransitionEvent) => {
      if (event.pseudoElement === "::before" && event.propertyName === "scale") land();
    };
    setMark(shown);
    // Render the mark before the next paint, in the same frame as the box colour.
    const observer = new MutationObserver(() => flushSync(read));
    observer.observe(button, { attributeFilter: ["data-state"] });
    button.addEventListener("transitionend", landed);
    button.addEventListener("transitioncancel", landed);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      button.removeEventListener("transitionend", landed);
      button.removeEventListener("transitioncancel", landed);
    };
  }, []);
  const on = mark !== "unchecked";
  const fade = { duration: on ? motionTokens.duration.instant : motionTokens.duration.fast, ease: motionTokens.ease.standard };
  // A mixed summary can represent either underlying boolean. Let Radix toggle that boolean.
  const box = (
    <Box.Root
      {...props}
      id={key}
      ref={root}
      data-size={size}
      data-slot="checkbox"
      data-filling={filling || undefined}
      aria-describedby={[props["aria-describedby"], hint].filter(Boolean).join(" ") || undefined}
      {...(indeterminate && { "aria-checked": "mixed" as const, "data-state": "indeterminate" })}
      onCheckedChange={(next) => onCheckedChange?.(next === true)}
      className={[styles.box, control.focus, className].filter(Boolean).join(" ")}
    >
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}
        strokeLinecap="round" strokeLinejoin="round">
        <motion.path initial={false}
          animate={{ d: mark === "indeterminate" ? shapes.indeterminate : shapes.checked, pathLength: on ? 1 : 0, opacity: on ? 1 : 0 }}
          transition={reduced ? { duration: 0 }
            : { d: motionTokens.spring.morph, pathLength: motionTokens.spring.snappy, opacity: fade }} />
      </svg>
    </Box.Root>
  );
  if (label == null && !hint) return box;
  return (
    <span className={styles.row} data-slot="checkbox-row">
      {box}
      <span className={styles.copy}>
        {label != null && <label htmlFor={key}>{label}</label>}
        {hint && <span className={styles.hint} id={hint}>{description}</span>}
      </span>
    </span>
  );
});
