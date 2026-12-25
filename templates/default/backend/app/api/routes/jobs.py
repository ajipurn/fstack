from fastapi import APIRouter, Query

from app.api.deps import DB, Actor, allowed
from app.core.permissions import Permission
from app.schemas.models import JobCreate
from app.services import jobs

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("", dependencies=[allowed(Permission.JOBS_VIEW)])
def list_jobs(
    db: DB,
    _: Actor,
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    brief: bool = False,
):
    """The worker, and the jobs newest first: `limit` from `offset` of `total`. `brief` leaves
    out each job's `payload`, `result` and `lease_until`."""
    return {
        "worker": jobs.worker_status(db),
        "jobs": jobs.recent(db, limit, offset, brief=brief),
        "total": jobs.count(db),
    }


@router.post("", status_code=202, dependencies=[allowed(Permission.JOBS_MANAGE)])
def create_job(body: JobCreate, db: DB, actor: Actor):
    return jobs.submit(db, actor, body.kind, body.payload, priority=body.priority)


@router.get("/{job_id}", dependencies=[allowed(Permission.JOBS_VIEW)])
def get_job(job_id: str, db: DB, _: Actor):
    return jobs.get(db, job_id)


@router.post("/{job_id}/cancel", dependencies=[allowed(Permission.JOBS_MANAGE)])
def cancel_job(job_id: str, db: DB, _: Actor):
    return jobs.cancel(db, job_id)


@router.post("/{job_id}/retry", status_code=202, dependencies=[allowed(Permission.JOBS_MANAGE)])
def retry_job(job_id: str, db: DB, actor: Actor):
    """A new job with the same payload and priority."""
    return jobs.retry(db, actor, job_id)


@router.post("/{job_id}/requeue", status_code=202, dependencies=[allowed(Permission.JOBS_MANAGE)])
def requeue_job(job_id: str, db: DB, _: Actor):
    """The same job queued again: its id, calls and attempt count carry on. 409 while a
    job cancelled as it ran is still `stopping`."""
    return jobs.requeue(db, job_id)
