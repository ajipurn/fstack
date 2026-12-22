/** Every source file of ours (not pui's), as text, for the tests that hold the code to a convention. */
export const SOURCES = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx", "!../components/pui/**"], { query: "?raw", import: "default", eager: true });

/** The opening tag that starts at `from`: up to the first `>` outside braces and quotes. */
export function openingTag(source: string, from: number): string {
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
