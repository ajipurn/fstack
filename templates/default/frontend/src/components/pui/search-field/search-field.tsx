"use client";

import { inputHints, isComposing } from "@ui-sdk/core";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { IconSearch, IconX } from "@tabler/icons-react";
import { Input, type InputProps } from "../input/input";
import { IconButton } from "../button/button";
import s from "./search-field.module.css";

export interface SearchFieldProps extends Omit<InputProps, "type" | "value" | "defaultValue" | "startAdornment" | "endAdornment"> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  clearLabel?: string;
}

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { value, defaultValue, onChange, onValueChange, onKeyDown, className, clearLabel = "Clear search", ...props }, ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  const [text, setText] = useState(defaultValue ?? "");
  const clearable = !!(value ?? text) && !props.disabled && !props.readOnly;

  useEffect(() => {
    const node = input.current;
    const form = node?.form;
    if (!node || !form || value !== undefined) return;
    // A click-triggered reset can run microtasks before the browser restores the value.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const reset = () => {
      clearTimeout(pending);
      pending = setTimeout(() => setText(node.value), 0);
    };
    form.addEventListener("reset", reset);
    return () => {
      clearTimeout(pending);
      form.removeEventListener("reset", reset);
    };
  }, [value, props.form]);

  function clear() {
    const node = input.current;
    if (!node || !clearable) return;
    node.focus({ preventScroll: true });
    // A native form reset can leave React tracking the previous value. Sync it
    // through the element setter before dispatching the new, empty value.
    node.value = value ?? text;
    const prototype = node.ownerDocument.defaultView!.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, "");
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }

  return (
    <Input {...inputHints("search")} {...props} type="search" ref={input} value={value} defaultValue={defaultValue}
      className={[s.search, className].filter(Boolean).join(" ")}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setText(next);
        onChange?.(event);
        onValueChange?.(next);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === "Escape" && clearable && !event.defaultPrevented && !isComposing(event)) {
          event.preventDefault();
          event.stopPropagation();
          clear();
        }
      }}
      startAdornment={<IconSearch aria-hidden />}
      endAdornment={clearable ?
        <IconButton size="xs" variant="ghost" aria-label={clearLabel} onClick={clear} className={s.clear}>
          <IconX aria-hidden />
        </IconButton> : undefined}
    />
  );
});
