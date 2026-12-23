"""Evals' routes need its own permissions (app/features/evals/permissions.py) and answer by
them."""

from fastapi.testclient import TestClient

from app.core.permissions import registry
from app.features.evals.permissions import EvalPermission
from tests.test_permissions import Table, answers_by, needs

E = EvalPermission
TABLE: Table = {
    ("GET", "/api/evals"): (E.VIEW,),
    ("POST", "/api/evals"): (E.EDIT,),
    ("GET", "/api/evals/{set_id}"): (E.VIEW,),
    ("PUT", "/api/evals/{set_id}"): (E.EDIT,),
    ("DELETE", "/api/evals/{set_id}"): (E.EDIT,),
    ("GET", "/api/evals/{set_id}/cases"): (E.VIEW,),
    ("POST", "/api/evals/{set_id}/cases"): (E.EDIT,),
    ("POST", "/api/evals/{set_id}/cases/delete"): (E.EDIT,),
    ("GET", "/api/evals/{set_id}/cases/{case_id}"): (E.VIEW,),
    ("PUT", "/api/evals/{set_id}/cases/{case_id}"): (E.EDIT,),
    ("POST", "/api/uploads/evals/{set_id}/cases"): (E.EDIT,),
    ("GET", "/api/evals/{set_id}/runs"): (E.VIEW,),
    ("POST", "/api/evals/{set_id}/runs"): (E.RUN,),
    ("GET", "/api/evals/runs/{run_id}"): (E.VIEW,),
    ("GET", "/api/evals/runs/{run_id}/cases/{case_id}"): (E.VIEW,),
    ("POST", "/api/evals/runs/{run_id}/cancel"): (E.RUN,),
    ("POST", "/api/evals/runs/{run_id}/resume"): (E.RUN,),
    ("DELETE", "/api/evals/runs/{run_id}"): (E.RUN,),
}


def test_evals_routes_need_what_the_table_says(database: str) -> None:
    declared, wanted = needs(database, TABLE)
    assert declared == wanted


def test_a_role_without_evals_permissions_gets_403_and_one_with_them_gets_through(
    database: str, keyring: None
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE)


def test_evals_permissions_join_the_registry_in_the_evals_area() -> None:
    assert [spec.permission for spec in registry() if spec.area == "Evals"] == list(E)
