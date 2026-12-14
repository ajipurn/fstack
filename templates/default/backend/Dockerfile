# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS build
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-install-project
COPY . .

FROM python:3.13-slim-bookworm
WORKDIR /app
RUN useradd --create-home app
COPY --from=build --chown=app:app /app /app
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1 APP_ENVIRONMENT=production
# The login throttle counts failures per client address, which uvicorn takes from
# X-Forwarded-For only when the connection comes from a proxy it trusts. The frontend's
# nginx (it sets the header to the address it sees) reaches the API over a Docker bridge
# network, and Docker's default pools give those 172.17-31.x.x and 192.168.x.x. Another
# proxy, or nginx on another network (Swarm, Kubernetes, Podman: 10.x.x.x, or your own
# Docker address pools), needs its address or subnet here (`-e FORWARDED_ALLOW_IPS=...`),
# or every client's failed sign-ins count against that proxy's one address. Never publish
# port 8000: a client that reaches it from a trusted address could name its own.
ENV FORWARDED_ALLOW_IPS="172.16.0.0/12,192.168.0.0/16"
# Uploaded and generated files (images, audio) when APP_S3_BUCKET isn't set: mount a
# volume here, shared by the API and the worker, or they go with the container.
ENV APP_DATA_DIR=/data
RUN mkdir -p /data && chown app:app /data
VOLUME /data
USER app
EXPOSE 8000
# Run migrations as a release step (`python -m app.cli.seed --skip-prices` or alembic upgrade heads).
# The worker uses the same image: `python -m app.workers.worker`.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
