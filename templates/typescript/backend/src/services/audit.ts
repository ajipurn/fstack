import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { stamp, type Executor } from "../db";
import { auditEvents } from "../schema";

/** Who did it: the dashboard session, the API key, or nobody (seed and other system work). */
export type ActorId = "dashboard" | "api" | null;

/** Dotted action names: prompt.published, provider.tested, setting.updated… */
export async function record(
  db: Executor,
  actor: ActorId,
  entityId: string,
  action: string,
  detail: Record<string, unknown> = {},
) {
  await db.insert(auditEvents).values({
    id: randomUUID(), actor, entity_id: entityId, action, detail, created_at: stamp(),
  });
}

export function recent(db: Executor, entityId?: string, limit = 50) {
  return db.select().from(auditEvents)
    .where(entityId ? eq(auditEvents.entity_id, entityId) : undefined)
    .orderBy(desc(auditEvents.created_at)).limit(limit);
}
