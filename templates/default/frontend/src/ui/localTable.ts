import type { DataTableColumn, SortState, SortValue } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useMemo, useState } from "react";
import { useColumnWidths } from "./columnWidths";
import { pageRows, usePager } from "./pager";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const isEmpty = (v: SortValue) =>
  v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v)) || (v instanceof Date && Number.isNaN(v.getTime()));

const order = (a: SortValue, b: SortValue) =>
  typeof a === "string" && typeof b === "string"
    ? collator.compare(a, b)
    : Number(a instanceof Date ? a.getTime() : a) - Number(b instanceof Date ? b.getTime() : b);

/** `rows` in the order `sort` asks, as pui's DataTable sorts: text numeric-aware and
 *  case-insensitive, empty values last both ways, ties in the given order. */
export function sortRows<T>(rows: readonly T[], columns: readonly DataTableColumn<T>[], sort: SortState | null): readonly T[] {
  const by = sort && columns.find((column) => column.key === sort.key)?.sortValue;
  if (!sort || !by) return rows;
  const sign = sort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: by(row) }))
    .sort((a, b) => {
      if (isEmpty(a.value) || isEmpty(b.value)) return Number(isEmpty(a.value)) - Number(isEmpty(b.value)) || a.index - b.index;
      return sign * order(a.value, b.value) || a.index - b.index;
    })
    .map(({ row }) => row);
}

/**
 * A list the browser holds whole, paged: the headers sort the whole list (not one page), and
 * DataTable gets the current page. Spread `table` on the DataTable and hand `pager` and
 * `total` to the TablePager.
 */
export function useLocalTable<T>(rows: readonly T[] | undefined, columns: readonly DataTableColumn<T>[], scope: string, filters = "") {
  const pager = usePager(scope, filters);
  const widths = useColumnWidths(scope);
  const [sort, setSort] = useState<SortState | null>(null);
  const sorted = useMemo(() => (rows ? sortRows(rows, columns, sort) : undefined), [rows, columns, sort]);
  // The table sorts nothing itself: its headers only report the sort, which sorted applies.
  const headers = useMemo(
    () => columns.map(({ sortValue, ...column }) => (sortValue ? { ...column, sortable: true } : column)) as DataTableColumn<T>[],
    [columns],
  );
  return {
    pager,
    total: rows?.length,
    table: {
      ...widths,
      columns: headers,
      rows: pageRows(sorted, pager),
      sort,
      onSortChange: (next: SortState) => {
        setSort(next);
        pager.setPage(1);
      },
    },
  };
}

/** A DataTable's ticks, or none (`{}`): spread on it. A role that can't act on the rows
 *  gets none, so no checkbox column shows. */
export type Ticks<T> =
  | { selectedKeys: ReadonlySet<string>; onSelectionChange: (keys: Set<string>) => void; canSelect?: (row: T) => boolean }
  | { selectedKeys?: undefined; onSelectionChange?: undefined; canSelect?: undefined };
