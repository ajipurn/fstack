import { expect, it } from "vitest";

/** Every source file, as text. */
const SOURCES = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true });

const BUTTONS = /<(Button|IconButton|ButtonLink|FileButton)\b/g;

/** The opening tag that starts at `from`: up to the first `>` outside braces and quotes. */
function openingTag(source: string, from: number): string {
  let depth = 0;
  let quote = "";
  for (let i = from + 1; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return source.slice(from, i + 1);
  }
  return source.slice(from);
}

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
