"use client";

import { forwardRef, type TextareaHTMLAttributes } from "react";
import { useField, type FieldProps } from "../lib/field";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import s from "./textarea.module.css";

export interface TextareaProps extends FieldProps, TextareaHTMLAttributes<HTMLTextAreaElement> {
  resize?: "none" | "vertical" | "both";
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, hideLabel, description, error, rootClassName, id, size = "md", className, rows = 4,
    resize = "vertical", style, ...props }, ref,
) {
  const field = useField(id, { label, hideLabel, description, error, rootClassName }, props["aria-describedby"]);
  return field.wrap(
    <textarea
      {...props}
      {...field.attributes}
      aria-invalid={field.attributes["aria-invalid"] ?? props["aria-invalid"]}
      ref={ref}
      data-slot="textarea"
      data-size={size}
      rows={rows}
      style={{ resize, ...style }}
      className={[control.control, control.input, control.focus, control[size], s.area, className].filter(Boolean).join(" ")}
    />,
  );
});
