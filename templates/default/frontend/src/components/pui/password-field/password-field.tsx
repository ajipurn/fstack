"use client";

import { inputHints } from "@ui-sdk/core";
import { forwardRef, useState } from "react";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { Input, type InputProps } from "../input/input";
import { IconButton } from "../button/button";
import type { ControlSize } from "../lib/field";
import s from "./password-field.module.css";

export interface PasswordFieldMessages {
  showPassword: string;
  hidePassword: string;
}
export const defaultPasswordFieldMessages: PasswordFieldMessages = {
  showPassword: "Show password", hidePassword: "Hide password",
};
export interface PasswordFieldProps extends Omit<InputProps, "type" | "size" | "endAdornment"> {
  size?: ControlSize | number;
  messages?: Partial<PasswordFieldMessages>;
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(function PasswordField(
  { size, messages, htmlSize, ...props }, ref,
) {
  const [shown, setShown] = useState(false);
  const text = { ...defaultPasswordFieldMessages, ...messages };
  const Icon = shown ? IconEyeOff : IconEye;
  return (
    <Input {...inputHints("current-password")} {...props} ref={ref}
      type={shown ? "text" : "password"}
      htmlSize={typeof size === "number" ? size : htmlSize}
      size={typeof size === "number" ? undefined : size}
      endAdornment={
        <IconButton variant="ghost" size="xs" className={s.reveal} disabled={props.disabled}
          aria-label={shown ? text.hidePassword : text.showPassword}
          onMouseDown={(event) => event.preventDefault()} onClick={() => setShown((old) => !old)}>
          <Icon aria-hidden />
        </IconButton>
      }
    />
  );
});
