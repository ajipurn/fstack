import { keys, queryClient } from "../lib/query";
import type { Permission, Session } from "../lib/types";

/** Every permission the API's registry lists (backend app/core/permissions.py), as the
 *  owner's key holds them. app/access.test.ts keeps the two lists the same. */
export const EVERY_PERMISSION: Permission[] = [
  "prompts.view",
  "prompts.edit",
  "prompts.run",
  "playground.use",
  "agents.view",
  "agents.edit",
  "agents.run",
  "audio.view",
  "audio.edit",
  "usage.view",
  "usage.manage",
  "jobs.view",
  "jobs.manage",
  "providers.view",
  "providers.manage",
  "models.manage",
  "settings.edit",
  "roles.manage",
];

/** Signs the shared query client in, as the owner's key or as a member whose role holds
 *  `permissions`: a page rendered alone, outside Root's gate, has no session, and `useCan`
 *  is false. */
export function signIn(permissions: Permission[] = EVERY_PERMISSION, role: Session["role"] = null, member: Session["member"] = null) {
  queryClient.setQueryData<Session>(keys.session, { via: "dashboard", csrf_token: "", member, role, permissions });
}
