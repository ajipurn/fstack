# Shortcuts for macOS and Linux: `make dev` runs `bun run dev`. On Windows, run the bun
# commands directly (`bun run seed`). `make` alone lists the tasks. Name a migration with
# `make revision m=add_widgets`.
TASKS := help setup db-up db-down migrate revision seed key prices api web worker dev test lint check build
.PHONY: $(TASKS)
.DEFAULT_GOAL := help

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-9s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## install dependencies
	bun install

db-up: ## start MySQL with Docker Compose, unless one already listens on 127.0.0.1:3306
	@if nc -z 127.0.0.1 3306 2>/dev/null; then \
		echo "MySQL already listens on 127.0.0.1:3306: using it (make seed creates the database)."; \
	else \
		docker compose up -d --wait mysql; \
	fi

db-down: ## stop the Compose MySQL (its data stays in the volume)
	docker compose down

migrate: ## create the database if it's missing, then apply the migrations
	bun run db:migrate

revision: ## generate a migration from backend/src/schema.ts
	bun run db:generate $(if $(m),--name "$(m)")

seed: ## migrate, prompts/*.md, the APP_BOOTSTRAP_* provider, models.dev prices
	bun run seed

key: ## print a fresh access key (paste into APP_ACCESS_KEY, then restart the API)
	@bun run --silent key

prices: ## refresh model prices from models.dev
	bun run prices

api: ## the API on :8710, reloading on change
	bun run api

web: ## the dashboard on :5710 (proxies /api)
	bun run web

worker: ## background job worker (run it as its own process)
	bun run worker

dev: ## API and dashboard together, reloading on change
	bun run dev

test: ## backend and frontend tests
	bun run test

lint: ## type-check the backend, oxlint the frontend
	bun run lint

check: ## everything CI runs: lint, test, build
	bun run check

build: ## production frontend bundle
	bun run build
