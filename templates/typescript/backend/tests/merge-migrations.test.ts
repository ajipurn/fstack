// `bun run db:merge` after `fstack update` brought 0002_table_names into a project with a migration
// of its own: the conflicts `git merge-file` leaves in drizzle/meta are resolved the way
// drizzle-kit and src/migrate.ts need them.
import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { char, foreignKey, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { conflictSides, mergeMigrations } from "../src/cli/merge-migrations";
import * as schema from "../src/schema";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

// The project's own table, added after 0.6.0 and still named the way it was told then.
const mergeProbe = mysqlTable("fstack_ts_merge_probe", {
  id: char("id", { length: 36 }).primaryKey(),
  prompt_key: varchar("prompt_key", { length: 80 }).notNull(),
}, (table) => [foreignKey({ name: "fstack_ts_merge_probe_prompt", columns: [table.prompt_key], foreignColumns: [schema.prompts.key] })]);

const read = (path: string) => readFileSync(path, "utf8");

/** `git merge-file -p ours base theirs`, as `fstack update` runs it. */
function mergeFile(ours: string, base: string, theirs: string) {
  const dir = mkdtempSync(join(tmpdir(), "fstack-merge-"));
  folders.push(dir);
  const paths = Object.entries({ ours, base, theirs }).map(([name, text]) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  });
  const run = Bun.spawnSync(["git", "merge-file", "-p", "-L", "project", "-L", "fstack 0.6.0", "-L", "fstack", ...paths]);
  return run.stdout.toString();
}

test("conflictSides gives back each side", () => {
  const text = "a\n<<<<<<< project\nmine\n||||||| base\nold\n=======\nyours\n>>>>>>> fstack\nz\n";
  expect(conflictSides(text)).toEqual(["a\nmine\nz\n", "a\nyours\nz\n"]);
  expect(conflictSides("no conflict\n")).toBeNull();
});

test.skipIf(!Bun.which("git"))("fstack's new migrations go after the project's own", async () => {
  // fstack's migrations only, whatever a project added since.
  const folder = mkdtempSync(join(tmpdir(), "fstack-drizzle-"));
  folders.push(folder);
  const meta = join(folder, "meta");
  mkdirSync(meta);
  for (const file of ["0000_initial.sql", "0001_configure_prompts_jobs.sql", "0002_table_names.sql", "meta/0000_snapshot.json", "meta/0001_snapshot.json"]) {
    copyFileSync(join(MIGRATIONS, file), join(folder, file));
  }
  const journal = JSON.parse(read(join(MIGRATIONS, "meta", "_journal.json"))) as { entries: { tag: string; when: number }[] };
  const [initial, configure, rename] = ["0000_initial", "0001_configure_prompts_jobs", "0002_table_names"]
    .map((tag) => journal.entries.find((entry) => entry.tag === tag)!);
  const previous = JSON.parse(read(join(meta, "0001_snapshot.json"))) as { id: string };
  const snapshotAfter = () => JSON.stringify({ ...previous, id: randomUUID(), prevId: previous.id }, null, 2);

  // fstack 0.6.0; the template now (0002_table_names); the project's 0002_widgets, made from
  // 0.6.0 by `make revision` after the template's 0002 was written.
  const base = JSON.stringify({ ...journal, entries: [initial, configure] }, null, 2);
  const template = { journal: JSON.stringify({ ...journal, entries: [initial, configure, rename] }, null, 2), snapshot: snapshotAfter() };
  const own = { idx: 2, version: "5", when: rename.when + 60_000, tag: "0002_widgets", breakpoints: true };
  const ours = JSON.stringify({ ...journal, entries: [initial, configure, own] }, null, 2);
  const ownSnapshot = snapshotAfter();
  writeFileSync(join(folder, "0002_widgets.sql"), "CREATE TABLE `fstack_ts_merge_probe` (`id` char(36) NOT NULL);");

  // What the update leaves: both files with conflict markers.
  writeFileSync(join(meta, "_journal.json"), mergeFile(ours, base, template.journal));
  writeFileSync(join(meta, "0002_snapshot.json"), mergeFile(ownSnapshot, "", template.snapshot));
  expect(read(join(meta, "_journal.json"))).toContain("<<<<<<< project");
  expect(read(join(meta, "0002_snapshot.json"))).toContain("<<<<<<< project");

  const done = await mergeMigrations({ ...schema, mergeProbe }, folder);
  expect(done.length).toBeGreaterThan(0);
  const merged = JSON.parse(read(join(meta, "_journal.json"))) as { entries: { idx: number; tag: string; when: number }[] };
  expect(merged.entries.map((entry) => [entry.idx, entry.tag])).toEqual([
    [0, "0000_initial"], [1, "0001_configure_prompts_jobs"], [2, "0002_widgets"], [3, "0002_table_names"],
  ]);
  expect(merged.entries[3].when).toBe(rename.when); // databases know it by this
  expect(read(join(meta, "0002_snapshot.json"))).toBe(ownSnapshot);
  const latest = JSON.parse(read(join(meta, "0003_snapshot.json"))) as {
    prevId: string; tables: Record<string, { foreignKeys: Record<string, { tableTo: string }> }>;
  };
  expect(latest.prevId).toBe(JSON.parse(ownSnapshot).id);
  expect(Object.keys(latest.tables)).toContain("sys_sessions");
  expect(latest.tables.fstack_ts_merge_probe.foreignKeys.fstack_ts_merge_probe_prompt.tableTo).toBe("master_prompts");
  for (const name of readdirSync(meta)) expect(read(join(meta, name))).not.toContain("<<<<<<<");
  expect(await mergeMigrations({ ...schema, mergeProbe }, folder)).toEqual([]); // nothing left
});
