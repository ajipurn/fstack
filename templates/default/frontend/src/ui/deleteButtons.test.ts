import { expect, it } from "vitest";
import { openingTag, SOURCES } from "./sourceScan";

/** A button that deletes (its label says Delete, or it shows the trash icon) is pui's danger
 *  variant: a labelled one `danger`, an icon-only row action `ghost-danger`. A ConfirmDialog
 *  asks before either deletes, and its confirm is `tone="danger"`. */
it("draws every delete button in a danger variant", () => {
  const wrong: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    for (const match of source.matchAll(/<(Button|IconButton|ButtonLink)\b/g)) {
      const tag = openingTag(source, match.index);
      if (tag.endsWith("/>")) continue;
      const end = source.indexOf(`</${match[1]}>`, match.index);
      const body = source.slice(match.index + tag.length, end);
      const deletes = /<TrashBin\b/.test(body) || /^\s*(?:<[^>]+>\s*)*Delete\b/.test(body) || /aria-label=\{?[`"]Delete\b/.test(tag);
      if (!deletes) continue;
      // A literal variant, or the ones an expression picks between (Delete or Restore).
      const found = /\bvariant=(?:"([\w-]+)"|\{([^}]*)\})/.exec(tag);
      const variants = found?.[1] ? [found[1]] : [...(found?.[2] ?? "").matchAll(/"([\w-]+)"/g)].map((m) => m[1]);
      const variant = variants.join("|") || undefined;
      const want = match[1] === "IconButton" ? ["ghost-danger", "danger"] : ["danger"];
      if (!variants.some((v) => want.includes(v))) {
        const line = source.slice(0, match.index).split("\n").length;
        wrong.push(`${path.replace(/^\.\.\//, "src/").replace(/^\.\//, "src/ui/")}:${line} <${match[1]}> ${variant ?? "no variant"}`);
      }
    }
  }
  expect(wrong).toEqual([]);
});
