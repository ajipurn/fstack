"""Agents' routes need its own permissions (app/features/agents/permissions.py) and answer by
them, a role that may run agents may send them images, and the roles every database starts
with hold them as revision 0014 wrote them."""

from fastapi.testclient import TestClient

from app.features.agents.permissions import AgentPermission
from tests.test_permissions import Table, answers_by, member_key, needs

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
    database: str,
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE | ATTACHING)
        key = member_key(api, [A.RUN])
        refused = api.get("/api/agents", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't view agents and their sessions."}
        viewer = member_key(api, [A.VIEW])
        either = api.delete("/api/files/x", headers={"Authorization": f"Bearer {viewer}"})
        assert either.json() == {
            "detail": "Your role can't use the Playground or run agents and approve their calls."
        }


def test_the_roles_checklist_shows_agents_permissions(client: TestClient) -> None:
    catalog = client.get("/api/roles/permissions").json()
    assert [entry for entry in catalog if entry["area"] == "Agents"] == [
        {"permission": "agents.view", "area": "Agents", "title": "View agents and their sessions"},
        {"permission": "agents.edit", "area": "Agents", "title": "Create, edit and delete agents"},
        {
            "permission": "agents.run",
            "area": "Agents",
            "title": "Run agents and approve their calls",
        },
    ]


def test_the_roles_every_database_starts_with_hold_agents_permissions(
    client: TestClient,
) -> None:
    roles = {role["id"]: set(role["permissions"]) for role in client.get("/api/roles").json()}
    agents = {A.VIEW, A.EDIT, A.RUN}
    assert roles["admin"] & agents == agents
    assert roles["editor"] & agents == agents
    assert roles["viewer"] & agents == {A.VIEW}
