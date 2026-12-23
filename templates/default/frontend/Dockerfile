# syntax=docker/dockerfile:1
FROM oven/bun:1 AS build
WORKDIR /web
COPY package.json bun.lock* pnpm-lock.yaml* ./
RUN if [ -f pnpm-lock.yaml ]; then npm i -g pnpm && pnpm install --frozen-lockfile; else bun install --frozen-lockfile; fi
COPY . .
RUN bun run build

FROM nginx:stable-alpine
# Where nginx sends /api: a scheme and a host, no path and no `/` at the end. The container
# `api` on the same Docker network, or an API elsewhere (`-e API_URL=https://api.example.com`),
# which lists the dashboard's address in its APP_ALLOWED_ORIGINS. nginx's entrypoint writes it
# into the config, with the container's own name servers.
ENV API_URL=http://api:8000 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    NGINX_ENVSUBST_FILTER='^(API_URL|NGINX_LOCAL_RESOLVERS)$'
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
