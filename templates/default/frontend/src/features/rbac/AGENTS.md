# Members and roles: dashboard

Configure → Members and Configure → Roles. The dashboard's rules are in `../../../AGENTS.md`,
and the API's in `backend/app/features/rbac/AGENTS.md`.

- `module.ts` adds both pages under Configure, after the core's, and what opens them
  (`roles.manage`): a role without it sees neither.
- Its keys and endpoints are its own (`hooks.ts`): `/members`, `/members/{id}` (and its
  `/key`), `/roles`, `/roles/{id}` and `/roles/permissions`, the registry the checklist
  offers. Every change refetches the session too: the member signed in may be the one that
  changed, or be signed out by it.
- Both pages are tables the browser holds whole (`useLocalTable`), each row with a menu
  (`menuColumn` in `rowMenu.tsx`). A member's key, new or newly issued, shows once in a
  dialog with a `CopyButton`; New key asks first, and the signed-in member can't give
  themselves one (it would sign them out before they saw it).
- Add member starts on Viewer when there is one. A role's checklist is the registry's
  permissions by area, in its order (`byArea`), with a warning under `roles.manage`. A role
  that members hold can't be deleted: its menu says why.
