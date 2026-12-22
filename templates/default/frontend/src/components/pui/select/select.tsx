"use client";

import { forwardRef, useId, type ComponentPropsWithoutRef, type ReactNode } from "react";
import * as List from "@radix-ui/react-select";
import { IconCheck, IconSelector } from "@tabler/icons-react";
import { useField, type FieldProps } from "../lib/field";
import { overlayScrollbars } from "../lib/overlay-scrollbars";
import { useControllable } from "../lib/use-controllable";
import { usePuiPortalProps } from "../theme/theme";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import styles from "./select.module.css";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  description?: ReactNode;
}
export interface SelectProps extends FieldProps, Omit<ComponentPropsWithoutRef<typeof List.Root>, "children"> {
  options: SelectOption[];
  id?: string;
  placeholder?: string;
  variant?: "default" | "quiet";
  className?: string;
  contentClassName?: string;
}

function Option({ label, value, disabled, description }: SelectOption) {
  const nameId = useId();
  return (
    <List.Item value={value} disabled={disabled} textValue={label} className={styles.option}
      aria-labelledby={nameId} data-slot="option">
      <span className={styles.copy} id={nameId}>
        <List.ItemText>{label}</List.ItemText>
        {description != null && <span className={styles.detail}>{description}</span>}
      </span>
      <List.ItemIndicator className={styles.check}><IconCheck size="var(--pui-icon-md)" aria-hidden /></List.ItemIndicator>
    </List.Item>
  );
}

export const Select = forwardRef<HTMLButtonElement, SelectProps>(function Select(
  { id, options, label, hideLabel, description, error, rootClassName, variant = "default", size = "md",
    className, contentClassName, placeholder = "Select an option", value, defaultValue, onValueChange, name, ...root }, ref,
) {
  const field = useField(id, { label, hideLabel, description, error, rootClassName });
  const portal = usePuiPortalProps();
  const [current, choose] = useControllable<string | undefined>(value, defaultValue, (next) => {
    if (next !== undefined) onValueChange?.(next);
  });
  const selected = options.find((item) => item.value === current);
  // Older Radix releases reserve the empty string. Keep that mapping private to the list.
  const hasEmpty = options.some((item) => item.value === "");
  let empty = useId();
  while (options.some((item) => item.value === empty)) empty += "-";
  const encode = (key: string) => key === "" ? empty : key;
  return field.wrap(
    <List.Root {...root} name={hasEmpty ? undefined : name} value={selected ? encode(selected.value) : ""}
      onValueChange={(next) => choose(next === empty ? "" : next)}>
      <List.Trigger {...field.attributes} ref={ref} data-slot="trigger" data-size={size} data-variant={variant}
        className={[control.control, control.focus, control.input, control[size], styles.trigger, className].filter(Boolean).join(" ")}>
        <span className={styles.value}>{selected?.label ?? placeholder}</span>
        <List.Icon asChild><IconSelector size="var(--_pui-icon)" aria-hidden /></List.Icon>
      </List.Trigger>
      {hasEmpty && name && <input type="hidden" name={name} form={root.form} disabled={root.disabled} value={selected?.value ?? ""} />}
      <List.Portal>
        <List.Content {...portal} position="popper" align="start" sideOffset={5} collisionPadding={8}
          className={[styles.popup, contentClassName].filter(Boolean).join(" ")} data-slot="select-popup">
          <List.Viewport ref={overlayScrollbars} className={styles.list}>
            {options.map((item) => <Option key={item.value} {...item} value={encode(item.value)} />)}
          </List.Viewport>
        </List.Content>
      </List.Portal>
    </List.Root>,
  );
});
