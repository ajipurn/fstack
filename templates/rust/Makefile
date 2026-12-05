# Shortcuts for macOS and Linux: `make dev` runs `bun run dev`. On Windows, run the bun
# commands directly. `make` alone lists the tasks.
.PHONY: help setup db-up db-down migrate dev check build
.DEFAULT_GOAL := help

# Compose creates its MySQL with root's password from DB_ROOT_PASSWORD: the one exported,
# else the one `fstack new` put in backend/.env's APP_DATABASE_URL. Never a default.
root_password := bun -e 'let password = ""; \
	try { \
		const line = require("fs").readFileSync("backend/.env", "utf8").split(/\r?\n/).findLast((l) => l.startsWith("APP_DATABASE_URL=")); \
		const url = new URL(line.slice(17).trim().replace(/^["\x27]+|["\x27]+$$/g, "")); \
		if (decodeURIComponent(url.username) === "root") password = decodeURIComponent(url.password); \
	} catch {} \
	if (!password) { \
		console.error("DB_ROOT_PASSWORD is not set and APP_DATABASE_URL in backend/.env has no password for root: put the MySQL root password there (after root:) or export DB_ROOT_PASSWORD, then run this again"); \
		process.exit(1); \
	} \
	process.stdout.write(password);'
compose = if [ -z "$$DB_ROOT_PASSWORD" ]; then DB_ROOT_PASSWORD=$$($(root_password)) || exit 1; export DB_ROOT_PASSWORD; fi; docker compose

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-9s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## install dependencies
	bun install
	cargo fetch --manifest-path backend/Cargo.toml

db-up: ## start MySQL with Docker Compose, unless one already listens on 127.0.0.1:3306
	@if nc -z 127.0.0.1 3306 2>/dev/null; then \
		echo "MySQL already listens on 127.0.0.1:3306: using it (make migrate creates the database)."; \
	else \
		$(compose) up -d --wait mysql; \
	fi

db-down: ## stop the Compose MySQL (its data stays in the volume)
	@$(compose) down

migrate: ## create the database if it's missing, then apply the migrations
	bun run db:migrate

dev: ## API and dashboard (restart after changing Rust code or backend/.env)
	bun run dev

check: ## rustfmt, clippy and tests for the API; check, test and build the dashboard
	bun run check

build: ## release build of the API and the dashboard
	bun run build
