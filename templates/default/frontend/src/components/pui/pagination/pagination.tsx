"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { motion } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { Button, IconButton, type ButtonSize } from "../button/button";
import { Select } from "../select/select";
import { useScrollStrip } from "../lib/scroll-strip";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import s from "./pagination.module.css";

const PageButton = motion.create(Button);
const PAGE_SIZES = [10, 25, 50, 100];

type Gap = "start" | "end";
type Slot = { page: number } | { gap: Gap };

/** Every page up to seven; past that the first, the last and a window around the current page,
 *  with a gap for each run of hidden pages. Always seven slots, so the strip keeps its width. */
function slots(page: number, count: number): Slot[] {
  const pages = count <= 7 ? Array.from({ length: count }, (_, i) => i + 1)
    : page <= 4 ? [1, 2, 3, 4, 5, count]
    : page >= count - 3 ? [1, count - 4, count - 3, count - 2, count - 1, count]
    : [1, page - 1, page, page + 1, count];
  return pages.flatMap((number, i): Slot[] => i > 0 && number - pages[i - 1] > 1
    ? [{ gap: pages[i - 1] === 1 ? "start" : "end" }, { page: number }]
    : [{ page: number }]);
}

const formatCount = (value: number) => value.toLocaleString("en-US");

interface PaginationBaseProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** The number of items. With `pageSize`, the pager shows the range on screen, such as "41–60 of 156". */
  total?: number;
  label?: string;
  size?: ButtonSize;
  disabled?: boolean;
  className?: string;
  messages?: {
    previous?: string;
    next?: string;
    page?: (number: number) => string;
    goTo?: string;
    range?: (first: number, last: number, total: number) => string;
    pageSize?: string;
    perPage?: (size: number) => string;
  };
}

/** Rows per page appear only with both the size and its handler. The size alone sets the range. */
type PageSizeProps =
  | { pageSize?: number; pageSizes?: never; onPageSizeChange?: never }
  | { pageSize: number; pageSizes?: readonly number[]; onPageSizeChange: (size: number) => void };

export type PaginationProps = PaginationBaseProps & PageSizeProps;

export function Pagination({ page, pageCount, onPageChange, total, label = "Pagination", size = "sm", disabled, className,
  messages, pageSize, pageSizes = PAGE_SIZES, onPageSizeChange }: PaginationProps) {
  const reduced = useReducedMotion();
  const pages = Number.isFinite(pageCount) ? Math.max(0, Math.floor(pageCount)) : 0;
  const strip = useScrollStrip(pages > 0);
  const active = Number.isFinite(page) ? Math.max(1, Math.min(pages, Math.floor(page))) : 1;
  const clamp = (target: number) => Math.max(1, Math.min(pages, target));
  // A gap opens a page field in its place; focus follows the field and returns when it closes.
  const [editing, setEditing] = useState<Gap>();
  const refocus = useRef<"page" | Gap>(undefined);
  useLayoutEffect(() => {
    const target = refocus.current;
    refocus.current = undefined;
    if (target) strip.current?.querySelector<HTMLElement>(target === "page" ? "[aria-current]" : `[data-gap="${target}"]`)?.focus();
  });
  // One marker sits behind the current page and glides from where it was painted whenever that page's box moves.
  const marker = useRef<HTMLSpanElement>(null);
  const place = (glide: boolean) => {
    const line = marker.current;
    const current = strip.current?.querySelector<HTMLElement>("[aria-current]");
    if (!line || !current) return;
    const from = line.getBoundingClientRect();
    line.getAnimations().forEach((animation) => animation.cancel());
    Object.assign(line.style, {
      width: current.offsetWidth + "px", height: current.offsetHeight + "px",
      translate: `${current.offsetLeft}px ${current.offsetTop}px`,
    });
    const to = line.getBoundingClientRect();
    if (!glide || reduced || !from.width || !line.animate || (from.left === to.left && from.width === to.width)) return;
    line.animate([
      { transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` },
      { transform: "none" },
    ], { duration: 1000 * motionTokens.spring.morph.visualDuration, easing: `cubic-bezier(${motionTokens.ease.enter})` });
  };
  useLayoutEffect(() => place(true));
  // Fonts and container changes move the pages without a render.
  useEffect(() => {
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place(false));
    if (strip.current) observer?.observe(strip.current);
    return () => observer?.disconnect();
  }, [pages > 0]);
  const step = (by: number, name: string, Icon: typeof IconChevronLeft) => (
    <IconButton variant="ghost" size={size} aria-label={name} disabled={disabled || clamp(active + by) === active}
      onClick={() => onPageChange(clamp(active + by))}><Icon size="var(--_pui-icon)" aria-hidden="true" /></IconButton>
  );
  function jump(event: KeyboardEvent<HTMLInputElement>, gap: Gap) {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    // Escape returns to the gap without closing a surrounding dialog.
    event.stopPropagation();
    const typed = event.key === "Enter" ? Number.parseInt(event.currentTarget.value, 10) : NaN;
    refocus.current = Number.isFinite(typed) ? "page" : gap;
    setEditing(undefined);
    if (Number.isFinite(typed) && clamp(typed) !== active) onPageChange(clamp(typed));
  }
  // Keep the first row of the current page in view at the new size.
  const resize = (next: number) => {
    if (!pageSize || !onPageSizeChange || next === pageSize) return;
    const first = (active - 1) * pageSize;
    onPageSizeChange(next);
    onPageChange(Math.floor(first / next) + 1);
  };
  const perPage = messages?.perPage ?? ((rows: number) => rows + " per page");
  const range = messages?.range ?? ((first: number, last: number, all: number) => `${formatCount(first)}–${formatCount(last)} of ${formatCount(all)}`);
  const items = total !== undefined && Number.isFinite(total) ? Math.max(0, Math.floor(total)) : undefined;
  const layout = { layout: reduced ? false : "position", transition: motionTokens.spring.morph } as const;
  return (
    <nav className={[s.nav, className].filter(Boolean).join(" ")} aria-label={label} data-slot="pagination">
      {pages > 0 && <>
        {(pageSize !== undefined && (items !== undefined || onPageSizeChange)) && (
          <div className={s.meta}>
            {items !== undefined && (
              // The widest range reserves the width, so the pager beside it never shifts between pages.
              <span className={s.range}>
                <span aria-hidden className={s.sizer}>{range(items, items, items)}</span>
                <span aria-live="polite">
                  {range(Math.min(items, (active - 1) * pageSize + 1), Math.min(items, active * pageSize), items)}
                </span>
              </span>
            )}
            {onPageSizeChange && (
              <Select variant="quiet" size={size} label={messages?.pageSize ?? "Rows per page"} hideLabel disabled={disabled}
                rootClassName={s.size} value={String(pageSize)} onValueChange={(next) => resize(Number(next))}
                options={[...new Set([...pageSizes, pageSize])].sort((a, b) => a - b)
                  .map((rows) => ({ value: String(rows), label: perPage(rows) }))} />
            )}
          </div>
        )}
        <div className={s.pager}>
          {step(-1, messages?.previous ?? "Previous page", IconChevronLeft)}
          <motion.div layoutScroll className={s.numbers} ref={strip}>
            <span ref={marker} aria-hidden className={`${s.marker} ${control[size]}`} />
            {slots(active, pages).map((slot, i) => "gap" in slot
              ? <motion.span {...layout} layoutDependency={i} key={slot.gap} className={s.gap}>
                  {editing === slot.gap
                    ? <input autoFocus type="text" inputMode="numeric" enterKeyHint="go" autoComplete="off"
                        aria-label={messages?.goTo ?? "Go to page"} disabled={disabled}
                        className={[control.control, control.input, control.focus, control[size], s.field].join(" ")}
                        style={{ width: `calc(${String(pages).length + 1}ch + 2 * var(--_pui-inset))` }}
                        onKeyDown={(event) => jump(event, slot.gap)} onBlur={() => setEditing(undefined)} />
                    : <Button variant="ghost" size={size} className={s.page} data-gap={slot.gap} disabled={disabled}
                        aria-label={messages?.goTo ?? "Go to page"} onClick={() => setEditing(slot.gap)}>…</Button>}
                </motion.span>
              : <PageButton {...layout} layoutDependency={i} variant="ghost" size={size} key={slot.page}
                  aria-current={slot.page === active ? "page" : undefined} className={s.page} disabled={disabled}
                  aria-label={messages?.page?.(slot.page) ?? "Page " + slot.page}
                  onClick={() => { if (slot.page !== active) onPageChange(slot.page); }}>{slot.page}</PageButton>)}
          </motion.div>
          {step(1, messages?.next ?? "Next page", IconChevronRight)}
        </div>
      </>}
    </nav>
  );
}
