"""Evals' API under /api/evals: the evals with their cases, and a run under
/api/evals/runs/{run_id}. A CSV file of cases goes to /api/uploads/evals (uploads.py)."""

from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor, allowed
from app.features.evals import service, trials
from app.features.evals.permissions import EvalPermission
from app.features.evals.schemas import CaseDelete, CaseWrite, EvalCreate, EvalUpdate, RunCreate

router = APIRouter(prefix="/api/evals", tags=["evals"])
VIEW = [allowed(EvalPermission.VIEW)]
EDIT = [allowed(EvalPermission.EDIT)]
RUN = [allowed(EvalPermission.RUN)]


@router.get("", dependencies=VIEW)
def list_evals(db: DB, _: Actor):
    return service.list_sets(db)


@router.post("", status_code=201, dependencies=EDIT)
def create(body: EvalCreate, db: DB, actor: Actor):
    return service.create(db, actor, body)


@router.get("/runs/{run_id}", dependencies=VIEW)
def get_run(run_id: str, db: DB, _: Actor):
    """Every candidate's score, and which checks each answer failed."""
    return trials.run_detail(db, run_id)


@router.get("/runs/{run_id}/cases/{case_id}", dependencies=VIEW)
def get_run_case(run_id: str, case_id: str, db: DB, _: Actor):
    """One case of the run, with every candidate's answer and verdicts in full."""
    return trials.case_detail(db, run_id, case_id)


@router.post("/runs/{run_id}/cancel", dependencies=RUN)
def cancel(run_id: str, db: DB, _: Actor):
    return trials.cancel(db, run_id)


@router.post("/runs/{run_id}/resume", dependencies=RUN)
def resume(run_id: str, db: DB, _: Actor):
    """Ask for the answers the run lacks: those that failed, and those it never got to."""
    return trials.resume(db, run_id)


@router.delete("/runs/{run_id}", status_code=204, dependencies=RUN)
def delete_run(run_id: str, db: DB, actor: Actor):
    """With its answers; its calls stay in Usage. A run still going is cancelled."""
    trials.delete(db, actor, run_id)


@router.get("/{set_id}", dependencies=VIEW)
def get(set_id: str, db: DB, _: Actor):
    return service.get(db, set_id)


@router.put("/{set_id}", dependencies=EDIT)
def update(set_id: str, body: EvalUpdate, db: DB, actor: Actor):
    return service.update(db, actor, set_id, body)


@router.delete("/{set_id}", status_code=204, dependencies=EDIT)
def delete(set_id: str, db: DB, actor: Actor):
    """With its cases and runs; the runs' calls stay in Usage."""
    service.delete(db, actor, set_id)


@router.get("/{set_id}/cases", dependencies=VIEW)
def list_cases(set_id: str, db: DB, _: Actor):
    """The start of each case's texts; one case has them whole."""
    return service.list_cases(db, set_id)


@router.post("/{set_id}/cases", status_code=201, dependencies=EDIT)
def add_case(set_id: str, body: CaseWrite, db: DB, _: Actor):
    [case_id] = service.add_cases(db, set_id, [body])
    return service.get_case(db, set_id, case_id)


@router.post("/{set_id}/cases/delete", status_code=204, dependencies=EDIT)
def delete_cases(set_id: str, body: CaseDelete, db: DB, _: Actor):
    """Several at once. Runs keep the cases they started with."""
    service.delete_cases(db, set_id, body.ids)


@router.get("/{set_id}/cases/{case_id}", dependencies=VIEW)
def get_case(set_id: str, case_id: str, db: DB, _: Actor):
    return service.get_case(db, set_id, case_id)


@router.put("/{set_id}/cases/{case_id}", dependencies=EDIT)
def update_case(set_id: str, case_id: str, body: CaseWrite, db: DB, _: Actor):
    return service.update_case(db, set_id, case_id, body)


@router.get("/{set_id}/runs", dependencies=VIEW)
def list_runs(
    set_id: str,
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=20, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    """Newest first; `offset` pages, X-Total-Count says how many."""
    response.headers["X-Total-Count"] = str(trials.count_runs(db, set_id))
    return trials.list_runs(db, set_id, limit, offset)


@router.post("/{set_id}/runs", status_code=201, dependencies=RUN)
def start(set_id: str, body: RunCreate, db: DB, actor: Actor):
    """Answer every case with every candidate; the worker does it (`uv run tasks.py worker`)."""
    return trials.start(db, actor, set_id, body)
