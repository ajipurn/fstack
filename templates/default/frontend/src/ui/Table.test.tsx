// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Sort } from "../lib/sortRows";
import { Table, type TableColumn } from "./Table";

vi.mock("../lib/sound", () => ({ cues: {} }));

type Item = { id: string; name: string; cost: number | null };
const ITEMS: Item[] = [
  { id: "a", name: "Alpha", cost: 3 },
  { id: "b", name: "bravo", cost: null },
  { id: "c", name: "Charlie", cost: 12 },
  { id: "d", name: "delta", cost: 1 },
  { id: "e", name: "Echo", cost: 7 },
];
const COLUMNS: TableColumn<Item>[] = [
  { id: "name", header: "Name", cell: (item) => item.name, sortValue: (item) => item.name },
  { id: "cost", header: "Cost", numeric: true, cell: (item) => item.cost ?? "—", sortValue: (item) => item.cost, firstSort: "descending" },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const names = () => [...host.querySelectorAll("tbody tr")].map((row) => row.querySelector('[role="rowheader"]')?.textContent);
const header = (label: string) => [...host.querySelectorAll("th")].find((th) => th.textContent === label)!;
const box = (id: string) => host.querySelector<HTMLInputElement>(`tr[data-key="${id}"] input[type="checkbox"]`)!;
const allBox = () => host.querySelector<HTMLInputElement>("thead input[type='checkbox']")!;
const click = (element: Element, shiftKey = false) =>
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey }));
  });

it("sorts by the pressed header, empty values last, and turns the column over", async () => {
  await act(() => root.render(<Table aria-label="Items" columns={COLUMNS} rows={ITEMS} />));
  expect(names()).toEqual(["Alpha", "bravo", "Charlie", "delta", "Echo"]);
  await click(header("Cost"));
  expect(header("Cost").getAttribute("aria-sort")).toBe("descending"); // its first direction
  expect(names()).toEqual(["Charlie", "Echo", "Alpha", "delta", "bravo"]);
  await click(header("Cost"));
  expect(names()).toEqual(["delta", "Alpha", "Echo", "Charlie", "bravo"]);
  await click(header("Name"));
  expect(header("Name").getAttribute("aria-sort")).toBe("ascending");
  expect(header("Cost").getAttribute("aria-sort")).toBe("none");
  expect(names()).toEqual(["Alpha", "bravo", "Charlie", "delta", "Echo"]);
});

it("leaves the order to the caller for server-sorted columns", async () => {
  const onSortChange = vi.fn();
  const columns: TableColumn<Item>[] = [{ id: "name", header: "Name", cell: (item) => item.name, sortable: true }];
  const sort: Sort = { column: "name", direction: "descending" };
  await act(() => root.render(<Table aria-label="Items" columns={columns} rows={ITEMS} sort={sort} onSortChange={onSortChange} />));
  expect(header("Name").getAttribute("aria-sort")).toBe("descending");
  await click(header("Name"));
  expect(onSortChange).toHaveBeenCalledWith({ column: "name", direction: "ascending" });
  expect(names()).toEqual(["Alpha", "bravo", "Charlie", "delta", "Echo"]);
});

function Selectable({
  rows,
  initial = [],
  canSelect,
  onRowAction,
}: {
  rows: Item[];
  initial?: string[];
  canSelect?: (item: Item) => boolean;
  onRowAction?: (item: Item) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set(initial));
  return (
    <>
      <output>{[...selected].sort().join(",")}</output>
      <Table
        aria-label="Items"
        columns={COLUMNS}
        rows={rows}
        selected={selected}
        onSelectedChange={setSelected}
        canSelect={canSelect}
        onRowAction={onRowAction}
      />
    </>
  );
}
const picked = () => host.querySelector("output")!.textContent;
const row = (id: string) => host.querySelector<HTMLElement>(`tr[data-key="${id}"]`)!;
const cell = (id: string) => row(id).querySelector("td:not(.table-select)")!;
const focused = () => document.activeElement?.closest("tr")?.getAttribute("data-key");
/** A key pressed and let go on whatever has focus. */
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    const target = document.activeElement!;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, ...init }));
  });

it("ticks a range with shift-click, the way the clicked box went", async () => {
  await act(() => root.render(<Selectable rows={ITEMS} />));
  await click(box("b"));
  await click(box("d"), true);
  expect(picked()).toBe("b,c,d");
  expect(host.querySelectorAll("tbody tr[data-selected]")).toHaveLength(3);
  expect(allBox().indeterminate).toBe(true);
  // From the last box clicked (d) up to c, unticking: c and d go.
  await click(box("c"), true);
  expect(picked()).toBe("b");
  // A range follows the order shown: sort by cost (descending: c, e, a, d, b).
  await click(header("Cost"));
  await click(box("e"));
  await click(box("d"), true);
  expect(picked()).toBe("a,b,d,e");
});

it("ticks and clears the rows shown from the header, keeping ticks on other pages", async () => {
  await act(() => root.render(<Selectable rows={ITEMS.slice(0, 3)} initial={["x", "y"]} />));
  expect(allBox().checked).toBe(false);
  expect(allBox().indeterminate).toBe(false); // other pages' ticks don't show here
  await click(allBox());
  expect(picked()).toBe("a,b,c,x,y");
  expect(allBox().checked).toBe(true);
  await click(allBox());
  expect(picked()).toBe("x,y");
});

it("skips rows that can't be ticked", async () => {
  await act(() => root.render(<Selectable rows={ITEMS} canSelect={(item) => item.id !== "c"} />));
  expect(box("c").disabled).toBe(true);
  await click(box("a"));
  await click(box("e"), true);
  expect(picked()).toBe("a,b,d,e");
  await click(allBox());
  expect(picked()).toBe("");
});

it("opens a row, shows skeleton rows while loading and an empty state after", async () => {
  const open = vi.fn();
  const render = (rows: Item[] | undefined, loading: boolean) =>
    act(() =>
      root.render(
        <Table aria-label="Items" columns={COLUMNS} rows={rows} loading={loading} onRowAction={open} empty={<p>No items yet</p>} />,
      ),
    );
  await render(undefined, true);
  expect(host.querySelectorAll("tbody tr.table-skeleton-row")).toHaveLength(5);
  expect(host.querySelector(".table-wrap")!.getAttribute("aria-busy")).toBe("true");
  await render([], false);
  expect(host.querySelector("table")).toBeNull(); // no headers over nothing
  expect(host.textContent).toBe("No items yet");
  await render(ITEMS, true);
  expect(host.querySelector(".table-wrap")!.hasAttribute("data-busy")).toBe(true);
  await render(ITEMS, false);
  await click(host.querySelector('tr[data-key="c"] td')!);
  expect(open).toHaveBeenCalledWith(ITEMS[2]);
});

it("ticks from the keyboard: Space, Shift+arrows that grow and shrink, Escape and select-all on the rows shown", async () => {
  await act(() => root.render(<Selectable rows={ITEMS} initial={["x"]} />)); // x: another page
  await act(() => row("b").focus());
  await press(" ");
  expect(picked()).toBe("b,x");
  await press("ArrowDown", { shiftKey: true });
  expect(focused()).toBe("c");
  expect(picked()).toBe("b,c,x");
  await press("ArrowDown", { shiftKey: true });
  expect(picked()).toBe("b,c,d,x");
  // Back toward where the range started: it shrinks, then grows the other way past it.
  await press("ArrowUp", { shiftKey: true });
  expect(focused()).toBe("c");
  expect(picked()).toBe("b,c,x");
  await press("ArrowUp", { shiftKey: true });
  expect(picked()).toBe("b,x");
  await press("ArrowUp", { shiftKey: true });
  expect(picked()).toBe("a,b,x");
  await press("Escape");
  expect(picked()).toBe("x");
  await press("a", /^Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true });
  expect(picked()).toBe("a,b,c,d,e,x");
});

it("starts a keyboard range at the focused row", async () => {
  await act(() => root.render(<Selectable rows={ITEMS} />));
  await act(() => row("c").focus());
  await press("ArrowDown", { shiftKey: true });
  expect(picked()).toBe("c,d");
  await press("ArrowUp", { shiftKey: true });
  expect(picked()).toBe("c");
});

it("opens a row with a click or Enter until something is ticked, then a click ticks it", async () => {
  const open = vi.fn();
  await act(() => root.render(<Selectable rows={ITEMS} onRowAction={open} />));
  await click(cell("c"));
  expect(open).toHaveBeenLastCalledWith(ITEMS[2]);
  await act(() => row("d").focus());
  await press("Enter");
  expect(open).toHaveBeenLastCalledWith(ITEMS[3]);
  expect(picked()).toBe("");
  await click(box("a"));
  await click(cell("c"));
  expect(picked()).toBe("a,c");
  await click(cell("c"));
  expect(picked()).toBe("a");
  expect(open).toHaveBeenCalledTimes(2);
});

it("shift-clicks on a row's body like on its box, ticked or not", async () => {
  const open = vi.fn();
  await act(() => root.render(<Selectable rows={ITEMS} onRowAction={open} />));
  await click(cell("b"), true); // nothing ticked: the click opens the row
  expect(open).toHaveBeenCalledOnce();
  expect(picked()).toBe("");
  await click(box("a"));
  await click(box("b"));
  await click(box("e"));
  expect(picked()).toBe("a,b,e");
  // From e (clicked last) to e, which is ticked: it goes, as its box would.
  await click(cell("e"), true);
  expect(picked()).toBe("a,b");
  // From e to c, which isn't ticked: c, d and e are.
  await click(cell("c"), true);
  expect(picked()).toBe("a,b,c,d,e");
  // From c to d, ticked: both go.
  await click(cell("d"), true);
  expect(picked()).toBe("a,b,e");
  expect(focused()).toBe("d");
  expect(open).toHaveBeenCalledOnce();
});

it("shift-clicks a range on rows that don't open", async () => {
  await act(() => root.render(<Selectable rows={ITEMS} />));
  await click(cell("b"));
  await click(cell("d"), true);
  expect(picked()).toBe("b,c,d");
  await click(cell("c"), true);
  expect(picked()).toBe("b");
});
