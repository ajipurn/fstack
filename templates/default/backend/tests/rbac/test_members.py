"""Members and roles: the owner's key may do everything; a member's key signs in, in the
browser and over Bearer, and may do what their role allows, read on every request. Removing
a member or issuing them a new key ends what the old key opened."""

import json
from collections.abc import Callable, Iterator

import pytest
from alembic.script import ScriptDirectory
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.permissions import Permission, everything, parse, registry
from app.core.security import digest
from app.db.migrations import alembic_config
from app.db.session import transaction
from app.features.rbac.permissions import RbacPermission
from app.services import audit
from tests.conftest import ACCESS_KEY

P = Permission
EVERYTHING = [spec.permission for spec in registry()]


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


def add(owner: TestClient, name: str, role_id: str = "viewer") -> tuple[str, str]:
    """The new member's id and key."""
    response = owner.post("/api/members", json={"names": [name], "role_id": role_id})
    assert response.status_code == 201, response.text
    [made] = response.json()
    assert set(made) == {"id", "name", "key"} and made["name"] == name
    return made["id"], made["key"]


def make_role(owner: TestClient, name: str, *permissions: str) -> str:
    role = owner.post("/api/roles", json={"name": name, "permissions": list(permissions)})
    assert role.status_code == 201, role.text
    return role.json()["id"]


def listed(owner: TestClient) -> dict[str, str | None]:
    """Each member's name, and when they last signed in."""
    return {row["name"]: row["last_seen_at"] for row in owner.get("/api/members").json()}


# ── keys ─────────────────────────────────────────────────────────────────────


def test_the_owner_may_do_everything(owner: TestClient, browser: TestClient) -> None:
    me = owner.get("/api/auth/me").json()
    assert me["via"] == "dashboard" and me["member"] is None and me["role"] is None
    assert me["permissions"] == EVERYTHING
    over_api = browser.get("/api/auth/me", headers=bearer(ACCESS_KEY)).json()
    assert over_api["via"] == "api" and over_api["member"] is None and over_api["role"] is None
    assert over_api["permissions"] == EVERYTHING
    assert owner.get("/api/members").status_code == 200
    assert owner.get("/api/roles").status_code == 200


def test_a_members_key_signs_in_and_works_over_bearer(
    owner: TestClient, browser: TestClient
) -> None:
    member_id, key = add(owner, "Jordan Blake")
    signed_in = sign_in(browser, key)
    me = browser.get("/api/auth/me").json()
    assert me == signed_in
    assert me["via"] == "dashboard"
    assert me["member"] == {"id": member_id, "name": "Jordan Blake"}
    assert me["role"] == {"id": "viewer", "name": "Viewer"}
    assert browser.get("/api/prompts").status_code == 200
    assert browser.post("/api/prompts", json={}).status_code == 403

    api = browser.get("/api/auth/me", headers=bearer(key)).json()
    assert api["via"] == "api" and api["member"]["id"] == member_id
    assert browser.get("/api/usage/calls", headers=bearer(key)).status_code == 200
    assert browser.post("/api/jobs", headers=bearer(key), json={}).status_code == 403
    health = browser.get("/api/health", headers=bearer(key)).json()
    assert "worker" in health  # a member's key counts as signed in


def test_a_member_is_listed_at_once_and_seen_when_they_sign_in(
    owner: TestClient, browser: TestClient
) -> None:
    _, over_api = add(owner, "Ana")
    _, in_browser = add(owner, "Ben")
    assert listed(owner) == {"Ana": None, "Ben": None}
    assert browser.get("/api/prompts", headers=bearer(over_api)).status_code == 200
    assert listed(owner) == {"Ana": None, "Ben": None}  # a Bearer call is no sign-in
    sign_in(browser, in_browser)
    seen = listed(owner)
    assert seen["Ana"] is None and seen["Ben"]


def test_a_role_change_applies_on_the_next_request(owner: TestClient, browser: TestClient) -> None:
    member_id, key = add(owner, "jo")
    sign_in(browser, key)
    assert browser.post("/api/prompts", json={}).status_code == 403

    changed = owner.put(f"/api/members/{member_id}", json={"role_id": "editor", "name": "Jo"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["role_id"] == "editor" and changed.json()["name"] == "Jo"
    assert browser.post("/api/prompts", json={}).status_code == 422  # through the gate
    assert browser.post("/api/prompts", headers=bearer(key), json={}).status_code == 422
    me = browser.get("/api/auth/me").json()
    assert me["role"] == {"id": "editor", "name": "Editor"} and me["member"]["name"] == "Jo"
    unknown = owner.put(f"/api/members/{member_id}", json={"role_id": "nope"})
    assert unknown.status_code == 404


def test_permission_edits_apply_on_the_next_request(owner: TestClient, browser: TestClient) -> None:
    role_id = make_role(owner, "Readers", "prompts.view")
    _, key = add(owner, "Reader", role_id)
    sign_in(browser, key)
    assert browser.get("/api/prompts").status_code == 200

    owner.put(f"/api/roles/{role_id}", json={"name": "Readers", "permissions": []})
    assert browser.get("/api/prompts").status_code == 403
    assert browser.get("/api/prompts", headers=bearer(key)).status_code == 403
    assert browser.get("/api/auth/me").json()["permissions"] == []

    owner.put(f"/api/roles/{role_id}", json={"name": "Reviewers", "permissions": ["prompts.view"]})
    assert browser.get("/api/prompts").status_code == 200
    assert browser.get("/api/auth/me").json()["role"]["name"] == "Reviewers"


def reissue(owner: TestClient, member_id: str) -> None:
    assert owner.post(f"/api/members/{member_id}/key").status_code == 201


def remove(owner: TestClient, member_id: str) -> None:
    assert owner.delete(f"/api/members/{member_id}").status_code == 204


@pytest.mark.parametrize("end", [reissue, remove])
def test_a_new_key_or_removing_the_member_ends_what_the_old_key_opened(
    app: FastAPI, owner: TestClient, browser: TestClient, end: Callable[[TestClient, str], None]
) -> None:
    member_id, key = add(owner, "Leaving")
    _, other_key = add(owner, "Staying")
    sign_in(browser, key)
    with TestClient(app) as other:
        sign_in(other, other_key)
        end(owner, member_id)
        assert browser.get("/api/auth/me").status_code == 401
        assert browser.get("/api/prompts", headers=bearer(key)).status_code == 401
        assert browser.post("/api/auth/login", json={"key": key}).status_code == 401
        # Another member's sessions, and the owner's, carry on.
        assert other.get("/api/auth/me").status_code == 200
        assert owner.get("/api/auth/me").status_code == 200


def test_a_new_key_signs_in_in_place_of_the_old_one(owner: TestClient, browser: TestClient) -> None:
    member_id, _ = add(owner, "Jo")
    issued = owner.post(f"/api/members/{member_id}/key")
    assert issued.status_code == 201
    assert sign_in(browser, issued.json()["key"])["member"]["id"] == member_id
    assert owner.post("/api/members/nope/key").status_code == 404


def test_a_session_opened_with_a_key_since_replaced_is_refused(
    app: FastAPI, owner: TestClient, browser: TestClient
) -> None:
    """Even one a new key's clean-up missed (written while the new key committed)."""
    member_id, key = add(owner, "Jo")
    sign_in(browser, key)
    with transaction(app.state.database_url) as db:
        db.execute("UPDATE sys_members SET key_hash=? WHERE id=?", (digest("newer"), member_id))
    assert browser.get("/api/auth/me").status_code == 401


def test_the_owners_key_and_a_members_are_separate(
    owner: TestClient, browser: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, key = add(owner, "Jo")
    sign_in(browser, key)
    sign_in(owner, ACCESS_KEY)  # signing in clears stale sessions: never a member's
    assert browser.get("/api/auth/me").status_code == 200
    monkeypatch.setenv("APP_ACCESS_KEY", "rotated-access-key-0123456789-abcdefgh")
    get_settings.cache_clear()
    assert owner.get("/api/auth/me").status_code == 401
    assert browser.get("/api/auth/me").status_code == 200


# ── names ────────────────────────────────────────────────────────────────────


def test_a_name_already_taken_whatever_its_case_adds_nobody(
    owner: TestClient, browser: TestClient
) -> None:
    _, key = add(owner, "Jordan Blake")
    sign_in(browser, key)
    sam_id, _ = add(owner, "Sam Lee")  # never signed in
    one = owner.post("/api/members", json={"names": ["jordan blake"], "role_id": "viewer"})
    assert one.status_code == 409
    assert one.json() == {"detail": "Jordan Blake is already a member."}
    both = owner.post(
        "/api/members",
        json={"names": ["Ana", "SAM LEE", "Jordan Blake"], "role_id": "viewer"},
    )
    assert both.status_code == 409
    assert both.json() == {"detail": "Jordan Blake and Sam Lee are already members."}
    add(owner, "Zoë Çelik")
    accented = owner.post("/api/members", json={"names": ["ZOË ÇELIK"], "role_id": "viewer"})
    assert accented.status_code == 409
    assert list(listed(owner)) == ["Jordan Blake", "Sam Lee", "Zoë Çelik"]

    taken = owner.put(f"/api/members/{sam_id}", json={"role_id": "viewer", "name": "JORDAN blake"})
    assert taken.status_code == 409
    recased = owner.put(f"/api/members/{sam_id}", json={"role_id": "viewer", "name": "sam lee"})
    assert recased.status_code == 200 and recased.json()["name"] == "sam lee"


def test_new_members_are_checked(owner: TestClient) -> None:
    twice = owner.post(
        "/api/members",
        json={"names": ["  Jo  ", "Sam", "jo", "JO"], "role_id": "editor"},
    )
    assert twice.status_code == 201
    assert [m["name"] for m in twice.json()] == ["Jo", "Sam"]
    for names in ([], [""], ["   "], ["x" * 161], [f"Person {n}" for n in range(51)]):
        refused = owner.post("/api/members", json={"names": names, "role_id": "viewer"})
        assert refused.status_code == 422, names
    longest = owner.post("/api/members", json={"names": ["x" * 160], "role_id": "viewer"})
    assert longest.status_code == 201
    unknown = owner.post("/api/members", json={"names": ["Kim"], "role_id": "nope"})
    assert unknown.status_code == 404
    assert list(listed(owner)) == ["Jo", "Sam", "x" * 160]


def test_members_are_listed_without_their_keys_and_their_acts_name_them(
    app: FastAPI, owner: TestClient, browser: TestClient
) -> None:
    admin_id, admin_key = add(owner, "Admin Person", "admin")
    _, key = add(owner, "Jo")
    text = owner.get("/api/members").text
    assert admin_key not in text and key not in text and "key_hash" not in text
    [row, _] = owner.get("/api/members").json()
    assert set(row) == {"id", "name", "role_id", "last_seen_at", "key_created_at", "created_at"}
    made = browser.post(
        "/api/members",
        headers=bearer(admin_key),
        json={"names": ["By Admin"], "role_id": "viewer"},
    )
    assert made.status_code == 201
    with transaction(app.state.database_url) as db:
        by_owner = audit.recent(db, f"member:{admin_id}")
        by_admin = audit.recent(db, f"member:{made.json()[0]['id']}")
    assert [(e["action"], e["member_id"]) for e in by_owner] == [("member.created", None)]
    assert [(e["action"], e["member_id"]) for e in by_admin] == [("member.created", admin_id)]
    assert json.loads(by_admin[0]["detail"]) == {"name": "By Admin", "role_id": "viewer"}


def test_members_and_roles_need_roles_manage(owner: TestClient, browser: TestClient) -> None:
    role_id = make_role(
        owner, "All but roles", *(p for p in everything() if p != RbacPermission.MANAGE)
    )
    _, key = add(owner, "Jo", role_id)
    sign_in(browser, key)
    assert browser.get("/api/members").status_code == 403
    body = {"names": ["Me"], "role_id": "admin"}
    assert browser.post("/api/members", json=body).status_code == 403
    assert browser.get("/api/roles").status_code == 403
    _, admin = add(owner, "Admin Person", "admin")
    assert browser.get("/api/members", headers=bearer(admin)).status_code == 200


# ── roles ────────────────────────────────────────────────────────────────────


def test_admin_editor_and_viewer_are_there_from_the_start(
    owner: TestClient, any_database: str
) -> None:
    """As revision 0017 writes them, less the permissions the registry doesn't list (a
    feature's that the project doesn't have). A permission added since, a feature's of the
    project's own too, is in none of them until a role is given it."""
    roles = {role["id"]: role for role in owner.get("/api/roles").json()}
    assert [role["name"] for role in roles.values()] == ["Admin", "Editor", "Viewer"]
    revision = ScriptDirectory.from_config(alembic_config(any_database)).get_revision("0017")
    written = {role_id: parse(permissions) for role_id, _, permissions in revision.module.ROLES}
    assert {role_id: set(role["permissions"]) for role_id, role in roles.items()} == written
    # Of the core's and Members and roles' own: Admin may do all of it, Editor all but
    # managing, and Viewer may look at everything ("<area>.view") and change nothing.
    ours = set(Permission) | set(RbacPermission)
    assert ours <= written["admin"]
    assert ours - written["editor"] == {
        P.PROVIDERS_MANAGE,
        P.MODELS_MANAGE,
        P.SETTINGS_EDIT,
        P.USAGE_MANAGE,
        RbacPermission.MANAGE,
        P.JOBS_MANAGE,
    }
    assert written["viewer"] & ours == {p for p in ours if p.endswith(".view")}
    assert all(role["members"] == 0 for role in roles.values())


def test_a_role_with_members_cant_be_deleted(owner: TestClient) -> None:
    member_id, _ = add(owner, "Jo", "editor")
    editor = next(r for r in owner.get("/api/roles").json() if r["id"] == "editor")
    assert editor["members"] == 1
    refused = owner.delete("/api/roles/editor")
    assert refused.status_code == 409
    assert refused.json() == {"detail": "Move its members to another role first."}
    remove(owner, member_id)
    assert owner.delete("/api/roles/editor").status_code == 204
    assert [r["id"] for r in owner.get("/api/roles").json()] == ["admin", "viewer"]


def test_role_writes_are_checked(app: FastAPI, owner: TestClient) -> None:
    created = owner.post(
        "/api/roles",
        json={"name": "Writers", "permissions": ["prompts.edit", "prompts.view", "prompts.edit"]},
    )
    assert created.status_code == 201
    role = created.json()
    assert role["permissions"] == ["prompts.view", "prompts.edit"]  # the registry's order
    assert role["members"] == 0
    taken = owner.post("/api/roles", json={"name": "Viewer", "permissions": []})
    assert taken.status_code == 409
    unknown = owner.post("/api/roles", json={"name": "Flyers", "permissions": ["widgets.fly"]})
    assert unknown.status_code == 422
    assert owner.put("/api/roles/nope", json={"name": "X", "permissions": []}).status_code == 404
    assert owner.delete("/api/roles/nope").status_code == 404
    catalog = owner.get("/api/roles/permissions").json()
    # Every permission there is, a feature's too, with the area and title the checklist shows.
    assert catalog == [
        {"permission": spec.permission, "area": spec.area, "title": spec.title}
        for spec in registry()
    ]
    assert catalog[0] == {"permission": "prompts.view", "area": "Prompts", "title": "View prompts"}
    roles_manage = {
        "permission": "roles.manage",
        "area": "Roles",
        "title": "Manage members and roles",
    }
    assert roles_manage in catalog
    with transaction(app.state.database_url) as db:
        actions = [e["action"] for e in audit.recent(db, f"role:{role['id']}")]
    assert actions == ["role.created"]


def test_a_permission_the_code_no_longer_lists_is_dropped(
    app: FastAPI, owner: TestClient, browser: TestClient
) -> None:
    role_id = make_role(owner, "Old", "prompts.view")
    _, key = add(owner, "Jo", role_id)
    with transaction(app.state.database_url) as db:
        db.execute(
            "UPDATE sys_roles SET permissions=? WHERE id=?",
            ('["prompts.view","widgets.fly"]', role_id),
        )
    old = next(r for r in owner.get("/api/roles").json() if r["id"] == role_id)
    assert old["permissions"] == ["prompts.view"]
    assert sign_in(browser, key)["permissions"] == ["prompts.view"]
