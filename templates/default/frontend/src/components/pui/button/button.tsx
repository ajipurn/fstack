"use client";

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { PuiLink, type PuiLinkProps } from "../lib/pui-provider";
import type { ControlSize } from "../lib/field";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import styles from "./button.module.css";

export type ButtonSize = ControlSize;
export type ButtonVariant = "primary" | "secondary" | "ghost" | "ghost-danger" | "danger";
interface ButtonStyle {
  size?: ButtonSize;
  variant?: ButtonVariant;
  className?: string;
  icon?: boolean;
}

export function buttonClass({ size = "md", variant = "primary", icon, className }: ButtonStyle = {}) {
  return [control.control, control.focus, control[size], styles.action, styles[variant], icon && styles.icon, className]
    .filter(Boolean).join(" ");
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: ButtonSize;
  variant?: ButtonVariant;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { type = "button", children, size, variant, className, loading, onClick, ...props }, ref,
) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      data-loading={loading || undefined}
      aria-busy={loading || props["aria-busy"]}
      aria-disabled={loading || props["aria-disabled"]}
      className={buttonClass({ size, variant, className })}
      onClick={loading ? (event) => { event.preventDefault(); event.stopPropagation(); } : onClick}
    >
      <span className={styles.content} data-slot="content">{children}</span>
      {loading && <span aria-hidden="true" className={styles.loader} data-slot="spinner" />}
    </button>
  );
});

export interface IconButtonProps extends ButtonProps {
  "aria-label": string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ className, ...props }, ref) {
  return <Button {...props} ref={ref} className={[styles.icon, className].filter(Boolean).join(" ")} />;
});

export interface ButtonLinkProps extends PuiLinkProps, ButtonStyle {}
export function ButtonLink({ icon, variant, size, className, ...props }: ButtonLinkProps) {
  return <PuiLink {...props} className={buttonClass({ icon, variant, size, className })} />;
}

export default Button;
