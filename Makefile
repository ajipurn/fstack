# fstack's own tasks. To run the default template from this checkout, run it in place:
# uv run templates/default/tasks.py dev (CONTRIBUTING.md says how to set it up).

ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
FSTACK := uv run --quiet --project $(ROOT) fstack

.PHONY: help templates test
.DEFAULT_GOAL := help

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-11s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

templates: ## the templates this checkout has (and which have uncommitted changes)
	@$(FSTACK) doctor

test: ## fstack's own tests
	cd "$(ROOT)" && uv run pytest -q
