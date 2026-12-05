import { Check, ChevronDown, Magnifier, Xmark } from "@gravity-ui/icons";
import type { ComponentProps, ReactNode } from "react";
import {
  Button as AriaButton,
  ComboBox,
  Input as AriaInput,
  ListBox,
  ListBoxItem,
  ListLayout,
  Popover,
  SearchField as AriaSearchField,
  Select as AriaSelect,
  SelectValue,
  Switch as AriaSwitch,
  Text,
  TextArea as AriaTextArea,
  ToggleButton,
  ToggleButtonGroup,
  Virtualizer,
  type Key,
} from "react-aria-components";
import { cues } from "../lib/sound";
import { cn } from "./cn";
import { ScrollArea } from "./ScrollArea";

// Inside a <Field>, these pick up its label and hint through react-aria's contexts.

export function Input({ className, invalid, ...props }: Omit<ComponentProps<typeof AriaInput>, "className"> & { className?: string; invalid?: boolean }) {
  return <AriaInput className={cn("control", className)} aria-invalid={invalid || undefined} {...props} />;
}

export function Textarea({
  className,
  invalid,
  ...props
}: Omit<ComponentProps<typeof AriaTextArea>, "className"> & { className?: string; invalid?: boolean }) {
  return <AriaTextArea className={cn("control", className)} aria-invalid={invalid || undefined} {...props} />;
}

export type Option<V extends string = string> = {
  value: V;
  label: ReactNode;
  /** Typed to jump to the option; defaults to the label when it is a string. */
  text?: string;
  description?: ReactNode;
  disabled?: boolean;
};

const selectedIcon = (
  <span className="menu-check" aria-hidden="true">
    <Check />
  </span>
);

export function Select<V extends string = string>({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled,
  size,
  className,
  "aria-label": ariaLabel,
}: {
  value: V | "" | null;
  onChange: (value: V) => void;
  options: Option<V>[];
  placeholder?: string;
  disabled?: boolean;
  size?: "sm";
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <AriaSelect
      className={cn("select", className)}
      value={value || null}
      onChange={(next: Key | null) => {
        if (next !== null) onChange(String(next) as V);
      }}
      isDisabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
    >
      <AriaButton className={cn("control justify-between text-left", size === "sm" && "control-sm")} {...cues.press}>
        {/* Only the label: the option's description and check stay in the list. */}
        <SelectValue className="min-w-0 flex-1 truncate data-[placeholder]:text-faint">
          {({ isPlaceholder }) => (isPlaceholder ? placeholder : options.find((option) => option.value === value)?.label)}
        </SelectValue>
        <ChevronDown aria-hidden="true" />
      </AriaButton>
      <Popover offset={6} className="popup popup-match">
        <ScrollArea className="max-h-80 min-h-0">
          <ListBox className="listbox" items={options.map((option) => ({ ...option, id: option.value }))}>
            {(option) => (
              <ListBoxItem
                id={option.value}
                textValue={option.text ?? (typeof option.label === "string" ? option.label : option.value)}
                isDisabled={option.disabled}
                className="menu-item"
                {...cues.hover}
              >
                <span className="min-w-0 flex-1">
                  <Text slot="label" className="block truncate">
                    {option.label}
                  </Text>
                  {option.description && (
                    <Text slot="description" className="block truncate text-xs text-muted">
                      {option.description}
                    </Text>
                  )}
                </span>
                {selectedIcon}
              </ListBoxItem>
            )}
          </ListBox>
        </ScrollArea>
      </Popover>
    </AriaSelect>
  );
}

/** Searchable pick from a provider's model list (often hundreds, so the list is
 * virtualized). When the provider listed nothing, a plain field so a model id can
 * still be typed. */
export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  models: string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  if (!models.length) {
    return (
      <Input
        aria-label={ariaLabel}
        className="mono"
        value={value}
        disabled={disabled}
        placeholder="model id"
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  // Keep a bound model visible even if the provider stopped listing it. `defaultItems`, not
  // `items`: the ComboBox filters these as the user types (`items` would be filtered by us).
  const items = (value && !models.includes(value) ? [value, ...models] : models).map((id) => ({ id }));
  return (
    <ComboBox
      className="relative"
      defaultItems={items}
      value={value || null}
      onChange={(next: Key | null) => {
        if (next !== null) onChange(String(next));
      }}
      isDisabled={disabled}
      aria-label={ariaLabel}
    >
      <AriaInput placeholder="Search models…" className="control mono pr-8" />
      <AriaButton
        aria-label="Show models"
        className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-muted outline-none [&_svg]:size-3.5"
      >
        <ChevronDown />
      </AriaButton>
      <Popover offset={6} className="popup popup-match">
        <Virtualizer layout={ListLayout} layoutOptions={{ rowHeight: 32 }}>
          <ListBox
            className="listbox listbox-virtual"
            renderEmptyState={() => <div className="px-2 py-1.5 text-xs text-muted">No matching model</div>}
          >
            {(item: { id: string }) => (
              <ListBoxItem id={item.id} textValue={item.id} className="menu-item" {...cues.hover}>
                <span className="mono min-w-0 flex-1 truncate text-xs">{item.id}</span>
                {selectedIcon}
              </ListBoxItem>
            )}
          </ListBox>
        </Virtualizer>
      </Popover>
    </ComboBox>
  );
}

/** A search box: magnifier, Escape or × to clear. */
export function SearchField({
  value,
  onChange,
  placeholder = "Search",
  size,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  size?: "sm";
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <AriaSearchField
      value={value}
      onChange={onChange}
      aria-label={ariaLabel ?? placeholder}
      className={cn("control group", size === "sm" && "control-sm", className)}
    >
      <Magnifier aria-hidden="true" />
      <AriaInput className="control-inner [&::-webkit-search-cancel-button]:hidden" placeholder={placeholder} />
      <AriaButton className="grid place-items-center text-muted outline-none group-data-[empty]:hidden data-[hovered]:text-ink">
        <Xmark />
      </AriaButton>
    </AriaSearchField>
  );
}

/** A switch; with `children` it becomes a labelled row (label left, switch right). */
export function Switch({
  checked,
  onChange,
  disabled,
  children,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <AriaSwitch
      isSelected={checked}
      onChange={onChange}
      isDisabled={disabled}
      aria-label={ariaLabel}
      className={cn("switch-field", children !== undefined && "switch-row")}
      {...cues.toggle}
    >
      {children !== undefined && <span className="min-w-0">{children}</span>}
      <span className="switch" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </AriaSwitch>
  );
}

/** One choice from a few, as a row of toggle buttons. md matches a control's height (32), sm 28. */
export function Segmented<V extends string>({
  value,
  onChange,
  options,
  size,
  "aria-label": ariaLabel,
}: {
  value: V;
  onChange: (value: V) => void;
  options: { value: V; label: ReactNode }[];
  size?: "sm";
  "aria-label"?: string;
}) {
  return (
    <ToggleButtonGroup
      className={cn("segmented", size === "sm" && "segmented-sm")}
      aria-label={ariaLabel}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const [next] = keys;
        if (next !== undefined) onChange(String(next) as V);
      }}
    >
      {options.map((option) => (
        <ToggleButton key={option.value} id={option.value} className="segmented-item" {...cues.toggle}>
          {option.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/** Unstyled radios (react-aria): arrow keys move and choose. Style each Radio as a card
 *  with `data-selected` / `data-focus-visible` (Configure → Layout). */
export { Radio, RadioGroup } from "react-aria-components";
