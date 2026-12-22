import { Pagination } from "@/components/pui/pagination/pagination";
import { useEffect } from "react";
import { PAGE_SIZES } from "../lib/pageSize";
import { lastPage, type Pager } from "./pager";

/**
 * pui's Pagination at a table's foot (a Panel's `footer`): "26–50 of 312", rows per page and
 * the pages. Nothing until there is a row. A page past the end (rows were deleted, or another
 * tab changed the size) moves to the last one.
 */
export function TablePager({ label, pager, total }: { label: string; pager: Pager; total: number | undefined }) {
  const last = total === undefined ? undefined : lastPage(total, pager);
  const { page, setPage } = pager;
  useEffect(() => {
    if (last !== undefined && page > last) setPage(last);
  }, [last, page, setPage]);
  if (!total || last === undefined) return null;
  return (
    <Pagination
      className="table-pager"
      size="xs"
      label={label}
      page={Math.min(page, last)}
      pageCount={last}
      total={total}
      pageSize={pager.pageSize}
      pageSizes={PAGE_SIZES}
      onPageSizeChange={pager.setPageSize}
      onPageChange={setPage}
    />
  );
}
