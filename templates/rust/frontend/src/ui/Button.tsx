import type { ReactNode } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import { cues } from "../lib/sound";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./buttonClass";
import { Spinner } from "./surfaces";

export type { ButtonSize, ButtonVariant };

/** react-aria's Button: `onPress` (not onClick), `isDisabled`, keyboard and touch handled. */
export type ButtonProps = Omit<AriaButtonProps, "className" | "children" | "isPending" | "style" | "onClick"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: boolean;
  block?: boolean;
  /** Shows a spinner and ignores presses, but keeps focus (react-aria `isPending`). */
  pending?: boolean;
  className?: string;
  children?: ReactNode;
};

export function Button({ variant = "secondary", size = "md", icon, block, pending, className, children, ...props }: ButtonProps) {
  return (
    <AriaButton
      {...cues.press}
      {...props}
      isPending={pending}
      className={buttonClass({ variant, size, icon, block, className })}
    >
      {pending ? <Spinner /> : null}
      {children}
    </AriaButton>
  );
}

/** A react-aria Button with no kit styling, for custom triggers (account card, list rows).
 *  Menus and tooltips need a react-aria pressable/focusable trigger: use this or `Button`. */
export function PlainButton({ className, ...props }: Omit<AriaButtonProps, "className"> & { className?: string }) {
  return <AriaButton {...cues.press} {...props} className={className} />;
}
