// `bun run db:merge`: after `fstack update` brought new migrations into a project that has
// migrations of its own, put fstack's after the project's in drizzle/meta.
//
// Both sides add entries at the end of meta/_journal.json and a snapshot numbered after the
// last one (meta/0002_snapshot.json…), so the update leaves conflicts there. This keeps the
// project's entries and snapshots as they are, appends fstack's new entries (renumbered; tag
// and `when` unchanged, so databases recognize them), and writes the snapshot drizzle-kit
// diffs the next `make revision` against: schema.ts as it is now, after the project's last
// snapshot. A new database then runs the project's migrations before fstack's, as existing
// databases did: they were written for the tables as they were before the update.
// Run it with schema.ts merged and matching the migrations, before changing it further.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateMySQLDrizzleJson } from "drizzle-kit/api";

type Entry = { idx: number; version: string; when: number; tag: string; breakpoints: boolean };
type Journal = { version: string; dialect: string; entries: Entry[] };

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));
const MARKER = /^(<{7}|\|{7}|={7}|>{7})( |$)/;

/** A file `git merge-file` left with conflicts, as each side had it; null without conflicts. */
export function conflictSides(text: string): [ours: string, theirs: string] | null {
  if (!text.split("\n").some((line) => MARKER.test(line.replace(/\r$/, "")))) return null;
  const ours: string[] = [];
  const theirs: string[] = [];
  let state: "both" | "ours" | "base" | "theirs" = "both";
  for (const line of text.split("\n")) {
    const marker = MARKER.exec(line.replace(/\r$/, ""))?.[1]?.[0];
    if (marker === "<" && state === "both") state = "ours";
    else if (marker === "|" && state === "ours") state = "base"; // diff3 style
    else if (marker === "=" && (state === "ours" || state === "base")) state = "theirs";
    else if (marker === ">" && state === "theirs") state = "both";
    else {
      if (state === "both" || state === "ours") ours.push(line);
      if (state === "both" || state === "theirs") theirs.push(line);
    }
  }
  if (state !== "both") throw new Error("A conflict in the file has no end marker: fix it by hand.");
  return [ours.join("\n"), theirs.join("\n")];
}

const snapshotName = (idx: number) => `${String(idx).padStart(4, "0")}_snapshot.json`;
const snapshots = (meta: string) => readdirSync(meta).filter((name) => !name.startsWith("_")).sort();

/** Snapshots that point to the same parent: drizzle-kit refuses to generate with any. */
function sharedParents(meta: string) {
  const children = new Map<string, string[]>();
  for (const name of snapshots(meta)) {
    const { prevId } = JSON.parse(readFileSync(join(meta, name), "utf8")) as { prevId: string };
    children.set(prevId, [...(children.get(prevId) ?? []), name]);
  }
  return [...children.values()].filter((names) => names.length > 1);
}

/** Returns what it did, one line each; empty when drizzle/meta needed nothing. */
export async function mergeMigrations(schema: Record<string, unknown>, folder = MIGRATIONS) {
  const meta = join(folder, "meta");
  const done: string[] = [];

  const journalText = readFileSync(join(meta, "_journal.json"), "utf8");
  const sides = conflictSides(journalText);
  let journal: Journal;
  if (sides) {
    const [ours, theirs] = sides.map((side) => JSON.parse(side) as Journal);
    const mine = new Set(ours.entries.map((entry) => entry.tag));
    const added = theirs.entries.filter((entry) => !mine.has(entry.tag));
    journal = { ...ours, entries: [...ours.entries, ...added] };
    const theirsNew = added.map((entry) => entry.tag).join(", ") || "(none new)";
    done.push(`meta/_journal.json: your ${ours.entries.length} entries, then fstack's ${theirsNew}`);
  } else {
    journal = JSON.parse(journalText) as Journal;
  }
  const renumbered = journal.entries.filter((entry, idx) => entry.idx !== idx).map((entry) => entry.tag);
  journal.entries = journal.entries.map((entry, idx) => ({ ...entry, idx }));
  if (renumbered.length && !sides) done.push(`meta/_journal.json: renumbered ${renumbered.join(", ")}`);
  const missing = journal.entries.filter((entry) => !existsSync(join(folder, `${entry.tag}.sql`)));
  if (missing.length) {
    throw new Error(`The journal lists ${missing.map((entry) => entry.tag).join(", ")}, but drizzle/ has no such .sql file.`);
  }

  // A snapshot both sides added under the same number: the project's stays.
  for (const name of snapshots(meta)) {
    const both = conflictSides(readFileSync(join(meta, name), "utf8"));
    if (!both) continue;
    writeFileSync(join(meta, name), both[0]);
    done.push(`meta/${name}: kept yours`);
  }

  // drizzle-kit diffs the next revision against the snapshot whose file name sorts last: the
  // last entry's, which a journal merged by hand may lack.
  const last = snapshotName(journal.entries.length - 1);
  if (!done.length && !sharedParents(meta).length && existsSync(join(meta, last))) return done;

  const before = snapshots(meta).filter((name) => name < last);
  const after = snapshots(meta).filter((name) => name > last);
  if (after.length) throw new Error(`meta/ has ${after.join(", ")} after ${last}: put them in order by hand.`);
  const prevId = before.length
    ? (JSON.parse(readFileSync(join(meta, before.at(-1)!), "utf8")) as { id: string }).id
    : "00000000-0000-0000-0000-000000000000";
  const current = await generateMySQLDrizzleJson(schema);
  const snapshot = {
    version: current.version, dialect: current.dialect, id: randomUUID(), prevId,
    tables: current.tables, views: current.views, _meta: { schemas: {}, tables: {}, columns: {} }, internal: current.internal,
  };
  writeFileSync(join(meta, last), JSON.stringify(snapshot, null, 2));
  done.push(`meta/${last}: schema.ts as it is now, after ${before.at(-1) ?? "nothing"}`);
  writeFileSync(join(meta, "_journal.json"), JSON.stringify(journal, null, 2));

  const still = sharedParents(meta);
  if (still.length) {
    throw new Error(`These snapshots still share a parent: ${still.map((names) => names.join(" + ")).join("; ")}. ` +
      "Delete the one that isn't yours, then run this again.");
  }
  return done;
}

if (import.meta.main) {
  const schema = await import("../schema");
  const done = await mergeMigrations(schema);
  if (!done.length) {
    console.log("drizzle/meta is in order: nothing to merge.");
  } else {
    for (const line of done) console.log("  " + line);
    console.log("Next: `make revision` should report no schema changes; then `make migrate`.");
  }
}
