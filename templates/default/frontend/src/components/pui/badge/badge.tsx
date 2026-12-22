"use client";

import { isValidElement, type ComponentPropsWithRef, type ReactNode } from "react";
import { Swap } from "../lib/swap";
import "../lib/pui-foundation.css";
import s from "./badge.module.css";

export type BadgeTone = "neutral" | "success" | "info" | "warning" | "danger";
export type BadgeSize = "sm" | "md" | "lg";
export type BadgeColor = "teal" | "sky" | "orchid" | "violet" | "rose" | "amber";
export interface BadgeProps extends ComponentPropsWithRef<"span"> {
  tone?: BadgeTone;
  size?: BadgeSize;
  icon?: ReactNode;
  dot?: boolean;
  color?: BadgeColor;
  outline?: boolean;
  pill?: boolean;
}

/** Names what the badge shows, so a new label or a different icon component swaps in while the old one leaves. */
function contentKey(children: ReactNode, icon: ReactNode, dot?: boolean) {
  const type = isValidElement(icon) ? icon.type : null;
  const glyph = type == null ? (dot ? "dot" : "") : typeof type === "string" ? type
    : (type as { displayName?: string; name?: string }).displayName ?? (type as { name?: string }).name ?? "icon";
  const text = typeof children === "string" || typeof children === "number" ? String(children) : "node";
  return glyph + "|" + text;
}

const widthSpring = { omega: 26, eps: 0.15 };

export function Badge({ tone = "neutral", size = "md", color, dot, icon, outline, pill, className, children, ...props }: BadgeProps) {
  const mark = icon != null ? "icon" : dot ? "dot" : undefined;
  return (
    <span {...props} data-slot="badge" data-tone={color ?? tone} data-size={size} data-mark={mark}
      data-outline={outline || undefined} data-pill={pill || undefined} className={[s.badge, className].filter(Boolean).join(" ")}>
      <Swap swapKey={contentKey(children, icon, dot)} className={s.content} itemClassName={s.layer} order="enter-first" width={widthSpring}>
        {mark === "icon" ? <span aria-hidden className={s.icon}>{icon}</span> : mark === "dot" && <span aria-hidden className={s.dot} />}
        {children != null && <span className={s.label}>{children}</span>}
      </Swap>
    </span>
  );
}
export default Badge;
