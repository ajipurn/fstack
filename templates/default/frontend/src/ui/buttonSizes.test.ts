import { expect, it } from "vitest";
import { openingTag, SOURCES } from "./sourceScan";

// ConfirmDialog draws its own Cancel and Confirm, at the size it is given.
const BUTTONS = /<(Button|IconButton|ButtonLink|FileButton|ConfirmDialog)\b/g;

/** pui's buttons default to md, a size the dashboard never uses: each one names its size,
 *  sm (page headers, toolbars, panel heads, dialogs, empty states, forms) or xs (panel feet
 *  and inline row actions), or passes one through (`size={…}`, or a spread that holds it). */
it("gives every button the dashboard's size, sm or xs", () => {
  const wrong: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    for (const match of source.matchAll(BUTTONS)) {
      const tag = openingTag(source, match.index);
      const size = /\bsize=(?:"(\w+)"|\{)|\{\.\.\./.exec(tag);
      if (!size || (size[1] && !["sm", "xs"].includes(size[1]))) {
        const line = source.slice(0, match.index).split("\n").length;
        wrong.push(`${path.replace(/^\.\.\//, "src/").replace(/^\.\//, "src/ui/")}:${line} <${match[1]}> ${size ? `size="${size[1]}"` : "no size"}`);
      }
    }
  }
  expect(wrong).toEqual([]);
});
