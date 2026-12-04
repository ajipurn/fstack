# Fstack Starter conventions

- The Makefile only wraps the `package.json` scripts (`make dev` runs `bun run dev`): add a task there first, then its `make` target.
- `bun run dev` from the root starts the API (`cargo run`) and the dashboard (Vite). `bun run check` runs rustfmt, clippy and the Rust tests, then svelte-check, the frontend tests and the build. Set `TEST_DATABASE_URL` to include the MySQL integration test (`backend/tests/flow.rs`).
- Backend: Axum handlers in `backend/src/routes.rs`, errors as `ApiError` (`{ "detail": … }`), JSON bodies through `Body<T>`. SQLx with runtime queries (`sqlx::query_as` and `FromRow`), no compile-time checked macros, so building never needs a database.
- Schema changes are new files in `backend/migrations/`. Keep table names prefixed with `fstack_rs_` and times in UTC (`DATETIME(3)`, `chrono::DateTime<Utc>`).
- The agent loop (`backend/src/agent.rs`) must stay deterministic across replays: do every model call, database read or side effect inside `journal.step(…)`, give each step a unique name, and branch only on recorded results. Tools live in `backend/src/tools.rs`; tools that change something need approval and must be safe to run twice.
- Keep model calls out of database transactions. Record one `fstack_rs_llm_calls` row per provider request, and never log prompts, outputs or keys.
- Frontend: SvelteKit (Svelte 5 runes) as a static SPA. API types in `frontend/src/lib/types.ts` mirror the Rust structs; import shared code as `#lib/…` with its file extension. Style with the tokens in `frontend/src/lib/styles/tokens.css` and the classes in `frontend/src/app.css`.
- Commits follow Conventional Commits.
