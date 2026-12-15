# Members and roles

**Configure → Members** adds people by name, each with one role, and they are members at
once. No two members share a name, whatever its case. Each person gets their own key, shown
once: copy it then and hand it over. They sign in with the key alone, and scripts send it as
a Bearer key, as they do the owner's. The list shows when each last signed in. A new role
applies on the member's next request. New key, or removing a member, signs out the sessions
their old key opened.

**Configure → Roles** ticks what each role may do. Every database starts with three: Admin
may do everything. Editor may do everything but manage providers, models, settings, jobs,
members and roles, or clear usage history. Viewer may only look at prompts, usage, jobs and
providers, and at what a feature lets a role view. Edit them, delete them, or add your own;
a role that members still hold can't be deleted. A permission change applies on its members'
next request. A member whose role can manage members and roles can change anyone's role,
their own too: treat their key as the owner's.

From code, `GET /api/members` lists the members, `POST /api/members` adds people by name
with a role and answers each one's key this once, `PUT /api/members/{id}` changes a member's
role or name, `DELETE` removes them, and `POST /api/members/{id}/key` gives them a new key.
`/api/roles` lists, adds (`POST`), changes (`PUT /api/roles/{id}`) and deletes roles, and
`GET /api/roles/permissions` lists what a role can hold, with the area and title the
checklist shows.

Roles: `roles.manage` manages members and roles. Admin holds it.

Members and roles is a feature: its code is in `backend/app/features/rbac/` and
`frontend/src/features/rbac/`, its tables come from revision 0017
(`backend/alembic/versions/rbac/`), and its tests are in `backend/tests/rbac/`. Without it,
the owner's key is the only key.
