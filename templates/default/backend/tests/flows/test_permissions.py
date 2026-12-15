"""Flows' routes need its own permissions (app/features/flows/permissions.py) and answer by
them."""

from fastapi.testclient import TestClient

from app.core.permissions import Spec, registry
from app.features.flows.permissions import FlowPermission
from tests.keys import key_for
from tests.test_permissions import Table, answers_by, needs

F = FlowPermission
TABLE: Table = {
    ("GET", "/api/flows"): (F.VIEW,),
    ("GET", "/api/flows/runs"): (F.VIEW,),
    ("GET", "/api/flows/runs/{run_id}"): (F.VIEW,),
    ("POST", "/api/flows/{name}/runs"): (F.RUN,),
    ("POST", "/api/flows/runs/{run_id}/cancel"): (F.RUN,),
    ("POST", "/api/flows/runs/{run_id}/resume"): (F.RUN,),
    ("DELETE", "/api/flows/runs/{run_id}"): (F.RUN,),
}


def test_flows_routes_need_what_the_table_says(database: str) -> None:
    declared, wanted = needs(database, TABLE)
    assert declared == wanted


def test_a_role_without_flows_permission_gets_403_and_one_with_it_gets_through(
    database: str, keyring: None
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE)
        key = key_for([F.RUN])
        refused = api.get("/api/flows", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't view flows and their runs."}


def test_flows_permissions_join_the_registry_in_the_flows_area() -> None:
    """With the titles a role's checklist and a 403 show."""
    assert [spec for spec in registry() if spec.area == "Flows"] == [
        Spec("flows.view", "Flows", "View flows and their runs"),
        Spec("flows.run", "Flows", "Run flows, and cancel, resume and delete their runs"),
    ]
