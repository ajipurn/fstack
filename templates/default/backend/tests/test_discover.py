"""Features (app/core/discover.py): a feature is a package in app/features whose modules plug
into the registries: routes, uploads, tables, job handlers, outputs, tools, permissions,
settings, what runs on prompts and who a key is. These tests build features in a temporary
folder, and import a project's own in fresh interpreters."""

import importlib
import importlib.util
import json
import subprocess
import sys
import textwrap
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import ModuleType

import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api import modules as api_modules
from app.api.router import api_router
from app.api.routes import uploads
from app.core import discover, permissions
from app.core.config import FeatureSettings, feature_settings, get_settings
from app.core.exceptions import Unprocessable
from app.core.security import COOKIE, digest, new_token
from app.core.utils import stamp
from app.db.session import transaction
from app.llm import output, outputs
from app.services import auth, jobs, prompts, runs, tools
from app.workers import handlers, worker
from tests import keys
from tests.conftest import ACCESS_KEY

BACKEND = Path(__file__).resolve().parents[1]
OWNER = {"Authorization": f"Bearer {ACCESS_KEY}"}
PNG = b"\x89PNG\r\n\x1a\n" + b"\x01" * 64
# The modules a feature may have, each named after the registry it fills.
PARTS = (
    "routes",
    "uploads",
    "tables",
    "handlers",
    "outputs",
    "tools",
    "permissions",
    "settings",
    "prompts",
    "keys",
)
AT_ONCE = 4  # fresh interpreters side by side

PERMISSIONS = """
    from enum import StrEnum

    from app.core.permissions import Spec


    class DemoPermission(StrEnum):
        VIEW = "demo.view"
        EDIT = "demo.edit"


    PERMISSIONS = (
        Spec(DemoPermission.VIEW, "Demo", "View demos"),
        Spec(DemoPermission.EDIT, "Demo", "Edit demos"),
    )
"""
ROUTES = """
    from fastapi import APIRouter

    from app.api.deps import Actor, allowed
    from app.features.demo.permissions import DemoPermission

    router = APIRouter(prefix="/api/demo", tags=["demo"])


    @router.get("", dependencies=[allowed(DemoPermission.VIEW)])
    def read(_: Actor):
        return {"ok": True}
"""
# Takes raw bodies up to 2 MiB under its prefix, read in the endpoint once the access key is
# checked: less than the core's uploads take, under the longer prefix.
UPLOADS = """
    from fastapi import APIRouter, Request

    from app.api.deps import Actor, allowed

    MAX_BODY_BYTES = 2 * 1024 * 1024
    router = APIRouter(prefix="/api/uploads/imports")


    @router.post("", dependencies=[allowed()])
    async def take(request: Request, _: Actor):
        return {"size": len(await request.body())}
"""
# A table name like the core's: what it holds, with no feature infix. Only ever imported in
# a fresh interpreter: a table on the one metadata stays there for every later test.
TABLES = """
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
HANDLERS = """
    from typing import Any

    from app.core.exceptions import Unprocessable
    from app.services import jobs  # a feature's handlers may use any service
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
OUTPUTS = """
    from pydantic import BaseModel


    class Echo(BaseModel):
        text: str


    OUTPUTS = {"demo_echo": Echo}
"""
TOOLS = """
    from pydantic import BaseModel

    from app.services.tools import AppTool, ToolContext


    class EchoArgs(BaseModel):
        text: str


    def echo(ctx: ToolContext, args: EchoArgs) -> str:
        return f"echo: {args.text}"


    TOOLS = {"demo_echo": AppTool("demo_echo", "Says the text back.", EchoArgs, echo)}
"""
SETTINGS = """
    from pydantic import Field

    from app.core.config import FeatureSettings


    class Settings(FeatureSettings):
        demo_greeting: str = "hello"
        demo_limit: int = Field(default=3, ge=1)
"""
# What of the feature runs on a prompt, by the prompt's key: its users, as the Prompts pages
# name and link them.
PROMPTS = """
    from app.services.prompts import User


    def used_by(db, key):
        found = {"summarize": [User(label="Digest Nightly", href="/digests/7")]}
        return {prompt: users for prompt, users in found.items() if key in (None, prompt)}
"""
# Who a key other than the owner's is: tests/keys.py's members, whose keys hold what they name
# (`keys.key_for(["demo.view"])`). One feature at most has one, so DEMO, which fresh
# interpreters load beside the project's own features, has none.
KEYS = "from tests.keys import holder, resume, signed_in\n"
DEMO = {
    "routes": ROUTES,
    "uploads": UPLOADS,
    "tables": TABLES,
    "handlers": HANDLERS,
    "outputs": OUTPUTS,
    "tools": TOOLS,
    "permissions": PERMISSIONS,
    "settings": SETTINGS,
    "prompts": PROMPTS,
}

Plug = Callable[[dict[str, dict[str, str]]], Path]


def write(folder: Path, features: dict[str, dict[str, str]]) -> None:
    """Each feature a package in `folder` with a module per part: {feature: {part: source}}."""
    for feature, files in features.items():
        (folder / feature).mkdir(parents=True, exist_ok=True)
        (folder / feature / "__init__.py").touch()
        for part, source in files.items():
            (folder / feature / f"{part}.py").write_text(textwrap.dedent(source), encoding="utf-8")


@pytest.fixture()
def plug(tmp_path: Path) -> Iterator[Plug]:
    """`plug({feature: {part: source}})`: those are all the features discovery finds (the
    project's own are hidden, also one loaded already under the same name). Returns their
    folder, app/features while the test runs."""
    # Importing app.main builds an app: done here, it is the project's, whichever test is first.
    importlib.import_module("app.main")
    package = importlib.import_module(discover.PACKAGE)
    saved = package.__path__
    folder = tmp_path / "features"
    folder.mkdir()
    hidden: dict[str, ModuleType] = {}

    def ours(name: str) -> bool:
        return str(folder) in (getattr(sys.modules[name], "__file__", None) or "")

    def add(features: dict[str, dict[str, str]]) -> Path:
        write(folder, features)
        package.__path__ = [str(folder)]
        for feature in features:
            full = f"{discover.PACKAGE}.{feature}"
            for name in [n for n in sys.modules if n == full or n.startswith(f"{full}.")]:
                if not ours(name):
                    hidden[name] = sys.modules.pop(name)
        importlib.invalidate_caches()
        discover.parts.cache_clear()
        return folder

    yield add
    package.__path__ = saved
    for name in [name for name in sys.modules if ours(name)]:
        del sys.modules[name]
        parent, _, short = name.rpartition(".")
        if hasattr(sys.modules.get(parent), short):
            delattr(sys.modules[parent], short)
    for name, module in hidden.items():
        sys.modules[name] = module
        parent, _, short = name.rpartition(".")
        setattr(sys.modules[parent], short, module)
    discover.parts.cache_clear()


def member(*held: str) -> dict[str, str]:
    """The Bearer header of a member whose role holds `held`, for a feature with KEYS."""
    return {"Authorization": f"Bearer {keys.key_for(held)}"}


def test_without_features_every_registry_is_the_core_one(plug: Plug) -> None:
    plug({})
    assert discover.features() == ()
    assert all(discover.parts(part) == () for part in PARTS)
    app = FastAPI()
    before = list(app.routes)
    api_modules.mount(app)
    assert app.routes == before
    assert api_modules.body_limits() == {"/api/uploads": uploads.MAX_BODY_BYTES}  # the core's
    known = handlers.registered()
    assert known == (handlers.HANDLERS, handlers.CHECKS)
    assert known.handlers is not handlers.HANDLERS  # a copy: the project's dict stays its own
    assert output.registered() == outputs.OUTPUTS
    assert tools.registered() == tools.TOOLS
    assert permissions.registry() == permissions.PERMISSIONS
    assert feature_settings() == ()
    assert prompts.finders() == ()
    assert auth.keyring() is None


def test_features_load_in_name_order_and_underscore_ones_never(plug: Plug) -> None:
    folder = plug(
        {
            "b": {"handlers": "HANDLERS = {}"},
            "a": {"handlers": "HANDLERS = {}"},
            "c": {},  # a feature without job kinds
            "_d": {"handlers": "raise AssertionError('a _ package is never a feature')"},
        }
    )
    (folder / "e.py").write_text("raise AssertionError('a module is never a feature')")
    assert discover.features() == ("a", "b", "c")
    found = [module.__name__ for module in discover.parts("handlers")]
    assert found == ["app.features.a.handlers", "app.features.b.handlers"]
    assert discover.parts("handlers") is discover.parts("handlers")  # imported once


def test_a_features_job_kinds_are_checked_queued_and_run(plug: Plug, database: str) -> None:
    plug({"demo": {"handlers": HANDLERS}})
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


def test_a_kind_two_features_define_is_refused_naming_both(plug: Plug) -> None:
    plug({"a": {"handlers": HANDLERS}, "b": {"handlers": HANDLERS}})
    with pytest.raises(RuntimeError, match=r"'demo.echo' is in both app.features.a.handlers and"):
        handlers.registered()


def test_a_feature_never_replaces_what_the_core_has(plug: Plug) -> None:
    plug(
        {
            "a": {
                "handlers": "HANDLERS = {'llm.run': print}",
                # conftest lists `summarize` in OUTPUTS, the way a project would.
                "outputs": OUTPUTS.replace('"demo_echo"', '"summarize"'),
                "tools": TOOLS.replace('"demo_echo"', '"current_time"'),
                "permissions": PERMISSIONS.replace('"demo.view"', '"prompts.view"'),
                "settings": SETTINGS.replace("demo_limit", "session_hours"),
            }
        }
    )
    for read, key, attr in [
        (handlers.registered, "llm.run", "HANDLERS"),
        (output.registered, "summarize", "OUTPUTS"),
        (tools.registered, "current_time", "TOOLS"),
        (permissions.registry, "prompts.view", "PERMISSIONS"),
        (feature_settings, "session_hours", "Settings"),
    ]:
        with pytest.raises(RuntimeError, match=rf"'{key}' is in both the core {attr} and app\.f"):
            read()


def test_a_feature_without_its_registry_fails_loudly(plug: Plug) -> None:
    misspelt = {
        "handlers": "HANDLER = {}",
        "permissions": "PERMISSION = ()",
        "settings": "SETTINGS = {}",
        "prompts": "USED = {}",
        "keys": "def holder(db, key):\n    return None\n",
    }
    plug({"a": misspelt})
    with pytest.raises(RuntimeError, match=r"app.features.a.handlers has no HANDLERS"):
        handlers.registered()
    with pytest.raises(RuntimeError, match=r"app.features.a.permissions has no PERMISSIONS"):
        permissions.registry()
    with pytest.raises(RuntimeError, match=r"app.features.a.settings has no Settings"):
        feature_settings()
    with pytest.raises(RuntimeError, match=r"app.features.a.prompts has no used_by"):
        prompts.finders()
    with pytest.raises(RuntimeError, match=r"app.features.a.keys has no resume, signed_in"):
        auth.keyring()


def test_a_features_checks_are_optional(plug: Plug) -> None:
    plug({"a": {"handlers": "HANDLERS = {}"}})
    assert handlers.registered() == (handlers.HANDLERS, handlers.CHECKS)


def test_a_feature_that_reads_its_registry_while_it_loads_fails_loudly(plug: Plug) -> None:
    """Read half-loaded, it would add nothing, silently: its prompts plain text."""
    cycle = "from app.llm import output\n\noutput.registered()\nOUTPUTS = {}\n"
    plug({"a": {"outputs": cycle}})
    with pytest.raises(RuntimeError, match=r"a.outputs is still being imported when its OUTPUTS"):
        output.registered()


def test_a_features_outputs_are_read_where_runs_and_prompts_look(plug: Plug, database: str) -> None:
    plug({"a": {"outputs": OUTPUTS.replace('"demo_echo"', '"rewrite"')}})
    echo = output.registered()["rewrite"]
    assert "rewrite" not in outputs.OUTPUTS  # joined where it is read, the project's dict as is
    assert runs.output_for("rewrite") is echo
    with transaction(database, write=False) as db:
        assert prompts.get_prompt(db, "rewrite")["structured"] is True
        listed = {item["key"]: item["structured"] for item in prompts.list_prompts(db)}
    assert listed == {"rewrite": True, "summarize": True}


def test_a_features_tools_are_offered_and_run(plug: Plug, client: TestClient) -> None:
    plug({"demo": {"tools": TOOLS}})
    offered = client.get("/api/playground/tools").json()
    assert {"name": "demo_echo", "description": "Says the text back.", "read_only": True} in offered
    tool = tools.find("demo_echo")
    assert tool is not None
    assert tools.run(tool, {"text": "hi"}, tools.ToolContext(None)) == ("echo: hi", True)


def test_what_features_run_on_a_prompt_is_listed_and_keeps_it(
    plug: Plug, client: TestClient
) -> None:
    weekly = PROMPTS.replace("Nightly", "Weekly").replace("/digests/7", "/digests/8")
    plug({"b": {"prompts": weekly}, "a": {"prompts": PROMPTS}})
    users = [
        {"label": "Digest Nightly", "href": "/digests/7"},
        {"label": "Digest Weekly", "href": "/digests/8"},
    ]
    listed = {item["key"]: item["used_by"] for item in client.get("/api/prompts").json()}
    assert listed == {"rewrite": [], "summarize": users}
    assert client.get("/api/prompts/summarize").json()["used_by"] == users
    refused = client.delete("/api/prompts/summarize")
    assert refused.status_code == 409
    assert refused.json() == {
        "detail": "Digest Nightly, Digest Weekly run on this prompt. Delete them first."
    }
    assert client.get("/api/prompts/summarize").status_code == 200
    assert client.delete("/api/prompts/rewrite").status_code == 204


# ── settings ─────────────────────────────────────────────────────────────────


def demo_settings() -> FeatureSettings:
    """The demo feature's settings, as its own code reads them."""
    return get_settings().feature(importlib.import_module("app.features.demo.settings").Settings)


def test_a_features_settings_are_read_where_the_cores_are(
    plug: Plug, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """APP_ variables, the environment's over backend/.env's, and one cache for them all."""
    env = tmp_path / ".env"
    env.write_text("APP_DEMO_GREETING=from the file\nAPP_DEMO_LIMIT=5\n", encoding="utf-8")
    monkeypatch.setitem(FeatureSettings.model_config, "env_file", env)
    monkeypatch.setenv("APP_DEMO_LIMIT", "7")
    plug({"demo": {"settings": SETTINGS}})
    assert demo_settings().model_dump() == {"demo_greeting": "from the file", "demo_limit": 7}
    assert feature_settings() == (demo_settings(),)
    monkeypatch.setenv("APP_DEMO_LIMIT", "8")
    assert demo_settings().model_dump()["demo_limit"] == 7  # read once
    get_settings.cache_clear()
    assert demo_settings().model_dump()["demo_limit"] == 8


def test_a_features_setting_that_doesnt_fit_stops_the_api(
    plug: Plug, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.main import create_app

    plug({"demo": {"settings": SETTINGS}})
    monkeypatch.setenv("APP_DEMO_LIMIT", "0")
    with pytest.raises(ValidationError, match="demo_limit"):
        create_app(database)


@pytest.mark.parametrize("base", ["object", "BaseModel"])
def test_a_settings_module_that_holds_something_else_is_named(plug: Plug, base: str) -> None:
    """A feature's own settings.py from before the app read them: any class called Settings."""
    source = f"from pydantic import BaseModel\n\n\nclass Settings({base}):\n    size: int = 1\n"
    plug({"a": {"settings": source}})
    with pytest.raises(RuntimeError, match=r"app.features.a.settings has no Settings\(Feat"):
        feature_settings()


def test_a_setting_two_features_define_stops_the_api_naming_both(plug: Plug, database: str) -> None:
    from app.main import create_app

    plug({"a": {"settings": SETTINGS}, "b": {"settings": SETTINGS}})
    twice = r"'demo_greeting' is in both app.features.a.settings and app.features.b.settings"
    with pytest.raises(RuntimeError, match=twice):
        create_app(database)


# ── routes and permissions ───────────────────────────────────────────────────


def test_a_features_routes_are_mounted_after_the_core_ones(plug: Plug, database: str) -> None:
    plug({"demo": {"routes": ROUTES, "permissions": PERMISSIONS}})
    from app.main import create_app

    with TestClient(create_app(database)) as client:
        paths = [route.path for route in iter_route_contexts(client.app.routes)]
        core = [route.path for route in iter_route_contexts(api_router.routes)]
        assert paths.index("/api/demo") > max(map(paths.index, core))
        assert client.get("/api/demo").status_code == 401
        assert client.get("/api/demo", headers=OWNER).json() == {"ok": True}


def test_a_features_permissions_join_the_registry(plug: Plug, database: str) -> None:
    plug({"demo": {"routes": ROUTES, "permissions": PERMISSIONS, "keys": KEYS}})
    from app.main import create_app

    listed = [spec.permission for spec in permissions.registry()]
    core = [spec.permission for spec in permissions.PERMISSIONS]
    assert listed == [*core, "demo.view", "demo.edit"]
    with TestClient(create_app(database)) as client:
        me = client.get("/api/auth/me", headers=OWNER).json()
        assert me["permissions"] == listed  # the owner's key holds a feature's too
        assert client.get("/api/demo", headers=member("demo.view")).json() == {"ok": True}
        refused = client.get("/api/demo", headers=member("demo.edit"))
        assert refused.status_code == 403
        assert refused.json() == {"detail": "Your role can't view demos."}


def test_a_features_permission_that_attaches_opens_the_attachment_routes(
    plug: Plug, database: str
) -> None:
    """The routes that keep and remove the images sent with a message take a feature's
    permission too when its Spec says it attaches, so the core never names the feature."""
    attaches = PERMISSIONS.replace('"Edit demos")', '"Edit demos", attaches=True)')
    plug({"demo": {"permissions": attaches, "keys": KEYS}})
    from app.main import create_app

    with TestClient(create_app(database)) as client:
        editor = {**member("demo.edit"), "Content-Type": "image/png"}
        sent = client.post("/api/uploads/attachments", content=PNG, headers=editor)
        assert sent.status_code == 201, sent.text
        assert client.delete(f"/api/files/{sent.json()['id']}", headers=editor).status_code == 204
        viewer = {**member("demo.view"), "Content-Type": "image/png"}
        refused = client.post("/api/uploads/attachments", content=PNG, headers=viewer)
        assert refused.status_code == 403
        assert refused.json() == {"detail": "Your role can't use the Playground or edit demos."}


def test_a_permission_listed_twice_stops_the_api_naming_both(plug: Plug, database: str) -> None:
    plug({"a": {"permissions": PERMISSIONS}, "b": {"permissions": PERMISSIONS}})
    from app.main import create_app

    twice = r"'demo.view' is in both app.features.a.permissions and app.features.b.permissions"
    with pytest.raises(RuntimeError, match=twice):
        create_app(database)


def test_a_features_uploads_take_bodies_up_to_their_own_limit(plug: Plug, database: str) -> None:
    plug({"demo": {"routes": ROUTES, "permissions": PERMISSIONS, "uploads": UPLOADS}})
    from app.main import MAX_BODY_BYTES, create_app

    assert api_modules.body_limits() == {
        "/api/uploads": uploads.MAX_BODY_BYTES,
        "/api/uploads/imports": 2 * MAX_BODY_BYTES,
    }
    key = {**OWNER, "Content-Type": "text/csv"}
    larger = b"x" * (MAX_BODY_BYTES + 10)
    with TestClient(create_app(database)) as client:
        taken = client.post("/api/uploads/imports", content=larger, headers=key)
        assert taken.json() == {"size": len(larger)}
        streamed = client.post("/api/uploads/imports", content=iter([larger]), headers=key)
        assert streamed.json() == {"size": len(larger)}
        # Signed out, the key is checked before the body is read.
        assert client.post("/api/uploads/imports", content=larger).status_code == 401
        too_large = b"x" * (2 * MAX_BODY_BYTES + 1)
        for path, body, status in [
            # Its own limit, under its prefix: the longest one that matches.
            ("/api/uploads/imports", too_large, 413),
            ("/api/uploads/imports", iter([too_large]), 413),
            ("/api/uploads/imports-old", too_large, 404),  # the core's uploads' limit
            # The feature's other routes keep 1 MiB, as every route outside /api/uploads/ does.
            ("/api/demo", larger, 413),
            ("/api/jobs", larger, 413),
        ]:
            assert client.post(path, content=body, headers=key).status_code == status, path


# ── who a key is ─────────────────────────────────────────────────────────────


def session_row(database: str, member_id: str | None, key_id: str) -> str:
    """The cookie token of a session written as signing in writes one: naming `member_id`
    (None for the owner's), opened with the key `key_id` fingerprints."""
    token = new_token()
    with transaction(database) as db:
        db.execute(
            "INSERT INTO sys_sessions (token_hash, key_id, csrf_token, expires_at, created_at,"
            " member_id) VALUES (?,?,?,?,?,?)",
            (digest(token), key_id, "csrf", time.time() + 3600, stamp(), member_id),
        )
    return token


def cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"{COOKIE}={token}"}


def test_a_features_keys_say_who_a_key_is(plug: Plug, database: str) -> None:
    """Its members' keys sign in and work over Bearer. A session goes on while the keys
    module knows its member with the key that opened it, and `auth.end_sessions` ends it."""
    plug({"demo": {"routes": ROUTES, "permissions": PERMISSIONS, "keys": KEYS}})
    from app.main import create_app

    keys.sign_ins.clear()
    key = keys.key_for(["demo.view"])
    with TestClient(create_app(database)) as client:
        over_api = client.get("/api/auth/me", headers={"Authorization": f"Bearer {key}"}).json()
        assert over_api["via"] == "api" and over_api["permissions"] == ["demo.view"]
        assert keys.sign_ins == []  # a Bearer call is no sign-in
        signed_in = client.post("/api/auth/login", json={"key": key}).json()
        member_id = signed_in["member"]["id"]
        assert signed_in["member"] == over_api["member"]
        assert keys.sign_ins == [member_id]  # signing in, once
        assert client.get("/api/demo").json() == {"ok": True}
        with transaction(database) as db:
            auth.end_sessions(db, member_id)
        assert client.get("/api/demo").status_code == 401
        assert client.get("/api/demo", headers=OWNER).status_code == 200
    # A session its member's key no longer opens: `resume` says no one.
    stale = session_row(database, member_id, "0123456789abcdef")
    with TestClient(create_app(database)) as browser:
        assert browser.get("/api/auth/me", headers=cookie(stale)).status_code == 401


def test_two_features_that_say_who_a_key_is_stop_the_api_naming_both(
    plug: Plug, database: str
) -> None:
    plug({"a": {"keys": KEYS}, "b": {"keys": KEYS}})
    from app.main import create_app

    both = r"app.features.a.keys, app.features.b.keys each say who a key is"
    with pytest.raises(RuntimeError, match=both):
        create_app(database)


def test_without_a_feature_that_knows_keys_only_the_owners_key_opens_anything(
    plug: Plug, database: str
) -> None:
    """No members: the owner's key signs in and works over Bearer, any other key is refused,
    and so is a session that names a member (one a feature that's gone opened)."""
    plug({})
    from app.main import create_app

    other = keys.key_for(["prompts.view"])
    with TestClient(create_app(database)) as client:
        signed_in = client.post("/api/auth/login", json={"key": ACCESS_KEY})
        assert signed_in.status_code == 200 and signed_in.json()["member"] is None
        assert client.get("/api/auth/me").json()["via"] == "dashboard"
        assert client.get("/api/auth/me", headers=OWNER).json()["via"] == "api"
        assert client.get("/api/prompts", headers=OWNER).status_code == 200
        assert client.post("/api/auth/login", json={"key": other}).status_code == 401
        assert (
            client.get("/api/prompts", headers={"Authorization": f"Bearer {other}"}).status_code
            == 401
        )
    owners = session_row(database, None, auth.key_id(ACCESS_KEY))
    members = session_row(database, "m1", "0123456789abcdef")
    with TestClient(create_app(database)) as browser:
        assert browser.get("/api/auth/me", headers=cookie(owners)).status_code == 200
        assert browser.get("/api/auth/me", headers=cookie(members)).status_code == 401


# ── fresh interpreters ───────────────────────────────────────────────────────

# Imports `first` before anything else, as a script or a test may, then the API and the
# worker, and prints what the registries hold.
FRESH = """
import importlib
import json
import sys

first, folder = sys.argv[1], sys.argv[2]
if folder:
    importlib.import_module("app.features").__path__.append(folder)
module = importlib.import_module(first)

import sqlalchemy as sa
from fastapi.routing import iter_route_contexts

import app.main
import app.workers.worker
from app.api.router import api_router
from app.core.config import feature_settings
from app.core.permissions import registry
from app.db.tables import metadata
from app.llm.output import registered as outputs
from app.services.tools import registered as tools
from app.workers.handlers import registered


def paths(routes):
    return [route.path for route in iter_route_contexts(routes)]


router = getattr(module, "router", None) if first.endswith((".routes", ".uploads")) else None
print(json.dumps({
    "paths": paths(app.main.app.routes),
    "core": paths(api_router.routes),
    "tables": sorted(metadata.tables),
    "handlers": sorted(registered().handlers),
    "checks": sorted(registered().checks),
    "outputs": sorted(outputs()),
    "tools": sorted(tools()),
    "permissions": [spec.permission for spec in registry()],
    "settings": [name for found in feature_settings() for name in type(found).model_fields],
    "own": {
        "paths": paths(router.routes) if router else [],
        "tables": [value.name for value in vars(module).values() if isinstance(value, sa.Table)],
        "handlers": sorted(getattr(module, "HANDLERS", {})),
        "checks": sorted(getattr(module, "CHECKS", {})),
        "outputs": sorted(getattr(module, "OUTPUTS", {})),
        "tools": sorted(getattr(module, "TOOLS", {})),
        "permissions": [spec.permission for spec in getattr(module, "PERMISSIONS", ())],
        "settings": list(module.Settings.model_fields) if first.endswith(".settings") else [],
    },
}))
"""


def fresh(firsts: list[str], folder: str = "") -> dict[str, dict]:
    """What FRESH reports for each module imported first, each in an interpreter of its own,
    with `folder`'s features beside the project's. AT_ONCE run side by side: each loads the
    whole app, and all of them together can fill a computer's memory."""

    def report(first: str) -> dict:
        done = subprocess.run(
            [sys.executable, "-c", FRESH, first, folder],
            cwd=BACKEND,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert done.returncode == 0, f"importing {first} first failed:\n{done.stderr}"
        return json.loads(done.stdout.strip().splitlines()[-1])

    with ThreadPoolExecutor(AT_ONCE) as pool:
        return dict(zip(firsts, pool.map(report, firsts), strict=True))


def assert_joined(first: str, report: dict) -> None:
    """The module imported first still joined every registry it plugs into."""
    own = report["own"]
    for key in own:
        assert set(own[key]) <= set(report[key]), f"{first}: {key} {own[key]} not registered"


def own_parts() -> list[str]:
    """Each module of the project's features that plugs into a registry."""
    names = [f"{discover.PACKAGE}.{f}.{part}" for f in discover.features() for part in PARTS]
    return [name for name in names if importlib.util.find_spec(name)]


def test_each_of_the_projects_features_imports_first() -> None:
    """An import cycle between a feature and a registry it plugs into fails here. Without
    features, the API and the worker still import on their own."""
    for first, report in fresh([*own_parts(), "app.main"]).items():
        assert_joined(first, report)


def test_features_imported_first_still_join_their_registries(tmp_path: Path) -> None:
    write(tmp_path, {"demo": DEMO})
    firsts = [f"app.features.demo.{part}" for part in DEMO]
    for first, report in fresh([*firsts, "app.main"], str(tmp_path)).items():
        assert_joined(first, report)
        paths = report["paths"]
        assert paths.index("/api/demo") > max(map(paths.index, report["core"]))
        assert "trans_echoes" in report["tables"]
        assert "demo.echo" in report["handlers"] and "demo.echo" in report["checks"]
        assert "demo_echo" in report["outputs"] and "demo_echo" in report["tools"]
        demo = [permission for permission in report["permissions"] if permission[:5] == "demo."]
        assert demo == ["demo.view", "demo.edit"]
        assert {"demo_greeting", "demo_limit"} <= set(report["settings"])
