"use client";

import { inputHints, isComposing } from "@ui-sdk/core";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { DismissableLayer } from "@radix-ui/react-dismissable-layer";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { overlayScrollbars } from "../lib/overlay-scrollbars";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { createPortal } from "react-dom";
import { useOptionPosition } from "../lib/option-position";
import { IconCheck, IconSearch, IconSelector, IconX } from "@tabler/icons-react";
import { IconButton } from "../button/button";
import { Input } from "../input/input";
import type { ControlSize } from "../lib/field";
import { nextOption, useOptionWindow } from "../lib/use-option-window";
import { useControllable } from "../lib/use-controllable";
import { usePuiPortalProps } from "../theme/theme";
import "../lib/pui-foundation.css";
import s from "./combobox.module.css";

export interface ComboboxOption {
  value: string;
  label: string;
  disabled?: boolean;
  keywords?: string[];
}
export interface ComboboxOptionState { active: boolean; selected: boolean }
export type ComboboxSize = ControlSize;
export interface ComboboxProps<T extends ComboboxOption = ComboboxOption>
  extends Omit<ComponentPropsWithRef<"input">, "value" | "defaultValue" | "onChange" | "size"> {
  label: string;
  options: readonly T[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  description?: string;
  emptyMessage?: string;
  hideLabel?: boolean;
  error?: string;
  size?: ComboboxSize;
  clearLabel?: string;
  rootClassName?: string;
  contentClassName?: string;
  renderOption?: (option: T, state: ComboboxOptionState) => ReactNode;
}

function OptionsPanel({ children, viewport, ...props }: ComponentPropsWithRef<typeof DismissableLayer> & {
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  // The viewport keeps native scrolling, which the virtual list reads.
  useEffect(() => overlayScrollbars(viewport.current), [viewport]);
  // Keep the outgoing results still and inaccessible while the field resets.
  return (
    <DismissableLayer {...props} asChild inert={!present}>
      <motion.div initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={{ duration: reduced ? 0 : motionTokens.duration.exit, ease: motionTokens.ease.exit }}>
        <div ref={viewport} className={s.viewport} data-slot="combobox-viewport">{children}</div>
      </motion.div>
    </DismissableLayer>
  );
}

export function Combobox<T extends ComboboxOption = ComboboxOption>({
  ref, label, options, value, defaultValue = "", onValueChange, size = "md", renderOption,
  placeholder = "Search or select…", emptyMessage = "No matches found", clearLabel = "Clear selection",
  contentClassName, onKeyDown, onFocus, onBlur, onClick, disabled, readOnly, name, ...props
}: ComboboxProps<T>) {
  const [choice, select] = useControllable(value, defaultValue, onValueChange);
  const [search, setSearch] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  const uid = useId();
  const open = search !== null && !disabled && !readOnly;
  const portal = usePuiPortalProps();
  const { refs, elements, floatingStyles, placement } = useOptionPosition(open);
  const host = elements.reference && elements.reference instanceof Element
    ? elements.reference.closest('[role="dialog"], [role="alertdialog"]') : null;
  const index = useMemo(() => options.map((option) =>
    [option.label, ...(option.keywords ?? [])].join(" ").toLowerCase()), [options]);
  const query = search?.trim().toLowerCase();
  const matches = useMemo(() => query ? options.filter((_, i) => index[i].includes(query)) : options,
    [index, options, query]);
  const selected = useMemo(() => options.findIndex((option) => option.value === choice), [options, choice]);
  const current = options[selected];
  const { mapOptions, listStyle, pageSize } = useOptionWindow(scroller, open ? matches.length : 0, active, selected, query);
  const hasActive = active >= 0 && active < matches.length;
  const optionId = (i: number) => uid + "-option-" + i;

  useLayoutEffect(() => {
    refs.setReference(input.current);
  }, [refs]);

  useEffect(() => {
    if (disabled || readOnly) setSearch(null);
  }, [disabled, readOnly]);
  useEffect(() => {
    const form = input.current?.form;
    if (!form || value !== undefined) return;
    function reset(event: Event) {
      queueMicrotask(() => {
        if (!event.defaultPrevented) { select(defaultValue); setSearch(null); }
      });
    }
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [props.form, value, select, defaultValue]);

  function edit(text: string) {
    if (readOnly || disabled) return;
    setActive(-1);
    setSearch(text);
  }
  function choose(option: T) {
    if (option.disabled) return;
    select(option.value);
    setSearch(null);
  }
  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled || readOnly || isComposing(event)) return;
    if (open && event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      setSearch(null);
      return;
    }
    if (open && event.key === "Enter" && (hasActive || query)) {
      // A search can't submit a form with an old value. A single enabled match needs no extra arrow press.
      event.preventDefault();
      if (hasActive) choose(matches[active]);
      else if (matches.length === 1) choose(matches[0]);
      return;
    }
    const paging = event.key === "PageDown" || event.key === "PageUp";
    if (!paging && event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) { edit(""); return; }
    if (!paging && !hasActive && !query && current && !current.disabled) {
      setActive(selected);
      return;
    }
    setActive(nextOption(matches, active, event.key, pageSize));
  }
  function renderRow(option: T, i: number, style?: React.CSSProperties) {
    const state = { active: active === i, selected: choice === option.value };
    return (
      <div role="option" key={option.value} id={optionId(i)} data-slot="option"
        style={style}
        aria-selected={state.selected} aria-disabled={option.disabled || undefined} data-active={state.active || undefined}
        aria-setsize={matches.length} aria-posinset={i + 1} className={s.option}
        onPointerMove={(event) => {
          if (!option.disabled && event.pointerType !== "touch") setActive(i);
        }}
        onClick={() => choose(option)}>
        <span>{renderOption ? renderOption(option, state) : option.label}</span>
        {state.selected && <IconCheck size="var(--pui-icon-md)" aria-hidden />}
      </div>
    );
  }

  return (
    <>
      <Input {...inputHints("search")} {...props} ref={input} size={size} label={label} role="combobox" type="text" disabled={disabled}
        className={[s.field, props.className].filter(Boolean).join(" ")}
        readOnly={readOnly} value={open ? search : current?.label ?? ""} placeholder={current?.label ?? placeholder}
        aria-autocomplete="list" aria-expanded={open} aria-controls={open ? uid : undefined}
        aria-activedescendant={open && hasActive ? optionId(active) : undefined}
        onFocus={(event) => { onFocus?.(event); if (!event.defaultPrevented) edit(""); }}
        onClick={(event) => { onClick?.(event); if (!event.defaultPrevented && !open) edit(""); }}
        onBlur={(event) => { onBlur?.(event); setSearch(null); }}
        onChange={(event) => edit(event.currentTarget.value)} onKeyDown={keydown}
        startAdornment={<IconSearch aria-hidden size="var(--_pui-icon)" onMouseDown={(e) => { e.preventDefault(); input.current?.focus(); }} />}
        endAdornment={current && !disabled && !readOnly ?
          <IconButton size="xs" variant="ghost" aria-label={clearLabel} onMouseDown={(e) => e.preventDefault()}
            onClick={() => { select(""); input.current?.focus(); edit(""); }}>
            <IconX size="var(--_pui-icon)" aria-hidden />
          </IconButton> :
          <IconSelector aria-hidden size="var(--_pui-icon)" onMouseDown={(e) => { e.preventDefault(); input.current?.focus(); edit(""); }} />}
      />
      {name && <input type="hidden" name={name} form={props.form} value={choice} disabled={disabled} />}
      {elements.reference && createPortal(
        <AnimatePresence>
          {open && <OptionsPanel {...portal} ref={refs.setFloating} viewport={scroller} style={{ ...floatingStyles, ...portal.style }}
            data-slot="combobox-popup" data-side={placement.split("-")[0]} className={[s.popup, contentClassName].filter(Boolean).join(" ")}
            onMouseDown={(event) => event.preventDefault()}>
            <div id={uid} role="listbox" aria-label={label + " options"} style={listStyle}>
              {mapOptions(matches, renderRow)}
            </div>
            {!matches.length && <div className={s.empty} role="status">{emptyMessage}</div>}
          </OptionsPanel>}
        </AnimatePresence>, host ?? document.body)}
    </>
  );
}
