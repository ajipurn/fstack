"""Roles: the owner's key may do everything; a role's key signs in, in the browser and over
Bearer, and may do what its role allows, read on every request. A new key, a revoked one
or a deleted role ends what the old key opened."""

from collections.abc import Callable, Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.permissions import ALL, REGISTRY, Permission
from app.core.security import digest
from app.db.session import transaction
from app.services import audit, roles
from tests.conftest import ACCESS_KEY

P = Permission
EVERYTHING = [spec.permission.value for spec in REGISTRY]


@pytest.fixture()
def app(any_database: str) -> FastAPI:
    from app.main import create_app

    return create_app(any_database)


@pytest.fixture()
def owner(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        sign_in(test_client, ACCESS_KEY)
        yield test_client


@pytest.fixture()
def browser(app: FastAPI) -> Iterator[TestClient]:
    """Another browser, signed in as nobody yet."""
    with TestClient(app) as test_client:
        yield test_client


def sign_in(test_client: TestClient, key: str) -> dict:
    response = test_client.post("/api/auth/login", json={"key": key})
    assert response.status_code == 200, response.text
    test_client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return response.json()


def bearer(key: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"}


def make_role(owner: TestClient, name: str, *permissions: str) -> tuple[dict, str]:
    role = owner.post("/api/roles", json={"name": name, "permissions": list(permissions)})
    assert role.status_code == 201, role.text
    key = owner.post(f"/api/roles/{role.json()['id']}/key")
    assert key.status_code == 201, key.text
    return role.json(), key.json()["key"]


def test_the_owner_may_do_everything(owner: TestClient, browser: TestClient) -> None:
    me = owner.get("/api/auth/me").json()
    assert me["via"] == "dashboard" and me["role"] is None
    assert me["permissions"] == EVERYTHING
    over_api = browser.get("/api/auth/me", headers=bearer(ACCESS_KEY)).json()
    assert over_api["via"] == "api" and over_api["role"] is None
    assert over_api["permissions"] == EVERYTHING
    assert owner.get("/api/roles").status_code == 200


def test_a_roles_key_signs_in_and_works_over_bearer(owner: TestClient, browser: TestClient) -> None:
    role, key = make_role(owner, "Readers", "prompts.view", "usage.view")
    signed_in = sign_in(browser, key)
    me = browser.get("/api/auth/me").json()
    assert me == signed_in
    assert me["via"] == "dashboard"
    assert me["role"] == {"id": role["id"], "name": "Readers"}
    assert me["permissions"] == ["prompts.view", "usage.view"]
    assert browser.get("/api/prompts").status_code == 200
    assert browser.post("/api/prompts", json={}).status_code == 403

    api = browser.get("/api/auth/me", headers=bearer(key)).json()
    assert api["via"] == "api" and api["role"]["name"] == "Readers"
    assert browser.get("/api/usage/calls", headers=bearer(key)).status_code == 200
    assert browser.get("/api/providers", headers=bearer(key)).status_code == 403
    health = browser.get("/api/health", headers=bearer(key)).json()
    assert "worker" in health  # a role's key counts as signed in


def test_a_role_cannot_reach_roles_without_roles_manage(
    owner: TestClient, browser: TestClient
) -> None:
    _, key = make_role(owner, "Admins but roles", *(p for p in ALL if p != P.ROLES_MANAGE))
    sign_in(browser, key)
    assert browser.get("/api/roles").status_code == 403
    assert browser.post("/api/roles", json={"name": "Me", "permissions": []}).status_code == 403
    _, admin = make_role(owner, "Admins", P.ROLES_MANAGE)
    assert browser.get("/api/roles", headers=bearer(admin)).status_code == 200


def test_permission_edits_apply_on_the_next_request(owner: TestClient, browser: TestClient) -> None:
    role, key = make_role(owner, "Readers", "prompts.view")
    sign_in(browser, key)
    assert browser.get("/api/prompts").status_code == 200

    owner.put(f"/api/roles/{role['id']}", json={"name": "Readers", "permissions": []})
    assert browser.get("/api/prompts").status_code == 403
    assert browser.get("/api/prompts", headers=bearer(key)).status_code == 403
    assert browser.get("/api/auth/me").json()["permissions"] == []

    owner.put(
        f"/api/roles/{role['id']}", json={"name": "Reviewers", "permissions": ["prompts.view"]}
    )
    assert browser.get("/api/prompts").status_code == 200
    assert browser.get("/api/auth/me").json()["role"]["name"] == "Reviewers"


def rotate(owner: TestClient, role: dict) -> None:
    assert owner.post(f"/api/roles/{role['id']}/key").status_code == 201


def revoke(owner: TestClient, role: dict) -> None:
    assert owner.delete(f"/api/roles/{role['id']}/key").status_code == 204


def remove(owner: TestClient, role: dict) -> None:
    assert owner.delete(f"/api/roles/{role['id']}").status_code == 204


@pytest.mark.parametrize("end", [rotate, revoke, remove])
def test_a_new_key_a_revoked_one_or_a_deleted_role_ends_what_the_old_key_opened(
    app: FastAPI, owner: TestClient, browser: TestClient, end: Callable[[TestClient, dict], None]
) -> None:
    role, key = make_role(owner, "Readers", "prompts.view")
    _, other_key = make_role(owner, "Others", "prompts.view")
    sign_in(browser, key)
    with TestClient(app) as other:
        sign_in(other, other_key)
        end(owner, role)
        assert browser.get("/api/auth/me").status_code == 401
        assert browser.get("/api/prompts", headers=bearer(key)).status_code == 401
        assert browser.post("/api/auth/login", json={"key": key}).status_code == 401
        # Another role's sessions, and the owner's, carry on.
        assert other.get("/api/auth/me").status_code == 200
        assert owner.get("/api/auth/me").status_code == 200


def test_a_session_opened_with_a_key_since_replaced_is_refused(
    app: FastAPI, owner: TestClient, browser: TestClient
) -> None:
    """Even one a rotation's clean-up missed (written while the rotation committed)."""
    role, key = make_role(owner, "Readers", "prompts.view")
    sign_in(browser, key)
    with transaction(app.state.database_url) as db:
        db.execute("UPDATE sys_roles SET key_hash=? WHERE id=?", (digest("newer"), role["id"]))
    assert browser.get("/api/auth/me").status_code == 401


def test_the_owners_key_and_a_roles_are_separate(
    owner: TestClient, browser: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, key = make_role(owner, "Readers", "prompts.view")
    sign_in(browser, key)
    sign_in(owner, ACCESS_KEY)  # signing in clears stale sessions: never a role's
    assert browser.get("/api/auth/me").status_code == 200
    monkeypatch.setenv("APP_ACCESS_KEY", "rotated-access-key-0123456789-abcdefgh")
    get_settings.cache_clear()
    assert owner.get("/api/auth/me").status_code == 401
    assert browser.get("/api/auth/me").status_code == 200


def test_roles_are_listed_without_their_keys(app: FastAPI, owner: TestClient) -> None:
    created = owner.post(
        "/api/roles",
        json={"name": "Editors", "permissions": ["prompts.edit", "prompts.view", "prompts.edit"]},
    )
    assert created.status_code == 201
    role = created.json()
    assert role["permissions"] == ["prompts.view", "prompts.edit"]  # the registry's order
    assert role["has_key"] is False and role["key_created_at"] is None
    key = owner.post(f"/api/roles/{role['id']}/key").json()["key"]
    listed = owner.get("/api/roles").json()
    assert [r["name"] for r in listed] == ["Editors"]
    assert listed[0]["has_key"] is True and listed[0]["key_created_at"]
    assert key not in owner.get("/api/roles").text and "key_hash" not in listed[0]
    with transaction(app.state.database_url) as db:
        actions = [e["action"] for e in audit.recent(db, f"role:{role['id']}")]
    assert sorted(actions) == ["role.created", "role.key_issued"]


def test_role_writes_are_checked(owner: TestClient) -> None:
    make_role(owner, "Readers", "prompts.view")
    taken = owner.post("/api/roles", json={"name": "Readers", "permissions": []})
    assert taken.status_code == 409
    unknown = owner.post("/api/roles", json={"name": "Flyers", "permissions": ["widgets.fly"]})
    assert unknown.status_code == 422
    assert owner.put("/api/roles/nope", json={"name": "X", "permissions": []}).status_code == 404
    assert owner.post("/api/roles/nope/key").status_code == 404
    catalog = owner.get("/api/roles/permissions").json()
    assert [entry["permission"] for entry in catalog] == EVERYTHING
    assert catalog[0] == {"permission": "prompts.view", "area": "Prompts", "title": "View prompts"}


def test_a_permission_the_code_no_longer_lists_is_dropped(
    app: FastAPI, owner: TestClient, browser: TestClient
) -> None:
    role, key = make_role(owner, "Old", "prompts.view")
    with transaction(app.state.database_url) as db:
        db.execute(
            "UPDATE sys_roles SET permissions=? WHERE id=?",
            ('["prompts.view","widgets.fly"]', role["id"]),
        )
    assert owner.get("/api/roles").json()[0]["permissions"] == ["prompts.view"]
    assert sign_in(browser, key)["permissions"] == ["prompts.view"]


def test_seed_makes_the_starting_roles_once(any_database: str) -> None:
    with transaction(any_database) as db:
        assert roles.seed(db) == ["Admin", "Editor", "Viewer"]
        assert roles.seed(db) == []
        made = {role["name"]: set(role["permissions"]) for role in roles.list_roles(db)}
        assert not any(role["has_key"] for role in roles.list_roles(db))
    assert made["Admin"] == ALL
    assert ALL - made["Editor"] == {
        P.PROVIDERS_MANAGE,
        P.MODELS_MANAGE,
        P.SETTINGS_EDIT,
        P.USAGE_MANAGE,
        P.ROLES_MANAGE,
        P.JOBS_MANAGE,
    }
    assert made["Viewer"] == {
        P.PROMPTS_VIEW,
        P.AGENTS_VIEW,
        P.AUDIO_VIEW,
        P.USAGE_VIEW,
        P.JOBS_VIEW,
        P.PROVIDERS_VIEW,
    }
