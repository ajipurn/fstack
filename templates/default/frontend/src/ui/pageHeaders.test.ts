import { expect, it } from "vitest";
import { openingTag, SOURCES } from "./sourceScan";

/** A page's head lines its actions up with the foot of its words (`.page-head`, align-items:
 *  flex-end). A title alone would sit lower than every other page's, so each page says in a
 *  line what it is for (`description`); a record's page names what it is above the title
 *  (`eyebrow`) instead. */
it("gives every page header a description or an eyebrow", () => {
  const bare: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    for (const match of source.matchAll(/<PageHeader\b/g)) {
      const tag = openingTag(source, match.index);
      if (!/\b(description|eyebrow)=/.test(tag)) {
        const line = source.slice(0, match.index).split("\n").length;
        bare.push(`${path.replace(/^\.\.\//, "src/")}:${line}`);
      }
    }
  }
  expect(bare).toEqual([]);
});
