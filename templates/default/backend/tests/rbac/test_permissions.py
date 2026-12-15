"""Members and roles' routes need roles.manage (app/features/rbac/permissions.py) and answer
by it."""

from fastapi.testclient import TestClient

from app.features.rbac.permissions import RbacPermission
from tests.keys import key_for
from tests.test_permissions import Table, answers_by, needs

MANAGE = (RbacPermission.MANAGE,)
TABLE: Table = {
    ("GET", "/api/roles/permissions"): MANAGE,
    ("GET", "/api/roles"): MANAGE,
    ("POST", "/api/roles"): MANAGE,
    ("PUT", "/api/roles/{role_id}"): MANAGE,
    ("DELETE", "/api/roles/{role_id}"): MANAGE,
    ("GET", "/api/members"): MANAGE,
    ("POST", "/api/members"): MANAGE,
    ("PUT", "/api/members/{member_id}"): MANAGE,
    ("DELETE", "/api/members/{member_id}"): MANAGE,
    ("POST", "/api/members/{member_id}/key"): MANAGE,
}


def test_members_and_roles_routes_need_what_the_table_says(database: str) -> None:
    declared, wanted = needs(database, TABLE)
    assert declared == wanted


def test_a_role_without_roles_manage_gets_403_and_one_with_it_gets_through(
    database: str, keyring: None
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE)
        key = key_for(["prompts.view"])
        refused = api.get("/api/members", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't manage members and roles."}
