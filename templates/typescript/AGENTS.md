# Fstack Starter conventions

- Run `bun run dev` from the root for Hono and Vite. `bun run check` type-checks and tests both workspaces and builds the frontend.
- Define HTTP request and response contracts with Zod in `backend/src/contracts.ts`. The React app uses type-only imports from those contracts and keeps server state in TanStack Query.
- Use Drizzle migrations for schema changes. Keep timestamps in UTC and database tables prefixed with `fstack_ts_`.
- Keep model calls outside database transactions. Persist one metadata row per provider request, and avoid logging model payloads or credentials.
- Use the UI primitives and tokens in `frontend/src/ui` and `frontend/src/styles`.
- Commits follow Conventional Commits.
