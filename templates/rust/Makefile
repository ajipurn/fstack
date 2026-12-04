# Shortcuts for macOS and Linux: `make dev` runs `bun run dev`. On Windows, run the bun
# commands directly. `make` alone lists the tasks.
.PHONY: help setup db-up db-down migrate dev check build
.DEFAULT_GOAL := help

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-9s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## install dependencies
	bun install
	cargo fetch --manifest-path backend/Cargo.toml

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

dev: ## API and dashboard (restart after changing Rust code or backend/.env)
	bun run dev

check: ## rustfmt, clippy and tests for the API; check, test and build the dashboard
	bun run check

build: ## release build of the API and the dashboard
	bun run build
