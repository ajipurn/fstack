export type SortDirection = "ascending" | "descending";
/** A table's sort: react-aria's SortDescriptor with a string column id. */
export type Sort = { column: string; direction: SortDirection };
export type SortValue = string | number | boolean | Date | null | undefined;

// Numeric-aware and case-insensitive: "b9" before "b10", "a" next to "A".
const text = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const isEmpty = (value: SortValue) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (typeof value === "number" && Number.isNaN(value)) ||
  (value instanceof Date && Number.isNaN(value.getTime()));

function compare(a: NonNullable<SortValue>, b: NonNullable<SortValue>): number {
  if (typeof a === "string" && typeof b === "string") return text.compare(a, b);
  if (typeof a === "string" || typeof b === "string") return text.compare(String(a), String(b));
  return Number(a) - Number(b); // numbers, booleans, dates
}

/**
 * `rows` ordered by `value`: text numeric-aware and case-insensitive, numbers, dates and
 * booleans by value. Empty values (null, undefined, "", NaN) go last in either direction, and
 * ties keep the rows' own order, the way a server sorts a paged list. Returns a new array.
 */
export function sortRows<T>(rows: readonly T[], value: (row: T) => SortValue, direction: SortDirection): T[] {
  const sign = direction === "ascending" ? 1 : -1;
  const keyed = rows.map((row, index) => ({ row, index, value: value(row) }));
  const filled = keyed.filter((entry) => !isEmpty(entry.value));
  const empty = keyed.filter((entry) => isEmpty(entry.value));
  filled.sort((a, b) => sign * compare(a.value!, b.value!) || a.index - b.index);
  return [...filled, ...empty].map((entry) => entry.row);
}

/** The sort after a press on `column`'s header: the sorted column turns over, another starts
 *  at its `first` direction (a cost or a date column may want "descending" first). */
export function nextSort(current: Sort | null | undefined, column: string, first: SortDirection = "ascending"): Sort {
  if (current?.column === column) {
    return { column, direction: current.direction === "ascending" ? "descending" : "ascending" };
  }
  return { column, direction: first };
}
