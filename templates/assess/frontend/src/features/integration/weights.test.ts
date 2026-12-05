import { describe, expect, it } from "vitest";
import type { LevelWeights } from "./types";
import {
  changed,
  effective,
  even,
  formatPercent,
  parsePercent,
  percent,
  problems,
  rest,
  room,
  setWeight,
  share,
  toBody,
  toDraft,
  toSet,
  toValues,
  TOTAL,
} from "./weights";

const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
const CODES = ["SIM", "INT", "PQ"];

describe("setWeight", () => {
  it("keeps the set at 1000: the last instrument takes the rest", () => {
    const next = setWeight([400, 350, 250], 0, 500);
    expect(next).toEqual([500, 350, 150]);
    expect(total(next)).toBe(TOTAL);
  });

  it("clamps a weight to 0 and to what the others leave it", () => {
    expect(setWeight([400, 350, 250], 0, 900)).toEqual([650, 350, 0]);
    expect(setWeight([400, 350, 250], 1, -20)).toEqual([400, 0, 600]);
    expect(room([400, 350, 250], 0)).toBe(650);
    expect(room([400, 350, 250], 1)).toBe(600);
  });

  it("rounds to a whole per mille, and leaves the rest and nonsense alone", () => {
    expect(setWeight([400, 350, 250], 0, 333.4)).toEqual([333, 350, 317]);
    expect(setWeight([400, 350, 250], 2, 100)).toEqual([400, 350, 250]);
    expect(setWeight([400, 350, 250], 0, Number.NaN)).toEqual([400, 350, 250]);
  });

  it("sums to 1000 whatever is set, in any order", () => {
    let values = even(4);
    for (const [index, value] of [
      [0, 990],
      [1, 500],
      [2, 70],
      [0, 0],
      [2, 1000],
      [1, 12.6],
    ] as const) {
      values = setWeight(values, index, value);
      expect(total(values)).toBe(TOTAL);
      expect(values.every((v) => v >= 0)).toBe(true);
    }
    expect(rest(values)).toBe(values[3]);
  });

  it("has nothing to set with one instrument: it is the rest, at 100%", () => {
    expect(setWeight([1000], 0, 400)).toEqual([1000]);
    expect(rest([1000])).toBe(1000);
  });
});

describe("toValues and toSet", () => {
  it("orders a stored set by the instruments, an instrument left out at 0", () => {
    expect(toValues({ PQ: 300, SIM: 700 }, CODES)).toEqual([700, 0, 300]);
    expect(toSet([700, 0, 300], CODES)).toEqual({ SIM: 700, PQ: 300 });
  });

  it("cuts a set that doesn't sum to 1000 so it does", () => {
    expect(toValues({ SIM: 800, INT: 600 }, CODES)).toEqual([800, 200, 0]);
    expect(toValues({ SIM: 200 }, CODES)).toEqual([200, 0, 800]);
    expect(toValues(null, CODES)).toEqual([0, 0, 1000]);
    expect(toValues({ SIM: 1000 }, [])).toEqual([]);
  });

  it("splits a new set evenly in whole percents", () => {
    expect(even(3)).toEqual([330, 330, 340]);
    expect(even(4)).toEqual([250, 250, 250, 250]);
    expect(even(1)).toEqual([1000]);
    expect(total(even(7))).toBe(TOTAL);
  });
});

describe("formatting", () => {
  it("shows per mille as a percent to 0.1", () => {
    expect(percent(1000)).toBe("100%");
    expect(percent(333)).toBe("33.3%");
    expect(percent(400)).toBe("40%");
    expect(percent(5)).toBe("0.5%");
    expect(percent(0)).toBe("0%");
    expect(formatPercent(125)).toBe("12.5");
    expect(share(1 / 3)).toBe("33.3%");
    expect(share(0.4)).toBe("40%");
  });

  it("reads a typed percent, rounded to 0.1%", () => {
    expect(parsePercent("33.3")).toBe(333);
    expect(parsePercent("33,34 %")).toBe(333);
    expect(parsePercent("12.55")).toBe(126);
    expect(parsePercent(" 40 ")).toBe(400);
    expect(parsePercent("")).toBeNull();
    expect(parsePercent("abc")).toBeNull();
  });
});

const LEVEL: LevelWeights = {
  level: "Operations Lead",
  rule: "integration@1",
  colour_value: 0.75,
  neutral_band: 0.2,
  revision: 3,
  updated_by: "example",
  updated_at: "2026-12-01T09:00:00Z",
  instruments: CODES.map((code) => ({ code, name: code, scope: "key_action", kind: "colour", required: true })),
  default: { SIM: 500, INT: 300, PQ: 200 },
  competencies: { PLAN: { SIM: 1000 } },
  key_actions: { "PLAN-2": { INT: 600, PQ: 400 } },
  framework: [
    { code: "PLAN", name: "Planning the Work", key_actions: [{ code: "PLAN-1", name: "Sets priorities" }, { code: "PLAN-2", name: "Plans ahead" }] },
    { code: "SOLVE", name: "Solving Problems", key_actions: [{ code: "SOLVE-1", name: "Finds the cause" }] },
  ],
};

describe("a level's draft", () => {
  it("finds where a key action's weights come from", () => {
    const draft = toDraft(LEVEL);
    expect(effective(draft, "PLAN", "PLAN-2")).toEqual({ from: "key_action", values: [0, 600, 400] });
    expect(effective(draft, "PLAN", "PLAN-1")).toEqual({ from: "competency", values: [1000, 0, 0] });
    expect(effective(draft, "SOLVE", "SOLVE-1")).toEqual({ from: "default", values: [500, 300, 200] });
    expect(effective({ ...draft, default: null }, "SOLVE", "SOLVE-1")).toEqual({ from: null, values: null });
  });

  it("keeps a custom set turned off out of the save, and is unchanged until something is", () => {
    const draft = toDraft(LEVEL);
    expect(changed(draft, LEVEL)).toBe(false);
    const off = { ...draft, competencies: { PLAN: { custom: false, values: [1000, 0, 0] } } };
    expect(changed(off, LEVEL)).toBe(true);
    expect(toBody(off, CODES, LEVEL.framework)).toEqual({
      colour_value: 0.75,
      neutral_band: 0.2,
      default: { SIM: 500, INT: 300, PQ: 200 },
      competencies: {},
      key_actions: { "PLAN-2": { INT: 600, PQ: 400 } },
    });
    expect(changed({ ...off, competencies: { PLAN: { custom: true, values: [1000, 0, 0] } } }, LEVEL)).toBe(false);
    expect(changed({ ...draft, colour_value: "0.8" }, LEVEL)).toBe(true);
  });

  it("checks the colour value and the neutral band", () => {
    expect(problems({ colour_value: "0.75", neutral_band: "0.2" })).toEqual([]);
    expect(problems({ colour_value: "0", neutral_band: "0" })).toEqual(["The colour value is above 0, at most 1."]);
    expect(problems({ colour_value: "0.5", neutral_band: "0.5" })).toEqual(["The neutral band is below the colour value."]);
    expect(problems({ colour_value: "", neutral_band: "x" })).toHaveLength(2);
  });
});
