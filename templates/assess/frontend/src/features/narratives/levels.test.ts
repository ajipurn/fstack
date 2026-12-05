import { describe, expect, it } from "vitest";
import { blankDraft, changed, check, toDrafts, type Draft } from "./levels";
import type { RatingLevel } from "./types";

const SCALE: RatingLevel[] = [
  { score: 1, label: "Not yet", interpretation: "Rarely shows it.", band_start: 1, band_end: 1.5 },
  { score: 2, label: "Developing", interpretation: "Shows it sometimes.", band_start: 1.5, band_end: 2.5 },
  { score: 3, label: "Solid", interpretation: "Shows it as expected.", band_start: 2.5, band_end: 3.5 },
];

const row = (score: string, label: string, start: string, end: string): Draft => ({
  key: `${score}-${label}`,
  score,
  label,
  interpretation: "",
  band_start: start,
  band_end: end,
});

describe("rating levels form", () => {
  it("round-trips the stored levels unchanged and sorted by score", () => {
    const drafts = toDrafts([...SCALE].reverse());
    const { levels, problems } = check(drafts);
    expect(problems).toEqual([]);
    expect(levels?.map((level) => level.score)).toEqual([1, 2, 3]);
    expect(levels?.[0]).toEqual({ score: 1, label: "Not yet", interpretation: "Rarely shows it.", band_start: 1, band_end: 1.5 });
    expect(changed(drafts, SCALE)).toBe(false);
  });

  it("names every problem the API would refuse, by row", () => {
    const { levels, problems } = check([
      row("1", "Low", "1", "2"),
      row("1", "low", "1.5", "3"),
      row("101", "", "4", "3"),
      row("2.5", "Mid", "", "5"),
    ]);
    expect(levels).toBeNull();
    expect(problems).toEqual([
      "Row 2: score 1 is on row 1 too.",
      "Row 2: the label low is on row 1 too.",
      "Row 3: the score is a whole number from 0 to 100.",
      "Row 3: the label has 1 to 80 characters.",
      "Row 3: the band starts after it ends.",
      "Row 4: the score is a whole number from 0 to 100.",
      "Row 4: the band starts and ends at a number.",
      "Row 2: its band overlaps the band of row 1.",
    ]);
    expect(check([]).problems).toEqual(["Add at least one level."]);
  });

  it("lets bands meet but not overlap", () => {
    expect(check([row("1", "A", "1", "2"), row("2", "B", "2", "3")]).problems).toEqual([]);
    expect(check([row("1", "A", "1", "2.1"), row("2", "B", "2", "3")]).problems).toEqual(["Row 2: its band overlaps the band of row 1."]);
  });

  it("sees an edit, a removal and a new row, but not a reorder", () => {
    const drafts = toDrafts(SCALE);
    expect(changed([...drafts].reverse(), SCALE)).toBe(false);
    expect(changed(drafts.map((d, i) => (i === 0 ? { ...d, label: "Emerging" } : d)), SCALE)).toBe(true);
    expect(changed(drafts.slice(1), SCALE)).toBe(true);
    expect(changed([...drafts, blankDraft(drafts)], SCALE)).toBe(true);
  });

  it("starts a new row after the last score and band", () => {
    const next = blankDraft(toDrafts(SCALE));
    expect(next).toMatchObject({ score: "4", band_start: "3.5", band_end: "4.5", label: "" });
    expect(blankDraft([])).toMatchObject({ score: "1", band_start: "0.5", band_end: "1.5" });
  });
});
