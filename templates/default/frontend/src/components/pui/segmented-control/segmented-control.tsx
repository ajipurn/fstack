"use client";

import { groupIndex } from "../lib/keyboard";
import { type ReactNode, type KeyboardEvent } from "react";
import { useScrollStrip } from "../lib/scroll-strip";
import type { ControlSize } from "../lib/field";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import s from "./segmented-control.module.css";

export interface Segment<V extends string = string> {
  value: V;
  label: string;
  accessory?: ReactNode;
  disabled?: boolean;
}
export interface SegmentedControlProps<V extends string = string> {
  options: readonly Segment<V>[];
  value: V;
  onValueChange: (value: V) => void;
  label?: string;
  onOptionIntent?: (value: V) => void;
  size?: ControlSize;
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<V extends string = string>({
  options, value, onValueChange, label, onOptionIntent, size = "md", fullWidth, className,
}: SegmentedControlProps<V>) {
  const strip = useScrollStrip();
  const enabled = options.filter((option) => !option.disabled);
  const tabStop = enabled.find((option) => option.value === value) ?? enabled[0];
  function navigate(event: KeyboardEvent<HTMLButtonElement>, key: V) {
    const index = enabled.findIndex(option => option.value === key);
    const target = groupIndex(event, index, enabled.length, true);
    if (target < 0) return;
    event.preventDefault();
    const next = enabled[target];
    strip.current?.querySelectorAll<HTMLButtonElement>("button:enabled")[target]?.focus({ preventScroll: true });
    if (next.value !== value) onValueChange(next.value);
  }
  return (
    <div ref={strip} role="group" aria-label={label} data-slot="segments" data-full={fullWidth || undefined}
      className={[s.strip, control[size], className].filter(Boolean).join(" ")}>
      {options.map((option) => (
        <button type="button" key={option.value} disabled={option.disabled}
          className={s.option} data-slot="segment" aria-pressed={option.value === value}
          tabIndex={tabStop === option ? 0 : -1}
          onPointerEnter={() => { if (!option.disabled) onOptionIntent?.(option.value); }}
          onFocus={() => onOptionIntent?.(option.value)}
          onKeyDown={(event) => navigate(event, option.value)}
          onClick={() => { if (value !== option.value) onValueChange(option.value); }}>
          {option.label}{option.accessory}
        </button>
      ))}
    </div>
  );
}
export default SegmentedControl;
