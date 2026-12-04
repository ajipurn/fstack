# Fstack Starter

A Bun and Hono API with a React dashboard. Sign in with a workspace access key, run the included **Summarize** prompt, and inspect model requests and usage in MySQL.

## Start locally

Requires Bun, Node.js for the frontend tooling, and MySQL 8.4. The Compose service below is for local development.

1. Run `bun install` if dependencies haven't been installed. fstack generates `backend/.env` and `APP_ACCESS_KEY` when it creates the project.
2. Start MySQL with `docker compose up -d --wait mysql`. Use the same exported `DB_ROOT_PASSWORD` you used when scaffolding, or `root` if you accepted the default. To use an existing MySQL instance, create the database, set `APP_DATABASE_URL` to its `mysql://` URL, and skip Compose.
3. Run `bun run db:migrate`.
4. Set the model ID in `APP_LLM_MODEL` and the provider key in `APP_LLM_API_KEY` in `backend/.env`. OpenAI is the default. For another OpenAI-compatible provider, set `APP_LLM_BASE_URL` to its API base URL. The backend appends `/chat/completions`. For Microsoft Foundry, use `https://<resource>.openai.azure.com/openai/v1`, the resource key, and the deployment name as the model ID (GPT, DeepSeek, Grok and other models on its OpenAI v1 endpoint; Claude on Foundry uses a different API).
5. Run `bun run dev`. Open `http://127.0.0.1:5710` and sign in with `APP_ACCESS_KEY`. Open **Run**, enter text, and run the prompt. **Usage** and **Overview** show the recorded request.

The development OpenAPI document is at `/api/openapi.json`. Scripts can authenticate with `Authorization: Bearer <APP_ACCESS_KEY>`. Browser sessions use a revocable HTTP-only cookie and require an `X-CSRF-Token` on writes. To serve the dashboard behind a reverse proxy, keep the UI and API on the same origin and set `APP_ALLOWED_ORIGINS` to that origin. Set `APP_ENVIRONMENT=production` when serving over HTTPS to use secure session cookies and disable the OpenAPI route.

## Prompt and pricing

The prompt is defined in `backend/src/llm.ts`. Its Effect service uses a shared 90-second budget for provider requests and retry delays. It makes up to two additional attempts for explicitly identified provider rate limits (HTTP 429) or overload (HTTP 503). The delay uses exponential backoff with jitter and honors `Retry-After` when there is enough time left. Timeout, transport failure, quota exhaustion and ambiguous provider errors end the run without an automatic retry.

Usage stores a metadata row for every attempt. A successful run returns all attempt IDs in order. If the client disconnects, any dispatched request can still finish and be recorded, while pending retries stop. Prompt text and output stay out of the call log.

To estimate cost, set `APP_LLM_INPUT_RATE` and `APP_LLM_OUTPUT_RATE` in USD per million tokens. Set `APP_LLM_CACHE_READ_RATE` to price cached input. A call with missing rates or missing provider usage is shown as **unpriced**.

## Checks and migrations

- `bun run check` type-checks the backend and tests and builds the dashboard.
- Set `TEST_DATABASE_URL` to run the MySQL integration test as part of `bun run check`. Use a development server with permission to create a temporary database. The test uses a mock model provider.
- Edit `backend/src/schema.ts`, then run `bun run db:generate` to create a migration. Review it before applying with `bun run db:migrate`.
