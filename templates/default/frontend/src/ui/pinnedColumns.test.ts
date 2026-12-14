import { expect, it } from "vitest";
import { SOURCES } from "./sourceScan";

/** A list that folds its columns into one never scrolls sideways, so it has nothing to pin: its
 *  file says so in these words. */
const ONE_COLUMN = /\bone column, nothing to pin\b/;

/** A table wider than its panel scrolls sideways, and its key column stays put: every file that
 *  draws a DataTable pins one of its columns (`pinned: true`). */
it("pins a column in every table", () => {
  const unpinned = Object.entries(SOURCES)
    .filter(([, source]) => /<DataTable\b/.test(source) && !ONE_COLUMN.test(source) && !/\bpinned: true\b/.test(source))
    .map(([path]) => path.replace(/^\.\.\//, "src/"));
  expect(unpinned).toEqual([]);
});
