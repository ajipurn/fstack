import { Check, Minus } from "@gravity-ui/icons";
import type { ReactNode } from "react";
import { Checkbox as AriaCheckbox, type CheckboxRenderProps } from "react-aria-components";
import { cues } from "../lib/sound";
import { cn } from "./cn";

function box({ isSelected, isIndeterminate }: CheckboxRenderProps) {
  return (
    <span className="checkbox-box" aria-hidden="true">
      {isIndeterminate ? <Minus /> : isSelected ? <Check /> : null}
    </span>
  );
}

/**
 * A 16px box: a hairline ring when clear, the accent with a check when ticked, a dash when
 * `indeterminate` (some of a group). With `children` it is a labelled field (the caption
 * toggles it too); without, name it with `aria-label`.
 */
export function Checkbox({
  checked,
  onChange,
  indeterminate,
  disabled,
  className,
  children,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  indeterminate?: boolean;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <AriaCheckbox
      isSelected={checked}
      onChange={onChange}
      isIndeterminate={indeterminate}
      isDisabled={disabled}
      aria-label={ariaLabel}
      className={cn("checkbox", className)}
      {...cues.toggle}
    >
      {(state) => (
        <>
          {box(state)}
          {children !== undefined && <span className="checkbox-label">{children}</span>}
        </>
      )}
    </AriaCheckbox>
  );
}
