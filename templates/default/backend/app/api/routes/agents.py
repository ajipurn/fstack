from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor
from app.schemas.models import AgentDecision, AgentRunCreate, AgentUpdate, AgentWrite
from app.services import agents, tools

router = APIRouter(prefix="/api/agents", tags=["agents"])
runs_router = APIRouter(prefix="/api/agent-runs", tags=["agents"])


@router.get("/tools")
def list_tools(_: Actor):
    """Every tool an agent may be given; `read_only: false` ones wait for an approval."""
    return tools.public_list()


@router.get("")
def list_agents(db: DB, _: Actor):
    return agents.list_agents(db)


@router.post("", status_code=201)
def create_agent(body: AgentWrite, db: DB, actor: Actor):
    return agents.create(db, actor, body)


@router.get("/{agent_id}")
def get_agent(agent_id: str, db: DB, _: Actor):
    return agents.get(db, agent_id)


@router.put("/{agent_id}")
def update_agent(agent_id: str, body: AgentUpdate, db: DB, actor: Actor):
    return agents.update(db, actor, agent_id, body)


@router.delete("/{agent_id}", status_code=204)
def delete_agent(agent_id: str, db: DB, actor: Actor):
    agents.delete(db, actor, agent_id)


@router.get("/{agent_id}/runs")
def list_runs(
    agent_id: str,
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    """Newest first; `offset` pages, X-Total-Count says how many."""
    response.headers["X-Total-Count"] = str(agents.count_runs(db, agent_id))
    return agents.list_runs(db, agent_id, limit, offset)


@router.post("/{agent_id}/runs", status_code=201)
def start_run(agent_id: str, body: AgentRunCreate, db: DB, actor: Actor):
    """Queue a run; the worker carries it on (`uv run tasks.py worker`)."""
    return agents.start(db, actor, agent_id, body)


@runs_router.get("/{run_id}")
def get_run(run_id: str, db: DB, _: Actor):
    return agents.run_detail(db, run_id)


@runs_router.post("/{run_id}/decision")
def decide(run_id: str, body: AgentDecision, db: DB, actor: Actor):
    return agents.decide(db, actor, run_id, body.decision, body.reason)


@runs_router.post("/{run_id}/resume")
def resume(run_id: str, db: DB, _: Actor):
    return agents.resume(db, run_id)


@runs_router.post("/{run_id}/cancel")
def cancel(run_id: str, db: DB, _: Actor):
    return agents.cancel(db, run_id)
