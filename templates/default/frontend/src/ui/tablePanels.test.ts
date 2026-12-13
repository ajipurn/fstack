import { expect, it } from "vitest";
import { openingTag, SOURCES } from "./sourceScan";

/** A table's panel is a gray frame around the column headers, the rows and the pager: it has
 *  no head of its own. Its title and controls go in a `SectionHeader` above it. */
it("gives no table's panel a head", () => {
  const wrong: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    for (const match of source.matchAll(/<Panel\b/g)) {
      const tag = openingTag(source, match.index);
      if (tag.endsWith("/>") || !/\b(title|actions)=/.test(tag)) continue;
      const body = source.slice(match.index + tag.length, source.indexOf("</Panel>", match.index));
      if (/<\w*Table\b/.test(body)) {
        const line = source.slice(0, match.index).split("\n").length;
        wrong.push(`${path.replace(/^\.\.\//, "src/").replace(/^\.\//, "src/ui/")}:${line}`);
      }
    }
  }
  expect(wrong).toEqual([]);
});
