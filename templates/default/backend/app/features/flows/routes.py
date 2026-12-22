"""Flows' API under /api/flows: the catalog, a flow's graph and runs, and a run under
/api/flows/runs/{run_id}."""

from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor, allowed
from app.features.flows import service
from app.features.flows.permissions import FlowPermission
from app.features.flows.schemas import FlowRunCreate

router = APIRouter(prefix="/api/flows", tags=["flows"])


@router.get("", dependencies=[allowed(FlowPermission.VIEW)])
def list_flows(db: DB, _: Actor):
    """The flows (catalog.FLOWS), each with its input's JSON schema."""
    return service.list_flows(db)


@router.get("/runs", dependencies=[allowed(FlowPermission.VIEW)])
def list_runs(
    db: DB,
    _: Actor,
    response: Response,
    flow: str | None = Query(default=None, max_length=80),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    """Newest first, every flow's or `flow`'s; `offset` pages, X-Total-Count says how many."""
    response.headers["X-Total-Count"] = str(service.count_runs(db, flow))
    return service.list_runs(db, flow, limit, offset)


@router.get("/runs/{run_id}", dependencies=[allowed(FlowPermission.VIEW)])
def get_run(run_id: str, db: DB, _: Actor):
    return service.run_detail(db, run_id)


@router.get("/{name}/graph", dependencies=[allowed(FlowPermission.VIEW)])
def get_graph(name: str, _: Actor):
    """The flow's nodes and edges (`when`: what a condition returns to take the edge), as
    its code has them now; null when they can't be read. A run keeps its own."""
    return service.flow_graph(name)


@router.post("/{name}/runs", status_code=201, dependencies=[allowed(FlowPermission.RUN)])
def start(name: str, body: FlowRunCreate, db: DB, actor: Actor):
    """Run the flow on `input` (422 when its flow's model refuses it); the worker runs it
    (`uv run tasks.py worker`)."""
    return service.start(db, actor, name, body)


@router.post("/runs/{run_id}/cancel", dependencies=[allowed(FlowPermission.RUN)])
def cancel(run_id: str, db: DB, _: Actor):
    return service.cancel(db, run_id)


@router.post("/runs/{run_id}/resume", dependencies=[allowed(FlowPermission.RUN)])
def resume(run_id: str, db: DB, _: Actor):
    """A failed or stopped run carries on: the nodes that finished aren't run again."""
    return service.resume(db, run_id)


@router.delete("/runs/{run_id}", status_code=204, dependencies=[allowed(FlowPermission.RUN)])
def delete(run_id: str, db: DB, actor: Actor):
    """With its checkpoints; its calls stay in Usage. A run still going is cancelled."""
    service.delete(db, actor, run_id)
