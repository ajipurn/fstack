import type { DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { expect, it } from "vitest";
import { sortRows } from "./localTable";

type Row = { id: string; name: string | null; n: number | null };
const COLUMNS: DataTableColumn<Row>[] = [
  { key: "name", header: "Name", sortValue: (r) => r.name, cell: (r) => r.name },
  { key: "n", header: "N", sortValue: (r) => r.n, cell: (r) => r.n },
  { key: "plain", header: "Plain", cell: () => null },
];
const ROWS: Row[] = [
  { id: "a", name: "item 10", n: 3 },
  { id: "b", name: null, n: 1 },
  { id: "c", name: "Item 2", n: null },
  { id: "d", name: "item 2", n: 3 },
];
const ids = (rows: readonly Row[]) => rows.map((r) => r.id);

it("sorts text numeric-aware and case-insensitive, empty values last both ways, ties as given", () => {
  expect(ids(sortRows(ROWS, COLUMNS, { key: "name", direction: "asc" }))).toEqual(["c", "d", "a", "b"]);
  expect(ids(sortRows(ROWS, COLUMNS, { key: "name", direction: "desc" }))).toEqual(["a", "c", "d", "b"]);
  expect(ids(sortRows(ROWS, COLUMNS, { key: "n", direction: "desc" }))).toEqual(["a", "d", "b", "c"]);
});

it("leaves the order as given without a sort, or for a column that doesn't sort", () => {
  expect(ids(sortRows(ROWS, COLUMNS, null))).toEqual(["a", "b", "c", "d"]);
  expect(ids(sortRows(ROWS, COLUMNS, { key: "plain", direction: "asc" }))).toEqual(["a", "b", "c", "d"]);
});
