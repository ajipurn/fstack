import { keys, queryClient } from "../lib/query";
import type { Permission, Session } from "../lib/types";

// The API's registry: backend app/core/permissions.py, then each feature's
// app/features/<f>/permissions.py in feature order, as their StrEnums name them.
const REGISTRY = import.meta.glob<string>(["../../../backend/app/core/permissions.py", "../../../backend/app/features/*/permissions.py"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Whether the project has the API too, so its registry: one with its frontend alone doesn't.
 *  Told by another file of the API's, so a registry that moved fails the tests that read it. */
export const HAS_REGISTRY = Object.keys(import.meta.glob("../../../backend/pyproject.toml")).length > 0;

const DASHBOARD = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../components/pui/**"], {
  query: "?raw",
  import: "default",
});

const registered = () =>
  Object.keys(REGISTRY)
    .sort() // core/ comes before features/, and the features go by name
    .flatMap((path) => [...REGISTRY[path].matchAll(/^\s+[A-Z_]+ = "([a-z_]+\.[a-z_]+)"$/gm)].map((match) => match[1]));

/** What the dashboard's code names like a permission: all that its pages can ask a key for. */
async function named(): Promise<Permission[]> {
  const sources = await Promise.all(Object.values(DASHBOARD).map((load) => load()));
  return [...new Set(sources.flatMap((source) => [...source.matchAll(/"([a-z_]+\.[a-z_]+)"/g)].map((match) => match[1])))].sort();
}

/** Every permission the API's registry lists, in its order, as the owner's key holds them;
 *  without the registry, every one the dashboard asks for. */
export const EVERY_PERMISSION: Permission[] = HAS_REGISTRY ? registered() : await named();

/** Signs the shared query client in, as the owner's key or as a member whose role holds
 *  `permissions`: a page rendered alone, outside Root's gate, has no session, and `useCan`
 *  is false. */
export function signIn(permissions: Permission[] = EVERY_PERMISSION, role: Session["role"] = null, member: Session["member"] = null) {
  queryClient.setQueryData<Session>(keys.session, { via: "dashboard", csrf_token: "", member, role, permissions });
}
