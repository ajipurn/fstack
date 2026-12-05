"""Modules (app/core/discover.py): routes, tables, job handlers and outputs plug in as files
next to their registry. A default project has none; these tests add some from a
temporary folder, and import a project's own ones in fresh interpreters."""

import importlib
import json
import subprocess
import sys
import textwrap
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient

from app.api import modules as api_modules
from app.api.deps import authenticate
from app.api.router import api_router
from app.core import discover
from app.core.exceptions import Unprocessable
from app.db.session import transaction
from app.llm import output, outputs
from app.services import jobs, prompts, runs
from app.workers import handlers, worker
from tests.conftest import ACCESS_KEY

BACKEND = Path(__file__).resolve().parents[1]
# Where each kind of module goes: its package and the start of its file name.
ROUTES = ("app.api.routes", "")
TABLES = ("app.db", "tables_")
HANDLERS = ("app.workers", "handlers_")
OUTPUTS = ("app.llm", "outputs_")

ROUTE = """
    from fastapi import APIRouter

    from app.api.deps import Actor

    router = APIRouter(prefix="/api/demo", tags=["demo"])


    @router.get("")
    def read(_: Actor):
        return {"ok": True}
"""
# Included by another router, so it is in a `_` module and never mounted on its own.
NESTED = """
    from fastapi import APIRouter

    router = APIRouter(prefix="/api/nested")


    @router.get("")
    def read():
        return {"open": True}
"""
# A router another module's includes, under its prefix and the access key: discovered first
# (name order), but only reached through `staff`.
REPORTS = """
    from fastapi import APIRouter

    router = APIRouter(prefix="/reports")


    @router.get("")
    def read():
        return ["secret"]
"""
STAFF = """
    from fastapi import APIRouter, Depends

    from app.api.deps import authenticate
    from app.api.routes import reports

    router = APIRouter(prefix="/api/staff", dependencies=[Depends(authenticate)])
    router.include_router(reports.router)
"""
# Takes bodies up to 2 MiB, read in the endpoint once the access key is checked.
UPLOAD = """
    from fastapi import APIRouter, Request

    from app.api.deps import Actor

    MAX_BODY_BYTES = 2 * 1024 * 1024
    router = APIRouter(prefix="/api/imports")


    @router.post("")
    async def take(request: Request, _: Actor):
        return {"size": len(await request.body())}
"""
# A table name like the core's: what it holds, with no module infix.
TABLE = """
    import sqlalchemy as sa

    from app.db.tables import MYSQL, metadata, ts

    echoes = sa.Table(
        "trans_echoes",
        metadata,
        sa.Column("id", sa.String(80), primary_key=True),
        ts("created_at"),
        **MYSQL,
    )
"""
HANDLER = """
    from typing import Any

    from app.core.exceptions import Unprocessable
    from app.services import jobs  # a module's handlers may use any service
    from app.workers.handlers import JobContext


    def echo(payload: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
        ctx.progress(1, 1, "echoed")
        return {"echo": payload["text"], "job": ctx.job_id, "lease": jobs.LEASE_SECONDS}


    def check_echo(payload: dict[str, Any]) -> None:
        if not isinstance(payload.get("text"), str):
            raise Unprocessable("demo.echo needs a text.")


    HANDLERS = {"demo.echo": echo}
    CHECKS = {"demo.echo": check_echo}
"""
OUTPUT = """
    from pydantic import BaseModel


    class Echo(BaseModel):
        text: str


    OUTPUTS = {"demo_echo": Echo}
"""
DEMO = {
    "app.api.routes": {"demo": ROUTE, "_nested": NESTED},
    "app.db": {"tables_demo": TABLE},
    "app.workers": {"handlers_demo": HANDLER},
    "app.llm": {"outputs_demo": OUTPUT},
}

Plug = Callable[[str, dict[str, str]], None]


def write(folder: Path, files: dict[str, str]) -> None:
    for name, source in files.items():
        path = folder / f"{name}.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(source), encoding="utf-8")


@pytest.fixture()
def plug(tmp_path: Path) -> Iterator[Plug]:
    """`plug(package, {name: source})`: those files are all the modules discovery finds in
    the package (the project's own are hidden, also one loaded already under the same name;
    the package's core modules are loaded already, so they still import)."""
    saved: dict[ModuleType, list[str]] = {}
    hidden: dict[str, ModuleType] = {}

    def add(package: str, files: dict[str, str]) -> None:
        folder = tmp_path / package
        write(folder, files)
        parent = importlib.import_module(package)
        saved.setdefault(parent, parent.__path__)
        parent.__path__ = [str(folder)]
        for name in files:
            full = f"{package}.{name.partition('/')[0]}"
            if full in sys.modules and full not in hidden:
                hidden[full] = sys.modules.pop(full)
        importlib.invalidate_caches()
        discover.modules.cache_clear()

    yield add
    for parent, path in saved.items():
        parent.__path__ = path
    for name, module in list(sys.modules.items()):
        if str(tmp_path) in (getattr(module, "__file__", None) or ""):
            del sys.modules[name]
            package, _, short = name.rpartition(".")
            if hasattr(sys.modules.get(package), short):
                delattr(sys.modules[package], short)
    for name, module in hidden.items():
        sys.modules[name] = module
        package, _, short = name.rpartition(".")
        setattr(sys.modules[package], short, module)
    discover.modules.cache_clear()


def test_without_modules_every_registry_is_the_core_one(plug: Plug) -> None:
    for package, _ in (ROUTES, TABLES, HANDLERS, OUTPUTS):
        plug(package, {})
    assert all(discover.modules(*where) == () for where in (ROUTES, TABLES, HANDLERS, OUTPUTS))
    assert api_modules.unmounted([]) == [] and api_modules.body_limits() == {}
    known = handlers.registered()
    assert known == (handlers.HANDLERS, handlers.CHECKS)
    assert known.handlers is not handlers.HANDLERS  # a copy: the project's dict stays its own
    assert output.registered() == outputs.OUTPUTS


def test_modules_load_in_name_order_and_underscore_ones_never(plug: Plug) -> None:
    plug(
        "app.workers",
        {
            "handlers_b": "",
            "handlers_a": "",
            "_handlers_c": "raise AssertionError('a _ module is never imported')",
            "handlers_pkg/__init__": "raise AssertionError('a package is never imported')",
            "handlersd": "",  # not handlers_<m>
        },
    )
    found = [module.__name__ for module in discover.modules(*HANDLERS)]
    assert found == ["app.workers.handlers_a", "app.workers.handlers_b"]
    assert discover.modules(*HANDLERS) is discover.modules(*HANDLERS)  # imported once


def test_a_modules_job_kinds_are_checked_queued_and_run(plug: Plug, database: str) -> None:
    plug("app.workers", {"handlers_demo": HANDLER})
    known = handlers.registered()
    assert {"llm.run", "demo.echo"} <= set(known.handlers) and "demo.echo" in known.checks
    assert "demo.echo" not in handlers.HANDLERS
    with transaction(database) as db:
        with pytest.raises(Unprocessable, match="needs a text"):
            jobs.submit(db, {"id": "api"}, "demo.echo", {})
        queued = jobs.submit(db, {"id": "api"}, "demo.echo", {"text": "hi"})
    assert worker.process_one(database)
    with transaction(database, write=False) as db:
        done = jobs.get(db, queued["id"])
    assert done["status"] == "succeeded"
    assert done["result"] == {"echo": "hi", "job": queued["id"], "lease": jobs.LEASE_SECONDS}
    assert done["progress"] == {"done": 1, "total": 1, "message": "echoed"}


def test_a_kind_two_modules_define_is_refused_naming_both(plug: Plug) -> None:
    plug("app.workers", {"handlers_a": HANDLER, "handlers_b": HANDLER})
    with pytest.raises(RuntimeError, match=r"'demo.echo' is in both app.workers.handlers_a and"):
        handlers.registered()


def test_a_module_never_replaces_a_core_kind_or_output(plug: Plug) -> None:
    plug("app.workers", {"handlers_a": "HANDLERS = {'llm.run': print}"})
    with pytest.raises(RuntimeError, match=r"'llm.run' is in both the core HANDLERS and app\.wo"):
        handlers.registered()
    # conftest lists `summarize` in OUTPUTS, the way a project would.
    plug("app.llm", {"outputs_a": OUTPUT.replace('"demo_echo"', '"summarize"')})
    with pytest.raises(RuntimeError, match=r"'summarize' is in both the core OUTPUTS and app\.l"):
        output.registered()


def test_a_module_without_its_registry_fails_loudly(plug: Plug) -> None:
    plug("app.workers", {"handlers_a": "HANDLER = {}", "handlers_b": "HANDLERS = {}"})
    with pytest.raises(RuntimeError, match=r"handlers_a has no HANDLERS"):  # misspelt
        handlers.registered()


def test_a_modules_checks_are_optional(plug: Plug) -> None:
    plug("app.workers", {"handlers_a": "HANDLERS = {}"})
    assert handlers.registered() == (handlers.HANDLERS, handlers.CHECKS)


def test_a_module_that_reads_its_registry_while_it_loads_fails_loudly(plug: Plug) -> None:
    """Read half-loaded, it would add nothing, silently: its prompts plain text."""
    cycle = "from app.llm import output\n\noutput.registered()\nOUTPUTS = {}\n"
    plug("app.llm", {"outputs_a": cycle})
    with pytest.raises(RuntimeError, match=r"outputs_a is still being imported when its OUTPUTS"):
        output.registered()


def test_a_modules_outputs_are_read_where_runs_and_prompts_look(plug: Plug, database: str) -> None:
    plug("app.llm", {"outputs_a": OUTPUT.replace('"demo_echo"', '"rewrite"')})
    echo = output.registered()["rewrite"]
    assert "rewrite" not in outputs.OUTPUTS  # joined where it is read, the project's dict as is
    assert runs.output_for("rewrite") is echo
    with transaction(database, write=False) as db:
        assert prompts.get_prompt(db, "rewrite")["structured"] is True
        listed = {item["key"]: item["structured"] for item in prompts.list_prompts(db)}
    assert listed == {"rewrite": True, "summarize": True}


# ── routers ──────────────────────────────────────────────────────────────────


def names(found: list[ModuleType]) -> list[str]:
    return [module.__name__.rpartition(".")[2] for module in found]


def test_a_router_served_already_is_never_mounted_again(plug: Plug) -> None:
    plug(ROUTES[0], {"demo": ROUTE, "reports": REPORTS, "staff": STAFF})
    demo, reports, staff = discover.modules(*ROUTES)
    # `reports` only through `staff`, which includes it: a parent with no routes of its own.
    assert names(api_modules.unmounted([])) == ["demo", "staff"]
    # Registered in app/api/router.py: served there only.
    registered = APIRouter()
    registered.include_router(demo.router)
    assert names(api_modules.unmounted(registered.routes)) == ["staff"]
    # Included by the project itself, under a prefix and dependencies of its own: so is a
    # router that only serves it again.
    included = APIRouter()
    included.include_router(reports.router, prefix="/api/x", dependencies=[Depends(authenticate)])
    assert names(api_modules.unmounted(included.routes)) == ["demo"]
    # A router the project registered keeps every router it includes to itself.
    assert names(api_modules.unmounted(staff.router.routes)) == ["demo"]
    app = FastAPI()
    app.include_router(registered)
    api_modules.mount(app)
    paths = [route.path for route in iter_route_contexts(app.routes)]
    assert paths.count("/api/demo") == 1 and "/reports" not in paths
    assert paths.index("/api/staff/reports") > paths.index("/api/demo")


def test_a_router_another_one_includes_keeps_its_access_key(plug: Plug, database: str) -> None:
    plug(ROUTES[0], {"reports": REPORTS, "staff": STAFF})
    from app.main import create_app

    with TestClient(create_app(database)) as anonymous:
        assert anonymous.get("/api/staff/reports").status_code == 401
        assert anonymous.get("/reports").status_code == 404
        signed_in = {"Authorization": f"Bearer {ACCESS_KEY}"}
        assert anonymous.get("/api/staff/reports", headers=signed_in).json() == ["secret"]


def test_a_module_takes_bodies_up_to_its_own_limit(plug: Plug, database: str) -> None:
    plug(ROUTES[0], {"imports": UPLOAD})
    from app.main import MAX_BODY_BYTES, create_app

    assert api_modules.body_limits() == {"/api/imports": 2 * MAX_BODY_BYTES}
    key = {"Authorization": f"Bearer {ACCESS_KEY}", "Content-Type": "text/csv"}
    larger = b"x" * (MAX_BODY_BYTES + 10)
    with TestClient(create_app(database)) as client:
        assert client.post("/api/imports", content=larger, headers=key).json() == {
            "size": len(larger)
        }
        streamed = client.post("/api/imports", content=iter([larger]), headers=key)
        assert streamed.json() == {"size": len(larger)}
        # Signed out, the key is checked before the body is read.
        assert client.post("/api/imports", content=larger).status_code == 401
        too_large = b"x" * (2 * MAX_BODY_BYTES + 1)
        for path, body in [
            ("/api/imports", too_large),
            ("/api/imports", iter([too_large])),
            ("/api/imports-old", larger),  # under its prefix only
            ("/api/jobs", larger),
        ]:
            assert client.post(path, content=body, headers=key).status_code == 413, path


# ── fresh interpreters ───────────────────────────────────────────────────────

# Imports `first` before anything else, as a script or a test may, then the API and the
# worker, and prints what the registries hold.
FRESH = """
import importlib
import json
import sys

first, folders = sys.argv[1], json.loads(sys.argv[2])
for package, folder in folders.items():
    importlib.import_module(package).__path__.append(folder)
module = importlib.import_module(first)

import sqlalchemy as sa
from fastapi.routing import iter_route_contexts

import app.main
import app.workers.worker
from app.api.router import api_router
from app.db.tables import metadata
from app.llm.output import registered as outputs
from app.workers.handlers import registered


def paths(routes):
    return [route.path for route in iter_route_contexts(routes)]


router = getattr(module, "router", None) if first.startswith("app.api.routes.") else None
print(json.dumps({
    "paths": paths(app.main.app.routes),
    "core": paths(api_router.routes),
    "tables": sorted(metadata.tables),
    "handlers": sorted(registered().handlers),
    "checks": sorted(registered().checks),
    "outputs": sorted(outputs()),
    "own": {
        "paths": paths(router.routes) if router else [],
        "tables": [value.name for value in vars(module).values() if isinstance(value, sa.Table)],
        "handlers": sorted(getattr(module, "HANDLERS", {})),
        "checks": sorted(getattr(module, "CHECKS", {})),
        "outputs": sorted(getattr(module, "OUTPUTS", {})),
    },
}))
"""


def fresh(firsts: list[str], folders: dict[str, str] | None = None) -> dict[str, dict]:
    """What FRESH reports for each module imported first, each in an interpreter of its own
    (run side by side)."""
    argv = json.dumps(folders or {})
    running = {
        first: subprocess.Popen(
            [sys.executable, "-c", FRESH, first, argv],
            cwd=BACKEND,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for first in firsts
    }
    reports = {}
    for first, process in running.items():
        out, err = process.communicate(timeout=120)
        assert process.returncode == 0, f"importing {first} first failed:\n{err}"
        reports[first] = json.loads(out.strip().splitlines()[-1])
    return reports


def assert_joined(first: str, report: dict) -> None:
    """The module imported first still joined every registry it plugs into."""
    own = report["own"]
    for key in ("paths", "tables", "handlers", "checks", "outputs"):
        assert set(own[key]) <= set(report[key]), f"{first}: {key} {own[key]} not registered"


def own_modules() -> list[str]:
    """The project's modules: the routes modules create_app() mounts (app/api/modules.py),
    and every tables_, handlers_ and outputs_ module, by file name."""
    routes = [module.__name__ for module in api_modules.unmounted(api_router.routes)]
    return routes + [
        f"{package}.{path.stem}"
        for package, prefix in (TABLES, HANDLERS, OUTPUTS)
        for path in sorted((BACKEND / package.replace(".", "/")).glob(f"{prefix}*.py"))
        if not path.stem.startswith("_")
    ]


def test_each_of_the_projects_modules_imports_first() -> None:
    """An import cycle between a module and the registry it plugs into fails here. A default
    project has no modules: then the API and the worker still import on their own."""
    for first, report in fresh([*own_modules(), "app.main"]).items():
        assert_joined(first, report)


def test_modules_imported_first_still_join_their_registries(tmp_path: Path) -> None:
    folders = {}
    for package, files in DEMO.items():
        folders[package] = str(tmp_path / package)
        write(tmp_path / package, files)
    firsts = [f"{package}.{name}" for package, files in DEMO.items() for name in files]
    reports = fresh([*(name for name in firsts if "._" not in name), "app.main"], folders)
    for first, report in reports.items():
        assert_joined(first, report)
        paths = report["paths"]
        # Mounted after every core route; a `_` module never on its own.
        assert paths.index("/api/demo") > max(map(paths.index, report["core"]))
        assert "/api/nested" not in paths
        assert "trans_echoes" in report["tables"]
        assert "demo.echo" in report["handlers"] and "demo.echo" in report["checks"]
        assert "demo_echo" in report["outputs"]
