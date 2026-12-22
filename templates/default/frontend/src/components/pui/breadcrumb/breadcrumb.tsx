"use client";

import { motion } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { IconChevronRight } from "@tabler/icons-react";
import type { MouseEvent } from "react";
import { PuiLink } from "../lib/pui-provider";
import "../lib/pui-foundation.css";
import s from "./breadcrumb.module.css";

export interface BreadcrumbItem {
  label: string;
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
}
export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  ariaLabel?: string;
  className?: string;
}

export function Breadcrumb({ items, ariaLabel = "Breadcrumb", className }: BreadcrumbProps) {
  const reduced = useReducedMotion();
  if (items.length === 0) return null;
  return (
    <nav aria-label={ariaLabel} className={[s.nav, className].filter(Boolean).join(" ")} data-slot="breadcrumb">
      <ol className={s.list}>
        {items.map(({ label, href, onClick }, index) => {
          const current = index === items.length - 1 ? "page" : undefined;
          return (
            <motion.li key={index} className={s.crumb} layout={reduced ? false : "position"}
              transition={motionTokens.spring.morph}>
              {index > 0 && <IconChevronRight aria-hidden size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" className={s.arrow} />}
              {href != null ? (
                <PuiLink href={href} aria-current={current} onClick={onClick} data-label={label} className={s.link}>{label}</PuiLink>
              ) : onClick ? (
                <button type="button" aria-current={current} onClick={onClick} data-label={label} className={s.link}>{label}</button>
              ) : <span aria-current={current} data-label={label} className={s.label}>{label}</span>}
            </motion.li>
          );
        })}
      </ol>
    </nav>
  );
}
