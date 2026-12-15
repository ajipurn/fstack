"""Agents' routes need its own permissions (app/features/agents/permissions.py) and answer by
them, and a role that may run agents may send them images."""

from fastapi.testclient import TestClient

from app.core.permissions import Spec, registry
from app.features.agents.permissions import AgentPermission
from tests.keys import key_for
from tests.test_permissions import Table, answers_by, needs

A = AgentPermission
TABLE: Table = {
    ("GET", "/api/agents/tools"): (A.VIEW,),
    ("GET", "/api/agents"): (A.VIEW,),
    ("POST", "/api/agents"): (A.EDIT,),
    ("GET", "/api/agents/{agent_id}"): (A.VIEW,),
    ("PUT", "/api/agents/{agent_id}"): (A.EDIT,),
    ("DELETE", "/api/agents/{agent_id}"): (A.EDIT,),
    ("GET", "/api/agents/{agent_id}/sessions"): (A.VIEW,),
    ("POST", "/api/agents/{agent_id}/sessions"): (A.RUN,),
    ("GET", "/api/agent-sessions/{session_id}"): (A.VIEW,),
    ("DELETE", "/api/agent-sessions/{session_id}"): (A.RUN,),
    ("POST", "/api/agent-sessions/{session_id}/runs"): (A.RUN,),
    ("GET", "/api/agent-runs/{run_id}"): (A.VIEW,),
    ("POST", "/api/agent-runs/{run_id}/decision"): (A.RUN,),
    ("POST", "/api/agent-runs/{run_id}/resume"): (A.RUN,),
    ("POST", "/api/agent-runs/{run_id}/cancel"): (A.RUN,),
}
# The core's routes for the images sent with a message: running agents opens them too.
ATTACHING: Table = {
    ("POST", "/api/uploads/attachments"): (A.RUN,),
    ("DELETE", "/api/files/{file_id}"): (A.RUN,),
}


def test_agents_routes_need_what_the_table_says(database: str) -> None:
    declared, wanted = needs(database, TABLE)
    assert declared == wanted
    declared, _ = needs(database, ATTACHING)
    assert all(A.RUN in need for need in declared.values())


def test_a_role_without_agents_permission_gets_403_and_one_with_it_gets_through(
    database: str, keyring: None
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE | ATTACHING)
        key = key_for([A.RUN])
        refused = api.get("/api/agents", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't view agents and their sessions."}
        viewer = key_for([A.VIEW])
        either = api.delete("/api/files/x", headers={"Authorization": f"Bearer {viewer}"})
        assert either.json() == {
            "detail": "Your role can't use the Playground or run agents and approve their calls."
        }


def test_agents_permissions_join_the_registry_in_the_agents_area() -> None:
    """With the titles a role's checklist and a 403 show; running agents attaches."""
    assert [spec for spec in registry() if spec.area == "Agents"] == [
        Spec("agents.view", "Agents", "View agents and their sessions"),
        Spec("agents.edit", "Agents", "Create, edit and delete agents"),
        Spec("agents.run", "Agents", "Run agents and approve their calls", attaches=True),
    ]
