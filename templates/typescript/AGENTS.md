# Fstack Starter conventions

- Run `bun run dev` (or `make dev`) from the root for Hono and Vite. `bun run check` (`make check`) type-checks and tests both workspaces and builds the frontend. The Makefile only wraps the `package.json` scripts: add a task there first, then its `make` target.
- Define HTTP request and response contracts with Zod in `backend/src/contracts.ts`. The React app uses type-only imports from those contracts and keeps server state in TanStack Query.
- Use Drizzle migrations for schema changes. Keep timestamps in UTC and database tables prefixed with `fstack_ts_`.
- Keep model calls outside database transactions. Persist one metadata row per provider request, and avoid logging model payloads or credentials.
- Use the UI primitives and tokens in `frontend/src/ui` and `frontend/src/styles`.
- Commits follow Conventional Commits.
