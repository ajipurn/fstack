import { keys, queryClient } from "../lib/query";
import type { Permission, Session } from "../lib/types";

// The API's registry: backend app/core/permissions.py, then each feature's
// app/features/<f>/permissions.py in feature order, as their StrEnums name them.
const REGISTRY = import.meta.glob<string>(["../../../backend/app/core/permissions.py", "../../../backend/app/features/*/permissions.py"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Every permission the API's registry lists, in its order, as the owner's key holds them. */
export const EVERY_PERMISSION: Permission[] = Object.keys(REGISTRY)
  .sort() // core/ comes before features/, and the features go by name
  .flatMap((path) => [...REGISTRY[path].matchAll(/^\s+[A-Z_]+ = "([a-z_]+\.[a-z_]+)"$/gm)].map((match) => match[1]));

/** Signs the shared query client in, as the owner's key or as a member whose role holds
 *  `permissions`: a page rendered alone, outside Root's gate, has no session, and `useCan`
 *  is false. */
export function signIn(permissions: Permission[] = EVERY_PERMISSION, role: Session["role"] = null, member: Session["member"] = null) {
  queryClient.setQueryData<Session>(keys.session, { via: "dashboard", csrf_token: "", member, role, permissions });
}
