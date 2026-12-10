# Try the default template from this checkout before it is released. The installed
# `fstack` only knows the released template; these tasks run the one in this checkout, so
# uncommitted template changes count too.
#
#   make try                     a project in $(TRY)/try-default, its database seeded
#   make try-dev                 run it (API and dashboard), after its address and access key
#   make try-update P=~/x        what `fstack update` would change in a project (APPLY=1 writes,
#                                then runs the project's setup if its dependencies changed)
#   make retry                   delete the trial project and its database, make them again
#
# `make try` sets the trial project up once. ACCENT=#hex and PM=pnpm pass on to `fstack new`;
# to change them, run `make retry` with the new values. TRY is the folder trial projects go
# in, NAME the project's name (its database is NAME with underscores: try_default).
# A trial project's access key is printed (it's a local trial) and copied with CLIP (pbcopy).

TRY ?= $(HOME)/fstack-try
NAME ?= try-default
DIR := $(TRY)/$(NAME)
ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
FSTACK := uv run --quiet --project $(ROOT) fstack
# A trial project's own make runs without this file's NAME, P… on its command line.
MAKEOVERRIDES :=
export DB_ROOT_PASSWORD

CLIP ?= pbcopy

NEED = @test -d "$(DIR)" || { echo "no $(DIR) yet: make try"; exit 1; }
# The trial project's dashboard and the access key it signs in with (backend/.env, .fstack.json).
SHOW_KEY = @key=$$(sed -n 's/^APP_ACCESS_KEY=//p' "$(DIR)/backend/.env" 2>/dev/null); \
  port=$$(sed -n 's/.*"web_port": *\([0-9][0-9]*\).*/\1/p' "$(DIR)/.fstack.json" 2>/dev/null); \
  echo ""; \
  echo "  dashboard   http://127.0.0.1:$${port:-?}"; \
  echo "  access key  $${key:-(none: see $(DIR)/backend/.env)}"; \
  $(if $(CLIP),if [ -n "$$key" ] && command -v $(firstword $(CLIP)) >/dev/null 2>&1; then \
    printf %s "$$key" | $(CLIP) && echo "              (copied to the clipboard)"; fi;) \
  echo ""

# Drops a trial project's database: as its backend/.env connects, or as root with
# $DB_ROOT_PASSWORD once the project is gone; only the database named after NAME.
define TRY_DROP_PY
import os, sys
from urllib.parse import unquote, urlsplit
import pymysql
env, want = sys.argv[1], sys.argv[2]
url = ""
if os.path.isfile(env):
    for line in open(env, encoding="utf-8"):
        if line.startswith("APP_DATABASE_URL="):
            url = line.split("=", 1)[1].strip().strip('"')
if url:
    p = urlsplit(url)
    host, port, user, password, name = p.hostname or "127.0.0.1", p.port or 3306, unquote(p.username or "root"), unquote(p.password or ""), p.path.lstrip("/")
else:
    host, port, user, name = "127.0.0.1", int(os.environ.get("DB_PORT") or 3306), "root", want
    password = os.environ.get("DB_ROOT_PASSWORD")
    if not password:
        sys.exit("can't drop " + want + ": no backend/.env to read and DB_ROOT_PASSWORD isn't set")
if name != want:
    sys.exit("not dropping " + repr(name) + ": the trial project's database is " + want)
try:
    db = pymysql.connect(host=host, port=port, user=user, password=password)
except pymysql.err.OperationalError as e:
    sys.exit("can't drop " + want + ": MySQL said " + str(e.args[-1]))
with db, db.cursor() as cur:
    if cur.execute("SHOW DATABASES LIKE %s", (name.replace("_", "\\_"),)):
        cur.execute("DROP DATABASE `" + name + "`")
        print("dropped the database " + name)
    else:
        print("no database " + name)
endef
export TRY_DROP_PY

.PHONY: help templates try try-dev try-key try-worker try-check try-clean try-drop retry try-update test
.NOTPARALLEL:
.DEFAULT_GOAL := help

help: ## list the tasks
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-11s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo ""
	@echo "  TRY=$(TRY)  NAME=$(NAME)"

templates: ## the templates this checkout has (and which have uncommitted changes)
	@$(FSTACK) doctor

try: ## make $(TRY)/$(NAME) from templates/default, then its database
	@case "$(NAME)" in ""|.|..|*/*) echo "NAME must be a plain folder name, not '$(NAME)'"; exit 1;; esac
	@if [ -e "$(DIR)" ]; then echo "$(DIR) exists: make try-dev runs it, make retry makes it again"; exit 1; fi
	@mkdir -p "$(TRY)"
	$(FSTACK) new $(NAME) --dir "$(DIR)" $(if $(ACCENT),--accent "$(ACCENT)") $(if $(PM),--pm $(PM))
	$(MAKE) -C "$(DIR)" db-up
	$(MAKE) -C "$(DIR)" seed
	@echo ""
	@echo "Ready: make try-dev"
	$(SHOW_KEY)

try-dev: ## run the trial project: API and dashboard (prints its address and access key)
	$(NEED)
	$(SHOW_KEY)
	$(MAKE) -C "$(DIR)" dev

try-key: ## the trial project's dashboard address and access key, copied to the clipboard
	$(NEED)
	$(SHOW_KEY)

try-worker: ## its background worker, in another terminal
	$(NEED)
	$(MAKE) -C "$(DIR)" worker

try-check: ## its checks: lint, tests, build
	$(NEED)
	$(MAKE) -C "$(DIR)" check

try-clean: ## delete the trial project's folder (make try-drop drops its database)
	@case "$(NAME)" in ""|.|..|*/*) echo "NAME must be a plain folder name, not '$(NAME)'"; exit 1;; esac
	@case "$(TRY)" in /?*) ;; *) echo "TRY must be an absolute path, not '$(TRY)'"; exit 1;; esac
	@if [ -d "$(DIR)" ]; then rm -rf "$(DIR)" && echo "deleted $(DIR)"; else echo "nothing at $(DIR)"; fi

try-drop: ## drop the trial project's database
	@case "$(NAME)" in ""|.|..|*/*) echo "NAME must be a plain folder name, not '$(NAME)'"; exit 1;; esac
	@uv run --quiet --no-project --with pymysql python -I -c "$$TRY_DROP_PY" "$(DIR)/backend/.env" "$(subst -,_,$(NAME))"

retry: try-drop try-clean try ## delete the trial project and its database, then make them again

try-update: ## what `fstack update` would change in P=<project>; APPLY=1 writes it, then sets up new dependencies
	@test -n "$(P)" || { echo "which project? make try-update P=~/code/my-app [APPLY=1]"; exit 1; }
	@p="$(patsubst ~/%,$(HOME)/%,$(P))"; \
	deps() { cat "$$p/backend/pyproject.toml" "$$p/frontend/package.json" 2>/dev/null | cksum; }; \
	before=$$(deps); \
	$(FSTACK) update $(if $(APPLY),--allow-dirty,--dry-run) "$$p" || exit $$?; \
	if [ -n "$(APPLY)" ] && [ "$$(deps)" != "$$before" ]; then \
	  echo "dependencies changed: make setup in $$p"; \
	  $(MAKE) -C "$$p" setup; \
	fi

test: ## fstack's own tests
	cd "$(ROOT)" && uv run pytest -q
