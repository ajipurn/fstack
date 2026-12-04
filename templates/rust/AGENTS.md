# Fstack Starter conventions

- The Makefile only wraps the `package.json` scripts (`make dev` runs `bun run dev`): add a task there first, then its `make` target.
- `bun run dev` from the root starts the API (`cargo run`) and the dashboard (Vite). `bun run check` runs rustfmt, clippy and the Rust tests, then oxlint, the frontend type check and tests, and the build. Set `TEST_DATABASE_URL` to include the MySQL integration test (`backend/tests/flow.rs`).
- Backend: Axum handlers in `backend/src/routes.rs`, errors as `ApiError` (`{ "detail": … }`), JSON bodies through `Body<T>`. SQLx with runtime queries (`sqlx::query_as` and `FromRow`), no compile-time checked macros, so building never needs a database.
- Schema changes are new files in `backend/migrations/`. Keep table names prefixed with `fstack_rs_` and times in UTC (`DATETIME(3)`, `chrono::DateTime<Utc>`).
- The agent loop (`backend/src/agent.rs`) must stay deterministic across replays: do every model call, database read or side effect inside `journal.step(…)`, give each step a unique name, and branch only on recorded results. Tools live in `backend/src/tools.rs`; tools that change something need approval and must be safe to run twice.
- Keep model calls out of database transactions. Record one `fstack_rs_llm_calls` row per provider request, and never log prompts, outputs or keys.
- Workspace-wide preferences (the navigation layout today) are rows in `fstack_rs_settings` with a default in `load_settings` (`backend/src/routes.rs`); the dashboard reads them with `useSettings()` and Configure → Layout edits them.
- Frontend: React 19 + Vite as a static SPA, the same kit as the other fstack templates. API types in `frontend/src/lib/types.ts` mirror the Rust structs.
- Server state lives in TanStack Query (`frontend/src/lib/hooks.ts` owns keys, endpoints and polling). No global stores.
- UI primitives come from `frontend/src/ui` (react-aria-components, OverlayScrollbars, torph, notch-toast). Pages in `frontend/src/features` compose them; don't restyle primitives inside features. Buttons take `onPress` and `isDisabled`; a Menu or Tooltip trigger must be a ui `Button`/`PlainButton` (or `Focusable`). Inside `<Field label>` an Input, Textarea or Select is labelled automatically, no ids.
- Interactive states are react-aria data attributes (`data-hovered`, `data-pressed`, `data-focus-visible`, `data-selected`, `data-disabled`); popovers, dialogs and tooltips animate from `data-entering` / to `data-exiting`. Style those, not `:hover`/`:focus`.
- Styling: tokens in `styles/tokens.css`, kit classes in `styles/kit.css`, Tailwind utilities for layout. Neutral surfaces, one accent, hairline rings. Motion is 120–280 ms with `--ease-out` and respects `prefers-reduced-motion`.
- Sizes come from one scale (`styles/tokens.css`): xs 24 / sm 28 / md 32 / lg 36 px. Page-header actions are md; panel heads, section heads and toolbars sm. Text is 13px body, 12px secondary, 20px page titles.
- The app's name lives in `frontend/src/app/brand.ts`. The logo (`BrandMark`) and the favicon (`vite.config.ts`) are drawn from `APP_NAME` and the accent: never hard-code either.
- Commits follow Conventional Commits.
