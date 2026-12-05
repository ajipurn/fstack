import { describe, expect, it } from "vitest";
import { neighbours } from "./neighbours";
import { pageCount, pageItems, pageOf } from "./pageSize";
import { rangeSelect, setIds } from "./rangeSelect";
import { nextSort, sortRows } from "./sortRows";

const ORDER = ["a", "b", "c", "d", "e"];
const sorted = (set: Set<string>) => [...set].sort();

describe("rangeSelect", () => {
  it("sets every row from the anchor to the target, the way the target went", () => {
    expect(sorted(rangeSelect(new Set(), ORDER, "b", "d", true))).toEqual(["b", "c", "d"]);
    // Upwards too, and unticking clears the range only.
    expect(sorted(rangeSelect(new Set(ORDER), ORDER, "d", "b", false))).toEqual(["a", "e"]);
  });

  it("changes only the target without an anchor in the list", () => {
    expect(sorted(rangeSelect(new Set(["a"]), ORDER, null, "c", true))).toEqual(["a", "c"]);
    expect(sorted(rangeSelect(new Set(["a"]), ORDER, "gone", "c", true))).toEqual(["a", "c"]);
  });

  it("keeps ids outside the list (other pages) and never mutates its input", () => {
    const selected = new Set(["x", "b"]);
    const next = rangeSelect(selected, ORDER, "a", "c", true);
    expect(sorted(next)).toEqual(["a", "b", "c", "x"]);
    expect(sorted(selected)).toEqual(["b", "x"]);
    expect(sorted(setIds(next, ["x", "a"], false))).toEqual(["b", "c"]);
  });
});

describe("sortRows", () => {
  type Row = { name: string; cost: number | null; at?: Date };
  const rows: Row[] = [
    { name: "b10", cost: 2 },
    { name: "a", cost: null },
    { name: "b9", cost: 5 },
    { name: "C", cost: 2 },
    { name: "", cost: Number.NaN },
  ];
  const names = (list: Row[]) => list.map((r) => r.name);

  it("orders text numeric-aware and case-insensitive, empty last both ways", () => {
    expect(names(sortRows(rows, (r) => r.name, "ascending"))).toEqual(["a", "b9", "b10", "C", ""]);
    expect(names(sortRows(rows, (r) => r.name, "descending"))).toEqual(["C", "b10", "b9", "a", ""]);
  });

  it("orders numbers by value; ties keep their order; null and NaN go last", () => {
    expect(names(sortRows(rows, (r) => r.cost, "ascending"))).toEqual(["b10", "C", "b9", "a", ""]);
    expect(names(sortRows(rows, (r) => r.cost, "descending"))).toEqual(["b9", "b10", "C", "a", ""]);
  });

  it("orders dates and leaves the input alone", () => {
    const dated = [
      { name: "late", cost: 0, at: new Date("2026-03-01") },
      { name: "early", cost: 0, at: new Date("2026-01-01") },
      { name: "none", cost: 0 },
    ];
    expect(names(sortRows(dated, (r) => r.at, "ascending"))).toEqual(["early", "late", "none"]);
    expect(names(dated)).toEqual(["late", "early", "none"]);
  });

  it("turns the sorted column over and starts another at its first direction", () => {
    expect(nextSort(null, "name")).toEqual({ column: "name", direction: "ascending" });
    expect(nextSort({ column: "name", direction: "ascending" }, "name")).toEqual({ column: "name", direction: "descending" });
    expect(nextSort({ column: "name", direction: "descending" }, "name", "descending")).toEqual({
      column: "name",
      direction: "ascending",
    });
    expect(nextSort({ column: "name", direction: "ascending" }, "cost", "descending")).toEqual({
      column: "cost",
      direction: "descending",
    });
  });
});

describe("neighbours", () => {
  it("gives the ids either side and the place in the list", () => {
    expect(neighbours(ORDER, "c")).toEqual({ prev: "b", next: "d", position: 3, total: 5 });
    expect(neighbours(ORDER, "a")).toEqual({ prev: null, next: "b", position: 1, total: 5 });
    expect(neighbours(ORDER, "e")).toEqual({ prev: "d", next: null, position: 5, total: 5 });
    expect(neighbours([], "a")).toEqual({ prev: null, next: null, position: null, total: 0 });
  });

  it("keeps the place of an id that left the list", () => {
    const without = ["a", "b", "d", "e"]; // c (index 2) was filtered out
    expect(neighbours(without, "c")).toEqual({ prev: null, next: null, position: null, total: 4 });
    expect(neighbours(without, "c", 2)).toEqual({ prev: "b", next: "d", position: null, total: 4 });
    expect(neighbours(without, "z", 9)).toEqual({ prev: "e", next: null, position: null, total: 4 });
    expect(neighbours(without, "z", 0)).toEqual({ prev: null, next: "a", position: null, total: 4 });
  });
});

describe("pages", () => {
  it("counts pages and finds a row's page", () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(25, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
    expect(pageOf(0, 25)).toBe(1);
    expect(pageOf(24, 25)).toBe(1);
    expect(pageOf(25, 25)).toBe(2);
    expect(pageOf(200, 100)).toBe(3);
  });

  it("shows every page up to seven, else seven slots around the current one", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageItems(1, 12)).toEqual([1, 2, 3, 4, 5, "gap", 12]);
    expect(pageItems(4, 12)).toEqual([1, 2, 3, 4, 5, "gap", 12]);
    expect(pageItems(5, 12)).toEqual([1, "gap", 4, 5, 6, "gap", 12]);
    expect(pageItems(9, 12)).toEqual([1, "gap", 8, 9, 10, 11, 12]);
    expect(pageItems(99, 12)).toEqual([1, "gap", 8, 9, 10, 11, 12]);
  });
});
