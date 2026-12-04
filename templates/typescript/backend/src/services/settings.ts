// Workspace settings: preferences the dashboard sets for everyone (Configure → Layout).
//
// Each key has a default here; a key without a row reads as its default, so a new setting
// needs no migration. Values are JSON in `fstack_ts_settings`.
import { stamp, type Executor } from "../db";
import type { SettingsUpdate, WorkspaceSettings } from "../contracts";
import { settings } from "../schema";
import { record, type ActorId } from "./audit";

export const DEFAULTS: WorkspaceSettings = {
  nav_position: "top", // "top": a header with tabs; "side": a sidebar on the left
};

export async function getSettings(db: Executor): Promise<WorkspaceSettings> {
  const rows = await db.select({ key: settings.key, value: settings.value }).from(settings);
  const stored = Object.fromEntries(rows.filter((row) => row.key in DEFAULTS && row.value != null).map((row) => [row.key, row.value]));
  return { ...DEFAULTS, ...stored } as WorkspaceSettings;
}

/** Save the fields `body` sets; the rest keep their values. A no-op writes nothing. */
export async function updateSettings(db: Executor, actor: ActorId, body: SettingsUpdate) {
  const current = await getSettings(db);
  for (const [key, value] of Object.entries(body) as [keyof WorkspaceSettings, unknown][]) {
    if (value == null || current[key] === value) continue;
    const now = stamp();
    await db.insert(settings).values({ key, value, updated_at: now, updated_by: actor })
      .onDuplicateKeyUpdate({ set: { value, updated_at: now, updated_by: actor } });
    await record(db, actor, `setting:${key}`, "setting.updated", { from: current[key], to: value });
  }
  return getSettings(db);
}
