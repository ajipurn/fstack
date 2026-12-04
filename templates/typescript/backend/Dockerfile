# syntax=docker/dockerfile:1
# Build from the project root, where the workspace lockfile is: docker build -f backend/Dockerfile .
FROM oven/bun:1 AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN bun install --frozen-lockfile --production --filter ./backend

FROM oven/bun:1-slim
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/backend/node_modules backend/node_modules
COPY package.json ./
COPY backend backend
WORKDIR /app/backend
ENV APP_ENVIRONMENT=production APP_HOST=0.0.0.0 APP_PORT=8000
USER bun
EXPOSE 8000
# Run migrations as a release step (`bun src/migrate.ts`, or `bun run seed --skip-prices`).
# The worker uses the same image: `bun src/worker.ts`.
CMD ["bun", "src/index.ts"]
