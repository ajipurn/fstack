import { ArrowUp, Check, Minus } from "@gravity-ui/icons";
import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import {
  Checkbox as AriaCheckbox,
  Cell,
  Column,
  Row,
  Table as AriaTable,
  TableBody,
  TableHeader,
  type Selection,
} from "react-aria-components";
import { rangeSelect, setIds } from "../lib/rangeSelect";
import { cues } from "../lib/sound";
import { nextSort, sortRows, type Sort, type SortDirection, type SortValue } from "../lib/sortRows";
import { cn } from "./cn";
import { Empty, Skeleton } from "./surfaces";

export type TableColumn<T> = {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Right-aligned tabular numbers, header included. */
  numeric?: boolean;
  /** The header sorts the rows here by this value (text numeric-aware, empty values last). */
  sortValue?: (row: T) => SortValue;
  /** The header sorts, but the rows arrive sorted (the server's `sort`): no `sortValue`. */
  sortable?: boolean;
  /** The first press sorts this way; another turns it over. A cost or a date may start "descending". */
  firstSort?: SortDirection;
  /** The cell that names its row for screen readers; the first column unless one says so. */
  rowHeader?: boolean;
  /** Classes on the column's header and cells: width, truncation. Colour the cell's content instead. */
  className?: string;
};

const SKELETON = "table-skeleton:";

const idOf = (row: unknown) => String((row as { id?: unknown }).id);

// What a shift-click on a row leaves to the control it lands on.
const CONTROLS = ".table-select, a, button, input, label, select, textarea, [role=button], [role=link]";

/** A row's tick box, or the header's "select all" (react-aria slot "selection"): its state and
 *  label come from the row. Drawn like `Checkbox`, without depending on it. */
function SelectionBox() {
  return (
    <AriaCheckbox slot="selection" className="checkbox" {...cues.toggle}>
      {({ isSelected, isIndeterminate }) => (
        <span className="checkbox-box" aria-hidden="true">
          {isIndeterminate ? <Minus /> : isSelected ? <Check /> : null}
        </span>
      )}
    </AriaCheckbox>
  );
}

/**
 * A data table on react-aria's grid: arrow keys move between rows and cells, Enter opens a row.
 *
 * - `sortValue` columns sort here; `sortable` ones leave the order to the caller. `sort` and
 *   `onSortChange` control the sort; without `sort` the table keeps its own (from `defaultSort`).
 * - `selected` + `onSelectedChange` add a checkbox column. The header ticks or clears the rows
 *   shown; shift-click (on a box, or on a row once a click there ticks) sets every row from the
 *   last one clicked the way the clicked one went. Shift+↑/↓ grows or shrinks a range from where
 *   it started; Space ticks, Escape clears the rows shown. Ticks on other pages stay. With
 *   `onRowAction` too, a click opens the row until something is ticked, then ticks rows
 *   (react-aria's checkbox selection).
 * - Rows that open or tick are pressed, not dragged: their text can't be selected with the
 *   mouse. Put values people copy in the row's detail (a `CopyButton`).
 * - `loading` shows skeleton rows while there are no rows yet, and dims stale ones after that.
 *   With no rows and not loading, the table is just `empty` (no headers over nothing).
 * - `stickyHeader` keeps the column headers under the app's header as the page scrolls; on narrow
 *   screens the table scrolls sideways instead.
 */
export function Table<T>({
  columns,
  rows,
  rowKey = idOf,
  rowLabel,
  loading,
  skeletonRows = 5,
  empty,
  sort: sortProp,
  defaultSort = null,
  onSortChange,
  selected,
  onSelectedChange,
  canSelect,
  onRowAction,
  stickyHeader,
  className,
  "aria-label": ariaLabel,
}: {
  columns: TableColumn<T>[];
  /** The rows, in the order the caller wants them unless a `sortValue` column is sorted. */
  rows: readonly T[] | undefined;
  /** A row's id (selection, React keys); defaults to `row.id`. */
  rowKey?: (row: T) => string;
  /** Read for a row by screen readers' type-ahead; defaults to its cells' text. */
  rowLabel?: (row: T) => string;
  loading?: boolean;
  skeletonRows?: number;
  /** What an empty table says, usually an `<Empty>`. */
  empty?: ReactNode;
  sort?: Sort | null;
  defaultSort?: Sort | null;
  onSortChange?: (sort: Sort) => void;
  selected?: ReadonlySet<string>;
  onSelectedChange?: (selected: Set<string>) => void;
  /** Rows it returns false for get no tick (they still open). */
  canSelect?: (row: T) => boolean;
  onRowAction?: (row: T) => void;
  stickyHeader?: boolean;
  className?: string;
  "aria-label": string;
}) {
  const [ownSort, setOwnSort] = useState<Sort | null>(defaultSort);
  const sort = sortProp !== undefined ? sortProp : ownSort;
  const sortColumn = sort ? columns.find((column) => column.id === sort.column) : undefined;
  const list = rows ?? [];
  const shown = sort && sortColumn?.sortValue ? sortRows(list, sortColumn.sortValue, sort.direction) : list;
  const skeleton = !!loading && shown.length === 0;
  const rowHeader = (columns.find((column) => column.rowHeader) ?? columns[0])?.id;

  const selectable = selected !== undefined && onSelectedChange !== undefined;
  const locked = canSelect ? shown.filter((row) => !canSelect(row)).map(rowKey) : [];
  const lockedIds = new Set(locked);
  const order = shown.map(rowKey).filter((id) => !lockedIds.has(id));
  const ticked = selectable ? order.filter((id) => selected.has(id)) : [];

  // Shift and the row under the pointer or the focus, read before react-aria reports a change.
  // react-aria keeps no anchor under controlled selection, so ranges are done here.
  const shift = useRef(false);
  const pressed = useRef<string | null>(null);
  const anchor = useRef<string | null>(null);
  // Shift+↑/↓ extends from a fixed anchor; `handled` drops react-aria's report of a keystroke
  // this table already answered.
  const extending = useRef(false);
  const handled = useRef(false);
  const note = (event: MouseEvent | PointerEvent | KeyboardEvent) => {
    shift.current = event.shiftKey;
    extending.current = false;
    handled.current = false;
    const row = event.target instanceof Element ? event.target.closest("tbody tr[data-key]") : null;
    pressed.current = row?.getAttribute("data-key") ?? null;
  };

  // A shift-click on a row's body, where a click would tick it (with a row action, once
  // something is ticked): the row and its range go the way a box would, ticked or not.
  // react-aria would only add the row, and do nothing for one already ticked.
  const shiftRow = (event: MouseEvent | PointerEvent): HTMLElement | null => {
    if (!event.shiftKey || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return null;
    if (!(event.target instanceof Element)) return null;
    const row = event.target.closest<HTMLElement>("tbody tr[data-key]");
    const control = event.target.closest(CONTROLS);
    if (!row || (control && row.contains(control))) return null;
    const id = row.getAttribute("data-key") ?? "";
    if (!order.includes(id) || (onRowAction && ticked.length === 0)) return null;
    return row;
  };
  const onPointerDownCapture = (event: PointerEvent) => {
    note(event);
    // react-aria never sees this press; the click below sets the range.
    if (shiftRow(event)) event.stopPropagation();
  };
  const onClickCapture = (event: MouseEvent) => {
    note(event);
    const row = shiftRow(event);
    if (!selectable || !row) return;
    event.stopPropagation();
    const id = row.getAttribute("data-key") ?? "";
    onSelectedChange(rangeSelect(selected, order, anchor.current, id, !selected.has(id)));
    anchor.current = id;
    row.focus({ preventScroll: true });
  };

  const onKeyDownCapture = (event: KeyboardEvent) => {
    note(event);
    const from = pressed.current;
    if (!selectable || from === null || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const ids = shown.map(rowKey);
    const at = ids.indexOf(from);
    const to = at + (event.key === "ArrowDown" ? 1 : -1);
    if (at < 0 || to < 0 || to >= ids.length) return;
    extending.current = true;
    const start = anchor.current === null ? -1 : ids.indexOf(anchor.current);
    if (start < 0) {
      // A new range starts at the focused row: Shift+↓ ticks it and the next.
      anchor.current = from;
      return;
    }
    // Back toward the anchor: the row left behind is unticked (react-aria would keep it).
    if (at !== start && Math.sign(to - at) === Math.sign(start - at) && selected.has(from)) {
      handled.current = true;
      onSelectedChange(setIds(selected, [from], false));
    }
  };

  const select = (keys: Selection) => {
    if (!selectable || handled.current) return;
    const before = new Set(ticked);
    const after = keys === "all" ? new Set(order) : new Set([...keys].map(String));
    const flipped = order.filter((id) => before.has(id) !== after.has(id));
    const target = flipped.length === 1 ? flipped[0] : pressed.current;
    let next: Set<string>;
    if (shift.current && flipped.length > 0 && target !== null && order.includes(target)) {
      next = rangeSelect(selected, order, anchor.current, target, after.has(target));
    } else {
      // Only the rows shown change; ticks elsewhere (other pages) stay.
      next = new Set(selected);
      for (const id of order) {
        if (after.has(id)) next.add(id);
        else next.delete(id);
      }
    }
    // A keyboard range keeps its anchor; a click moves it to the row clicked.
    if (target !== null && !extending.current) anchor.current = target;
    shift.current = false;
    pressed.current = null;
    onSelectedChange(next);
  };

  const sortable = (column: TableColumn<T>) => !!(column.sortValue || column.sortable);
  const columnClass = (column: TableColumn<T>) => cn(column.numeric && "num", column.className) || undefined;
  const checkboxes = selectable && !skeleton;

  if (!skeleton && shown.length === 0) return <>{empty ?? <Empty title="Nothing to show" />}</>;

  return (
    <div
      className="table-wrap"
      data-sticky={stickyHeader || undefined}
      data-busy={(loading && !skeleton) || undefined}
      aria-busy={loading || undefined}
      onPointerDownCapture={selectable ? onPointerDownCapture : undefined}
      onClickCapture={selectable ? onClickCapture : undefined}
      onKeyDownCapture={selectable ? onKeyDownCapture : undefined}
      // A shift-click ticks a range; it shouldn't also select the text between the rows.
      onMouseDownCapture={selectable ? (event) => event.shiftKey && event.preventDefault() : undefined}
    >
      <AriaTable
        aria-label={ariaLabel}
        className={cn("table", onRowAction && "table-actions", className)}
        selectionMode={checkboxes ? "multiple" : "none"}
        selectionBehavior="toggle"
        selectedKeys={ticked}
        onSelectionChange={select}
        disabledKeys={skeleton ? Array.from({ length: skeletonRows }, (_, i) => `${SKELETON}${i}`) : locked}
        disabledBehavior="selection"
        sortDescriptor={sort ?? undefined}
        onSortChange={(descriptor) => {
          const column = String(descriptor.column);
          const next = nextSort(sort, column, columns.find((c) => c.id === column)?.firstSort);
          if (sortProp === undefined) setOwnSort(next);
          onSortChange?.(next);
        }}
        onRowAction={
          onRowAction &&
          ((key) => {
            const row = shown.find((r) => rowKey(r) === String(key));
            if (row !== undefined) onRowAction(row);
          })
        }
      >
        <TableHeader>
          {selectable && (
            <Column className="table-select" textValue="Select">
              {checkboxes && <SelectionBox />}
            </Column>
          )}
          {columns.map((column) => (
            <Column
              key={column.id}
              id={column.id}
              isRowHeader={column.id === rowHeader}
              allowsSorting={sortable(column)}
              textValue={typeof column.header === "string" ? column.header : column.id}
              className={columnClass(column)}
            >
              {sortable(column) ? (
                <span className="th-sort">
                  {column.header}
                  <ArrowUp className="th-sort-icon" aria-hidden="true" />
                </span>
              ) : (
                column.header
              )}
            </Column>
          ))}
        </TableHeader>
        <TableBody>
          {skeleton
            ? Array.from({ length: skeletonRows }, (_, i) => (
                <Row key={i} id={`${SKELETON}${i}`} textValue="Loading" className="table-skeleton-row">
                  {selectable && <Cell className="table-select" />}
                  {columns.map((column) => (
                    <Cell key={column.id} className={columnClass(column)}>
                      <Skeleton className={cn("h-3.5", column.numeric ? "ml-auto w-12" : "w-3/5 min-w-12 max-w-40")} />
                    </Cell>
                  ))}
                </Row>
              ))
            : shown.map((row) => {
                const id = rowKey(row);
                return (
                  <Row key={id} id={id} textValue={rowLabel?.(row)}>
                    {selectable && (
                      <Cell className="table-select">
                        <SelectionBox />
                      </Cell>
                    )}
                    {columns.map((column) => (
                      <Cell key={column.id} className={columnClass(column)}>
                        {column.cell(row)}
                      </Cell>
                    ))}
                  </Row>
                );
              })}
        </TableBody>
      </AriaTable>
    </div>
  );
}
