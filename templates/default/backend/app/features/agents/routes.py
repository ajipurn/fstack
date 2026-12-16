"""Agents' API: the agents under /api/agents, a session under /api/agent-sessions and a run
under /api/agent-runs, as before Agents was a feature. One router holds them, so its prefix
is /api and each path names its part."""

from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor, allowed
from app.features.agents import service
from app.features.agents.permissions import AgentPermission
from app.features.agents.schemas import AgentDecision, AgentRunCreate, AgentUpdate, AgentWrite
from app.services import tools

router = APIRouter(prefix="/api", tags=["agents"])


@router.get("/agents/tools", dependencies=[allowed(AgentPermission.VIEW)])
def list_tools(_: Actor):
    """Every tool an agent may be given; `read_only: false` ones wait for an approval."""
    return tools.public_list()


@router.get("/agents", dependencies=[allowed(AgentPermission.VIEW)])
def list_agents(db: DB, _: Actor):
    return service.list_agents(db)


@router.post("/agents", status_code=201, dependencies=[allowed(AgentPermission.EDIT)])
def create_agent(body: AgentWrite, db: DB, actor: Actor):
    return service.create(db, actor, body)


@router.get("/agents/{agent_id}", dependencies=[allowed(AgentPermission.VIEW)])
def get_agent(agent_id: str, db: DB, _: Actor):
    return service.get(db, agent_id)


@router.put("/agents/{agent_id}", dependencies=[allowed(AgentPermission.EDIT)])
def update_agent(agent_id: str, body: AgentUpdate, db: DB, actor: Actor):
    return service.update(db, actor, agent_id, body)


@router.delete("/agents/{agent_id}", status_code=204, dependencies=[allowed(AgentPermission.EDIT)])
def delete_agent(agent_id: str, db: DB, actor: Actor):
    service.delete(db, actor, agent_id)


@router.get("/agents/{agent_id}/sessions", dependencies=[allowed(AgentPermission.VIEW)])
def list_sessions(
    agent_id: str,
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    """Newest first; `offset` pages, X-Total-Count says how many."""
    response.headers["X-Total-Count"] = str(service.count_sessions(db, agent_id))
    return service.list_sessions(db, agent_id, limit, offset)


@router.post(
    "/agents/{agent_id}/sessions", status_code=201, dependencies=[allowed(AgentPermission.RUN)]
)
def start_session(agent_id: str, body: AgentRunCreate, db: DB, actor: Actor):
    """Start a session with its first input; the worker carries each turn on
    (`uv run tasks.py worker`)."""
    return service.start_session(db, actor, agent_id, body)


@router.get("/agent-sessions/{session_id}", dependencies=[allowed(AgentPermission.VIEW)])
def get_session(session_id: str, db: DB, _: Actor):
    return service.session_detail(db, session_id)


@router.delete(
    "/agent-sessions/{session_id}", status_code=204, dependencies=[allowed(AgentPermission.RUN)]
)
def delete_session(session_id: str, db: DB, actor: Actor):
    """With its runs; their calls stay in Usage. A turn still going is cancelled."""
    service.delete_session(db, actor, session_id)


@router.post(
    "/agent-sessions/{session_id}/runs",
    status_code=201,
    dependencies=[allowed(AgentPermission.RUN)],
)
def send(session_id: str, body: AgentRunCreate, db: DB, actor: Actor):
    """The session's next turn; 409 while its last one hasn't finished."""
    return service.send(db, actor, session_id, body)


@router.get("/agent-runs/{run_id}", dependencies=[allowed(AgentPermission.VIEW)])
def get_run(run_id: str, db: DB, _: Actor):
    return service.run_detail(db, run_id)


@router.post("/agent-runs/{run_id}/decision", dependencies=[allowed(AgentPermission.RUN)])
def decide(run_id: str, body: AgentDecision, db: DB, actor: Actor):
    return service.decide(db, actor, run_id, body.decision, body.reason, label=body.approval_label)


@router.post("/agent-runs/{run_id}/resume", dependencies=[allowed(AgentPermission.RUN)])
def resume(run_id: str, db: DB, _: Actor):
    return service.resume(db, run_id)


@router.post("/agent-runs/{run_id}/cancel", dependencies=[allowed(AgentPermission.RUN)])
def cancel(run_id: str, db: DB, _: Actor):
    return service.cancel(db, run_id)
