"use client";

import * as Expand from "@radix-ui/react-accordion";
import { IconChevronDown } from "@tabler/icons-react";
import type { ReactNode } from "react";
import "../lib/pui-foundation.css";
import s from "./accordion.module.css";

export interface AccordionItem {
  title: string;
  content: ReactNode;
  disabled?: boolean;
}
export interface AccordionProps {
  items: AccordionItem[];
  defaultOpen?: number;
  /** Index of the expanded row. -1 closes every row. */
  open?: number;
  onOpenChange?: (index: number) => void;
  size?: "sm" | "md" | "lg";
  className?: string;
}

function Section({ title, children, value, disabled }: {
  title: ReactNode; children: ReactNode; value: string; disabled?: boolean;
}) {
  return (
    <Expand.Item value={value} className={s.section} disabled={disabled} data-slot="section">
      <Expand.Header className={s.heading}>
        <Expand.Trigger className={s.toggle} data-slot="trigger">
          <span className={s.title}>{title}</span>
          <IconChevronDown className={s.chevron} aria-hidden size={17} strokeWidth={2} />
        </Expand.Trigger>
      </Expand.Header>
      <Expand.Content forceMount className={s.panel} data-slot="panel">
        <div className={s.inner}>{children}</div>
      </Expand.Content>
    </Expand.Item>
  );
}

export function Accordion({ items, size = "md", defaultOpen = 0, open, onOpenChange, className }: AccordionProps) {
  const key = (index: number) => items[index] && !items[index].disabled ? String(index) : "";
  return (
    <Expand.Root type="single" collapsible data-size={size} data-slot="accordion"
      className={[s.root, className].filter(Boolean).join(" ")}
      defaultValue={key(defaultOpen)} value={open === undefined ? undefined : key(open)}
      onValueChange={(next) => onOpenChange?.(next === "" ? -1 : Number(next))}>
      {items.map((item, index) => (
        <Section key={index} value={String(index)} title={item.title} disabled={item.disabled}>{item.content}</Section>
      ))}
    </Expand.Root>
  );
}

export interface DisclosureProps {
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  size?: AccordionProps["size"];
  disabled?: boolean;
}

export function Disclosure({ title, children, open, defaultOpen = false, onOpenChange, className, size = "md", disabled }: DisclosureProps) {
  return (
    <Expand.Root type="single" collapsible className={[s.root, className].filter(Boolean).join(" ")}
      data-size={size} data-slot="disclosure"
      value={open === undefined ? undefined : open ? "panel" : ""}
      defaultValue={defaultOpen ? "panel" : ""} onValueChange={(next) => onOpenChange?.(next !== "")}>
      <Section value="panel" title={title} disabled={disabled}>{children}</Section>
    </Expand.Root>
  );
}
export default Accordion;
