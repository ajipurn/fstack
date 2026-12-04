# syntax=docker/dockerfile:1
# Build from the project root: docker build -f frontend/Dockerfile .
# The dashboard type-checks against backend/src/contracts.ts, so it needs the whole workspace.
FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run --cwd frontend build

FROM nginx:stable-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
