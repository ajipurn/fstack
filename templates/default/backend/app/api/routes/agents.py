from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor, allowed
from app.core.permissions import Permission
from app.schemas.models import AgentDecision, AgentRunCreate, AgentUpdate, AgentWrite
from app.services import agents, tools

router = APIRouter(prefix="/api/agents", tags=["agents"])
sessions_router = APIRouter(prefix="/api/agent-sessions", tags=["agents"])
runs_router = APIRouter(prefix="/api/agent-runs", tags=["agents"])


@router.get("/tools", dependencies=[allowed(Permission.AGENTS_VIEW)])
def list_tools(_: Actor):
    """Every tool an agent may be given; `read_only: false` ones wait for an approval."""
    return tools.public_list()


@router.get("", dependencies=[allowed(Permission.AGENTS_VIEW)])
def list_agents(db: DB, _: Actor):
    return agents.list_agents(db)


@router.post("", status_code=201, dependencies=[allowed(Permission.AGENTS_EDIT)])
def create_agent(body: AgentWrite, db: DB, actor: Actor):
    return agents.create(db, actor, body)


@router.get("/{agent_id}", dependencies=[allowed(Permission.AGENTS_VIEW)])
def get_agent(agent_id: str, db: DB, _: Actor):
    return agents.get(db, agent_id)


@router.put("/{agent_id}", dependencies=[allowed(Permission.AGENTS_EDIT)])
def update_agent(agent_id: str, body: AgentUpdate, db: DB, actor: Actor):
    return agents.update(db, actor, agent_id, body)


@router.delete("/{agent_id}", status_code=204, dependencies=[allowed(Permission.AGENTS_EDIT)])
def delete_agent(agent_id: str, db: DB, actor: Actor):
    agents.delete(db, actor, agent_id)


@router.get("/{agent_id}/sessions", dependencies=[allowed(Permission.AGENTS_VIEW)])
def list_sessions(
    agent_id: str,
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    """Newest first; `offset` pages, X-Total-Count says how many."""
    response.headers["X-Total-Count"] = str(agents.count_sessions(db, agent_id))
    return agents.list_sessions(db, agent_id, limit, offset)


@router.post("/{agent_id}/sessions", status_code=201, dependencies=[allowed(Permission.AGENTS_RUN)])
def start_session(agent_id: str, body: AgentRunCreate, db: DB, actor: Actor):
    """Start a session with its first input; the worker carries each turn on
    (`uv run tasks.py worker`)."""
    return agents.start_session(db, actor, agent_id, body)


@sessions_router.get("/{session_id}", dependencies=[allowed(Permission.AGENTS_VIEW)])
def get_session(session_id: str, db: DB, _: Actor):
    return agents.session_detail(db, session_id)


@sessions_router.delete(
    "/{session_id}", status_code=204, dependencies=[allowed(Permission.AGENTS_RUN)]
)
def delete_session(session_id: str, db: DB, actor: Actor):
    """With its runs; their calls stay in Usage. A turn still going is cancelled."""
    agents.delete_session(db, actor, session_id)


@sessions_router.post(
    "/{session_id}/runs", status_code=201, dependencies=[allowed(Permission.AGENTS_RUN)]
)
def send(session_id: str, body: AgentRunCreate, db: DB, actor: Actor):
    """The session's next turn; 409 while its last one hasn't finished."""
    return agents.send(db, actor, session_id, body)


@runs_router.get("/{run_id}", dependencies=[allowed(Permission.AGENTS_VIEW)])
def get_run(run_id: str, db: DB, _: Actor):
    return agents.run_detail(db, run_id)


@runs_router.post("/{run_id}/decision", dependencies=[allowed(Permission.AGENTS_RUN)])
def decide(run_id: str, body: AgentDecision, db: DB, actor: Actor):
    return agents.decide(db, actor, run_id, body.decision, body.reason)


@runs_router.post("/{run_id}/resume", dependencies=[allowed(Permission.AGENTS_RUN)])
def resume(run_id: str, db: DB, _: Actor):
    return agents.resume(db, run_id)


@runs_router.post("/{run_id}/cancel", dependencies=[allowed(Permission.AGENTS_RUN)])
def cancel(run_id: str, db: DB, _: Actor):
    return agents.cancel(db, run_id)
