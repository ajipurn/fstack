from fastapi import APIRouter

from app.api.deps import DB, Actor
from app.schemas.models import JobCreate
from app.services import jobs

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("")
def list_jobs(db: DB, _: Actor):
    return {"worker": jobs.worker_status(db), "jobs": jobs.recent(db)}


@router.post("", status_code=202)
def create_job(body: JobCreate, db: DB, actor: Actor):
    return jobs.submit(db, actor, body.kind, body.payload, priority=body.priority)


@router.get("/{job_id}")
def get_job(job_id: str, db: DB, _: Actor):
    return jobs.get(db, job_id)


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str, db: DB, _: Actor):
    return jobs.cancel(db, job_id)


@router.post("/{job_id}/retry", status_code=202)
def retry_job(job_id: str, db: DB, actor: Actor):
    """A new job with the same payload and priority."""
    return jobs.retry(db, actor, job_id)


@router.post("/{job_id}/requeue", status_code=202)
def requeue_job(job_id: str, db: DB, _: Actor):
    """The same job queued again: its id, calls and attempt count carry on. 409 while a
    job cancelled as it ran is still `stopping`."""
    return jobs.requeue(db, job_id)
