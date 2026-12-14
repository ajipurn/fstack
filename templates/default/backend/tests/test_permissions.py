"""Every route that takes the access key says which permission it needs (`allowed()` in
app/api/deps.py), and answers by it: the owner's key and a member whose role holds one of
them get through, any other member gets 403."""

import re
from collections.abc import Iterable, Iterator

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from starlette.routing import BaseRoute

from app.api.deps import Actor, Allowed, allowed, authenticate
from app.core.permissions import PERMISSIONS, Permission, everything, registry
from tests.conftest import ACCESS_KEY

P = Permission
# The routes fstack serves and what each needs; () = any signed-in key. A feature's routes,
# and a project's own, are held to declaring one by the tests after this table.
TABLE: dict[tuple[str, str], tuple[Permission, ...]] = {
    ("GET", "/api/auth/me"): (),
    ("GET", "/api/providers"): (P.PROVIDERS_VIEW,),
    ("GET", "/api/providers/{provider_id}/models"): (P.PROVIDERS_VIEW,),
    ("POST", "/api/providers"): (P.PROVIDERS_MANAGE,),
    ("PUT", "/api/providers/{provider_id}"): (P.PROVIDERS_MANAGE,),
    ("DELETE", "/api/providers/{provider_id}"): (P.PROVIDERS_MANAGE,),
    ("POST", "/api/providers/probe"): (P.PROVIDERS_MANAGE,),
    ("GET", "/api/prompts"): (P.PROMPTS_VIEW,),
    ("POST", "/api/prompts"): (P.PROMPTS_EDIT,),
    ("GET", "/api/prompts/{key}"): (P.PROMPTS_VIEW,),
    ("PUT", "/api/prompts/{key}"): (P.PROMPTS_EDIT,),
    ("DELETE", "/api/prompts/{key}"): (P.PROMPTS_EDIT,),
    ("GET", "/api/prompts/{key}/history"): (P.PROMPTS_VIEW,),
    ("POST", "/api/prompts/{key}/draft"): (P.PROMPTS_EDIT,),
    ("PUT", "/api/prompts/{key}/draft"): (P.PROMPTS_EDIT,),
    ("DELETE", "/api/prompts/{key}/draft"): (P.PROMPTS_EDIT,),
    ("POST", "/api/prompts/{key}/draft/publish"): (P.PROMPTS_EDIT,),
    ("POST", "/api/prompts/{key}/activate"): (P.PROMPTS_EDIT,),
    ("POST", "/api/runs"): (P.PROMPTS_RUN,),
    ("GET", "/api/playground/tools"): (P.PLAYGROUND_USE,),
    ("POST", "/api/playground/chat"): (P.PLAYGROUND_USE,),
    ("POST", "/api/playground/chat/stream"): (P.PLAYGROUND_USE,),
    ("GET", "/api/agents/tools"): (P.AGENTS_VIEW,),
    ("GET", "/api/agents"): (P.AGENTS_VIEW,),
    ("POST", "/api/agents"): (P.AGENTS_EDIT,),
    ("GET", "/api/agents/{agent_id}"): (P.AGENTS_VIEW,),
    ("PUT", "/api/agents/{agent_id}"): (P.AGENTS_EDIT,),
    ("DELETE", "/api/agents/{agent_id}"): (P.AGENTS_EDIT,),
    ("GET", "/api/agents/{agent_id}/sessions"): (P.AGENTS_VIEW,),
    ("POST", "/api/agents/{agent_id}/sessions"): (P.AGENTS_RUN,),
    ("GET", "/api/agent-sessions/{session_id}"): (P.AGENTS_VIEW,),
    ("DELETE", "/api/agent-sessions/{session_id}"): (P.AGENTS_RUN,),
    ("POST", "/api/agent-sessions/{session_id}/runs"): (P.AGENTS_RUN,),
    ("GET", "/api/agent-runs/{run_id}"): (P.AGENTS_VIEW,),
    ("POST", "/api/agent-runs/{run_id}/decision"): (P.AGENTS_RUN,),
    ("POST", "/api/agent-runs/{run_id}/resume"): (P.AGENTS_RUN,),
    ("POST", "/api/agent-runs/{run_id}/cancel"): (P.AGENTS_RUN,),
    ("GET", "/api/audio/recordings"): (P.AUDIO_VIEW,),
    ("GET", "/api/audio/recordings/{recording_id}"): (P.AUDIO_VIEW,),
    ("GET", "/api/audio/recordings/{recording_id}/waveform"): (P.AUDIO_VIEW,),
    ("DELETE", "/api/audio/recordings/{recording_id}"): (P.AUDIO_EDIT,),
    ("POST", "/api/audio/recordings/{recording_id}/transcriptions"): (P.AUDIO_EDIT,),
    ("GET", "/api/audio/recordings/{recording_id}/transcriptions"): (P.AUDIO_VIEW,),
    ("GET", "/api/audio/transcriptions/{transcript_id}"): (P.AUDIO_VIEW,),
    ("POST", "/api/audio/transcriptions/{transcript_id}/resume"): (P.AUDIO_EDIT,),
    ("POST", "/api/audio/speech"): (P.AUDIO_EDIT,),
    ("GET", "/api/models"): (),
    ("POST", "/api/models/delete"): (P.MODELS_MANAGE,),
    ("POST", "/api/models/restore"): (P.MODELS_MANAGE,),
    ("POST", "/api/models/sync"): (P.MODELS_MANAGE,),
    ("PUT", "/api/models/manual"): (P.MODELS_MANAGE,),
    ("GET", "/api/usage/summary"): (P.USAGE_VIEW,),
    ("GET", "/api/usage/calls"): (P.USAGE_VIEW,),
    ("GET", "/api/usage/jobs"): (P.USAGE_VIEW,),
    ("DELETE", "/api/usage/calls"): (P.USAGE_MANAGE,),
    ("GET", "/api/usage/calls/{call_id}"): (P.USAGE_VIEW,),
    ("GET", "/api/jobs"): (P.JOBS_VIEW,),
    ("POST", "/api/jobs"): (P.JOBS_MANAGE,),
    ("GET", "/api/jobs/{job_id}"): (P.JOBS_VIEW,),
    ("POST", "/api/jobs/{job_id}/cancel"): (P.JOBS_MANAGE,),
    ("POST", "/api/jobs/{job_id}/retry"): (P.JOBS_MANAGE,),
    ("POST", "/api/jobs/{job_id}/requeue"): (P.JOBS_MANAGE,),
    ("GET", "/api/settings"): (),
    ("PUT", "/api/settings"): (P.SETTINGS_EDIT,),
    ("GET", "/api/roles/permissions"): (P.ROLES_MANAGE,),
    ("GET", "/api/roles"): (P.ROLES_MANAGE,),
    ("POST", "/api/roles"): (P.ROLES_MANAGE,),
    ("PUT", "/api/roles/{role_id}"): (P.ROLES_MANAGE,),
    ("DELETE", "/api/roles/{role_id}"): (P.ROLES_MANAGE,),
    ("GET", "/api/members"): (P.ROLES_MANAGE,),
    ("POST", "/api/members"): (P.ROLES_MANAGE,),
    ("PUT", "/api/members/{member_id}"): (P.ROLES_MANAGE,),
    ("DELETE", "/api/members/{member_id}"): (P.ROLES_MANAGE,),
    ("POST", "/api/members/{member_id}/key"): (P.ROLES_MANAGE,),
    ("POST", "/api/uploads/attachments"): (P.PLAYGROUND_USE, P.AGENTS_RUN),
    ("POST", "/api/uploads/recordings"): (P.AUDIO_EDIT,),
    ("GET", "/api/files/{file_id}"): (),
    ("DELETE", "/api/files/{file_id}"): (P.PLAYGROUND_USE, P.AGENTS_RUN),
}


def test_the_registry_lists_every_permission_once() -> None:
    listed = [spec.permission for spec in PERMISSIONS]
    assert sorted(listed) == sorted(Permission) and len(set(listed)) == len(listed)
    # The core's first, then each feature's (tests/test_discover.py plugs some in).
    assert registry()[: len(PERMISSIONS)] == PERMISSIONS
    assert all(spec.area and spec.title for spec in registry())


# ── every route declares what it needs ───────────────────────────────────────


def _calls(dependant) -> Iterator[object]:
    for sub in dependant.dependencies:
        yield sub.call
        yield from _calls(sub)


def gates(routes: Iterable[BaseRoute]) -> dict[str, list[Allowed]]:
    """Each route that takes the access key ("GET /api/x"), with the gates it declares."""
    found = {}
    for route in iter_route_contexts(list(routes)):
        if not isinstance(route.original_route, APIRoute):
            continue
        calls = list(_calls(route.dependant))
        if authenticate in calls:
            for method in sorted(route.methods or ()):
                found[f"{method} {route.path}"] = [c for c in calls if isinstance(c, Allowed)]
    return found


def undeclared(routes: Iterable[BaseRoute]) -> list[str]:
    """The routes that take the access key without exactly one `allowed(...)`."""
    return [name for name, declared in gates(routes).items() if len(declared) != 1]


def test_every_route_that_takes_the_key_declares_what_it_needs(database: str) -> None:
    """Fail-closed: a new route (a feature's too) with no `allowed(...)` fails here, by name,
    instead of opening to every role."""
    from app.main import create_app

    found = gates(create_app(database).routes)
    assert len(found) >= len(TABLE)
    assert undeclared(create_app(database).routes) == []


def test_every_permission_a_route_needs_is_in_the_registry(database: str) -> None:
    """One that isn't, a feature's StrEnum member its PERMISSIONS leaves out say, locks its
    route: no role can be given it, and the owner's key doesn't hold it."""
    from app.main import create_app

    needed = {
        permission
        for declared in gates(create_app(database).routes).values()
        for gate in declared
        for permission in gate.permissions
    }
    assert needed and needed - everything() == set()


def test_a_route_without_a_gate_is_named() -> None:
    router = APIRouter(prefix="/api/widgets")

    @router.get("")
    def widgets(_: Actor) -> list:
        return []

    @router.get("/open")
    def open_widgets() -> list:  # takes no key: nothing to declare
        return []

    @router.post("", dependencies=[allowed(P.PROMPTS_EDIT), allowed()])
    def two_gates(_: Actor) -> None:
        return None

    @router.delete("", dependencies=[allowed(P.PROMPTS_EDIT)])
    def gated() -> None:  # the gate takes the key itself
        return None

    app = FastAPI()
    app.include_router(router)
    assert undeclared(app.routes) == ["GET /api/widgets", "POST /api/widgets"]


def test_fstacks_routes_need_what_the_table_says(database: str) -> None:
    from app.main import create_app

    found = gates(create_app(database).routes)
    declared = {name: set(found[name][0].permissions) for name in found}
    assert {f"{m} {p}": set(need) for (m, p), need in TABLE.items()} == {
        name: declared[name] for name in (f"{m} {p}" for m, p in TABLE)
    }


# ── and answers by it ────────────────────────────────────────────────────────


@pytest.fixture()
def api(database: str) -> Iterator[TestClient]:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as test_client:
        yield test_client


def member_key(api: TestClient, permissions: Iterable[Permission]) -> str:
    """The key of a member whose role holds exactly `permissions`, made once per app."""
    made: dict[frozenset, str] = api.app.state.__dict__.setdefault("member_keys", {})
    wanted = frozenset(permissions)
    if wanted not in made:
        owner = {"Authorization": f"Bearer {ACCESS_KEY}"}
        body = {"name": f"role {len(made)}", "permissions": sorted(wanted)}
        role = api.post("/api/roles", headers=owner, json=body)
        assert role.status_code == 201, role.text
        member = {"names": [f"Member {len(made)}"], "role_id": role.json()["id"]}
        created = api.post("/api/members", headers=owner, json=member)
        assert created.status_code == 201, created.text
        made[wanted] = created.json()[0]["key"]
    return made[wanted]


def call(api: TestClient, method: str, path: str, key: str) -> int:
    url = re.sub(r"\{[^}]+\}", "x", path)
    body = None if method in ("GET", "HEAD", "DELETE") else {}
    headers = {"Authorization": f"Bearer {key}"}
    return api.request(method, url, json=body, headers=headers).status_code


def test_a_role_without_the_permission_gets_403_and_one_with_it_gets_through(
    api: TestClient,
) -> None:
    nothing = member_key(api, [])
    refused = {f"{m} {p}" for (m, p), need in TABLE.items() if call(api, m, p, nothing) == 403}
    assert refused == {f"{m} {p}" for (m, p), need in TABLE.items() if need}
    for (method, path), need in TABLE.items():
        for permission in need:  # any one of them is enough
            assert call(api, method, path, member_key(api, [permission])) != 403, (method, path)
        # and the owner's key, which holds them all
        assert call(api, method, path, ACCESS_KEY) != 403, (method, path)


def test_the_403_names_what_the_role_cant_do(api: TestClient) -> None:
    key = member_key(api, [P.PROMPTS_VIEW])
    headers = {"Authorization": f"Bearer {key}"}
    refused = api.post("/api/prompts", headers=headers, json={})
    assert refused.status_code == 403
    assert refused.json() == {"detail": "Your role can't edit, publish and delete prompts."}
    either = api.delete("/api/files/x", headers=headers)
    assert either.json()["detail"] == (
        "Your role can't use the Playground or run agents and approve their calls."
    )
