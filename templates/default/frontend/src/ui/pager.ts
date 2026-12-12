import { useState } from "react";
import { pageCount, usePageSize } from "../lib/pageSize";

/** A table's page: 1-based, its rows per page (kept per browser for `scope`), and the offset
 *  the API takes. A new `filters` value (whatever narrows the rows) goes back to page 1. */
export function usePager(scope: string, filters = "") {
  const [pageSize, setPageSize] = usePageSize(scope);
  const [page, setPage] = useState(1);
  const [seen, setSeen] = useState(filters);
  if (seen !== filters) {
    setSeen(filters);
    setPage(1);
  }
  return { page, setPage, pageSize, setPageSize, offset: (page - 1) * pageSize };
}

export type Pager = ReturnType<typeof usePager>;

/** The rows of the current page, for a list the browser holds whole. */
export const pageRows = <T,>(rows: readonly T[] | undefined, pager: Pager): T[] | undefined =>
  rows?.slice(pager.offset, pager.offset + pager.pageSize);

/** The last page `total` rows fill: where a page past the end (the rows shrank) goes. */
export const lastPage = (total: number, pager: Pager) => pageCount(total, pager.pageSize);
