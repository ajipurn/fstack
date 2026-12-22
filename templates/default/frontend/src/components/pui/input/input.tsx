"use client";

import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { useField, type FieldProps } from "../lib/field";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import styles from "./input.module.css";

export interface InputProps extends FieldProps, Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  startAdornment?: ReactNode;
  endAdornment?: ReactNode;
  /** Native character count, independent of the control's size. */
  htmlSize?: number;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hideLabel, description, error, rootClassName, id, className, size = "md",
    htmlSize, startAdornment, endAdornment, ...props }, ref,
) {
  const field = useField(id, { label, hideLabel, description, error, rootClassName }, props["aria-describedby"]);
  const input = (
    <input
      {...props}
      {...field.attributes}
      size={htmlSize}
      aria-invalid={field.attributes["aria-invalid"] ?? props["aria-invalid"]}
      ref={ref}
      data-slot="input"
      data-size={size}
      className={[control.control, control.focus, control.input, control[size], styles.input, className].filter(Boolean).join(" ")}
    />
  );
  if (startAdornment == null && endAdornment == null) return field.wrap(input);
  return field.wrap(
    <span className={[styles.group, control[size]].join(" ")} data-slot="input-group">
      {startAdornment != null && <span className={styles.start} data-slot="start-adornment">{startAdornment}</span>}
      {input}
      {endAdornment != null && <span className={styles.end} data-slot="end-adornment">{endAdornment}</span>}
    </span>,
  );
});
