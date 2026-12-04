# Shortcuts for macOS and Linux: `make dev` runs `bun run dev`. On Windows, run the bun
# commands directly. `make` alone lists the tasks.
.PHONY: help setup db-up db-down migrate revision dev check
.DEFAULT_GOAL := help

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-9s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## install dependencies
	bun install

db-up: ## start MySQL with Docker Compose, unless one already listens on 127.0.0.1:3306
	@if nc -z 127.0.0.1 3306 2>/dev/null; then \
		echo "MySQL already listens on 127.0.0.1:3306: using it (make migrate creates the database)."; \
	else \
		docker compose up -d --wait mysql; \
	fi

db-down: ## stop the Compose MySQL (its data stays in the volume)
	docker compose down

migrate: ## create the database if it's missing, then apply the migrations
	bun run db:migrate

revision: ## generate a migration from backend/src/schema.ts
	bun run db:generate

dev: ## API and dashboard, reloading on change
	bun run dev

check: ## type-check, test and build
	bun run check
