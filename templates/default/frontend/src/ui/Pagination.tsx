import { ChevronLeft, ChevronRight } from "@gravity-ui/icons";
import { Button, IconButton } from "pui/button";
import { Select } from "pui/select";
import { useEffect, useRef } from "react";
import { count } from "../lib/format";
import { PAGE_SIZES, pageCount, pageItems, pageOf } from "../lib/pageSize";
import { cn } from "./cn";

/**
 * "26–50 of 312", rows per page, and the page buttons. `page` is 1-based. With
 * `onPageSizeChange` it offers `pageSizes` (keep the size with `usePageSize`); a new size keeps
 * the current page's first row in view (`onPageChange` follows), also when another tab picks
 * it. A `page` past the end (the total shrank) moves to the last page through `onPageChange`.
 * Buttons are xs, for a panel foot; sm beside a toolbar.
 */
export function Pagination({
  page,
  onPageChange,
  total,
  pageSize,
  onPageSizeChange,
  pageSizes = PAGE_SIZES,
  size = "xs",
  disabled,
  className,
}: {
  page: number;
  onPageChange: (page: number) => void;
  total: number;
  pageSize: number;
  onPageSizeChange?: (size: number) => void;
  pageSizes?: readonly number[];
  size?: "xs" | "sm";
  disabled?: boolean;
  className?: string;
}) {
  const pages = pageCount(total, pageSize);
  const at = Math.min(Math.max(1, page), pages);
  const first = (at - 1) * pageSize + 1;
  const last = Math.min(total, at * pageSize);

  // Keep the caller's page real: a smaller total (a filter, a delete) can leave it past the
  // end, and a size picked in another tab moves the rows under it (its first row stays shown).
  const seen = useRef<{ size: number; first: number } | null>(null);
  useEffect(() => {
    if (total <= 0) return;
    const before = seen.current;
    const want = before && before.size !== pageSize ? Math.min(pageOf(before.first - 1, pageSize), pages) : at;
    seen.current = { size: pageSize, first: (want - 1) * pageSize + 1 };
    if (want !== page) onPageChange(want);
  }, [total, pageSize, pages, page, at, onPageChange]);

  if (total <= 0) return null;
  const resize = (next: number) => {
    if (next === pageSize) return;
    onPageSizeChange?.(next);
    onPageChange(pageOf(first - 1, next));
  };
  return (
    <nav aria-label="Pagination" className={cn("pagination", className)}>
      <span className="pagination-range">
        {count(first)}–{count(last)} of {count(total)}
      </span>
      <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
        {onPageSizeChange && total > Math.min(...pageSizes) && (
          <PageSize value={pageSize} sizes={pageSizes} onChange={resize} size={size} disabled={disabled} />
        )}
        {pages > 1 && (
          <div className="flex items-center gap-0.5">
            <IconButton size={size} variant="ghost" aria-label="Previous page" disabled={disabled || at === 1} onClick={() => onPageChange(at - 1)}>
              <ChevronLeft />
            </IconButton>
            {pageItems(at, pages).map((item, i) =>
              item === "gap" ? (
                <span key={`gap-${i}`} className="pagination-gap" aria-hidden="true">
                  …
                </span>
              ) : (
                <Button
                  key={item}
                  size={size}
                  variant={item === at ? "secondary" : "ghost"}
                  aria-label={`Page ${item}`}
                  aria-current={item === at ? "page" : undefined}
                  disabled={disabled}
                  onClick={() => onPageChange(item)}
                >
                  {item}
                </Button>
              ),
            )}
            <IconButton size={size} variant="ghost" aria-label="Next page" disabled={disabled || at === pages} onClick={() => onPageChange(at + 1)}>
              <ChevronRight />
            </IconButton>
          </div>
        )}
      </div>
    </nav>
  );
}

function PageSize({
  value,
  sizes,
  onChange,
  size,
  disabled,
}: {
  value: number;
  sizes: readonly number[];
  onChange: (size: number) => void;
  size: "xs" | "sm";
  disabled?: boolean;
}) {
  return (
    <Select
      label="Rows per page"
      hideLabel
      size={size}
      options={sizes.map((rows) => ({ value: String(rows), label: `${rows} per page` }))}
      value={String(value)}
      onValueChange={(next) => onChange(Number(next))}
      disabled={disabled}
    />
  );
}
