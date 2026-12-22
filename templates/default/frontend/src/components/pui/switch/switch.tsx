"use client";

import { forwardRef, useId, type ComponentPropsWithoutRef, type ReactNode } from "react";
import * as Toggle from "@radix-ui/react-switch";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import styles from "./switch.module.css";

export interface SwitchProps extends ComponentPropsWithoutRef<typeof Toggle.Root> {
  label?: ReactNode;
  size?: "sm" | "md" | "lg";
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { label, id, size = "md", className, ...props }, ref,
) {
  const generated = useId();
  const key = id ?? generated;
  const track = (
    <Toggle.Root {...props} ref={ref} id={key} data-size={size} data-slot="switch"
      className={[control.focus, styles.track, className].filter(Boolean).join(" ")}>
      <Toggle.Thumb className={styles.thumb} data-slot="thumb" />
    </Toggle.Root>
  );
  if (label == null) return track;
  return (
    <span data-slot="switch-row" className={[control[size], styles.row].join(" ")}>
      {track}
      <label htmlFor={key}>{label}</label>
    </span>
  );
});
export default Switch;
