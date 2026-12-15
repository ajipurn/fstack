import type { Permission } from "../../lib/types";

/** A permission as the roles checklist offers it (GET /api/roles/permissions). */
export type PermissionSpec = { permission: Permission; area: string; title: string };

/** A role: what its members may do. `members` counts them. */
export type Role = {
  id: string;
  name: string;
  permissions: Permission[];
  members: number;
  created_at: string;
  updated_at: string;
};

/** A person with a key of their own and one role; no two share a name, whatever its case.
 *  `last_seen_at` is their last sign-in, null until the first. The key itself is shown once. */
export type Member = {
  id: string;
  name: string;
  role_id: string;
  last_seen_at: string | null;
  key_created_at: string;
  created_at: string;
};

/** A key as it is issued, shown this once. */
export type IssuedKey = { id: string; name: string; key: string };
