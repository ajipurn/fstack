import { describe, expect, it } from "vitest";
import { neighbours } from "./neighbours";
import { pageCount } from "./pageSize";

const ORDER = ["a", "b", "c", "d", "e"];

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
  it("counts the pages rows fill, at least one", () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(25, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
  });
});
