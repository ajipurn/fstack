# Members and roles: backend

Members and roles give people keys of their own, each with a role that says what the key may
do. These are its own rules; the project's are in `../../../../AGENTS.md`, and the pages'
notes in `frontend/src/features/rbac/AGENTS.md`.

## Where it lives

- `routes.py`: `/api/members` and `/api/roles`, on one router with the prefix `/api`. Every
  route needs `roles.manage`.
- `members.py` and `roles.py`: what the routes do. `schemas.py`: the request bodies.
- `keys.py`: who a member's key is, for the core's sign-in, sessions and Bearer keys
  (`app/services/auth.py` reads it through `keyring()`: `holder`, `resume`, `signed_in`).
- `tables.py`: `sys_roles` and `sys_members`, made by revision 0017
  (`backend/alembic/versions/rbac/`) with Admin, Editor and Viewer, which adopts them in a
  database that has them. The core's revision 0014 gives `sys_sessions` and
  `sys_audit_events` their `member_id`.
- `permissions.py`: `RbacPermission.MANAGE`, `roles.manage`.
- Tests in `backend/tests/rbac/`. Nothing outside these folders and
  `frontend/src/features/rbac/` imports it.

## Rules

- A member is a name no other member has, whatever its case (`casefold`, in Python: SQLite's
  `lower()` knows only ASCII), and one role. Their key is made here, shown once, and stored
  as its hash (`security.digest`). The owner's key (`APP_ACCESS_KEY`) is no member and has no
  role: it may do everything, and nothing here changes it.
- A member's role and its permissions are read on every request (`keys.holder` for a Bearer
  key and at sign-in, `keys.resume` for a session), so a change applies to their next one.
  A session keeps the start of their key's hash (`fingerprint`): a new key ends what the old
  one opened, even a session written while the new key committed.
- Removing a member or issuing them a new key ends their sessions in the same transaction
  (`auth.end_sessions`). A Bearer call writes nothing: `last_seen_at` is the last sign-in
  (`keys.signed_in`).
- A role that members still hold can't be deleted (409). A stored permission the registry
  no longer lists is dropped as it is read (`permissions.parse`), so taking a feature out of
  the project takes its permissions from every role.
- A member whose role holds `roles.manage` can change anyone's role and every role, their
  own too: it is as good as the owner's key.
- Every change is an audit event (`member.*`, `role.*`), with the member who made it.
