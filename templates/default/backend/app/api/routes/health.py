import time

from fastapi import APIRouter, Request

from app.api.deps import DB, signed_in
from app.core.config import get_settings
from app.services import jobs

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
def health(request: Request, db: DB):
    """A probe: it fails when the database does. Only a signed-in caller (the dashboard's
    session or the bearer key) also sees the environment, the workers and the queue."""
    started = time.monotonic()
    db.execute("SELECT 1")
    database_ms = round((time.monotonic() - started) * 1000, 1)
    if not signed_in(request, db):
        return {"status": "ok"}
    return {
        "status": "ok",
        "service": get_settings().app_name,
        "environment": get_settings().environment,
        "database_ms": database_ms,
        "worker": jobs.worker_status(db),
    }
