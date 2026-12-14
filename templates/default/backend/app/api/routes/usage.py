from datetime import date
from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.api.deps import DB, Actor, allowed
from app.core.exceptions import NotFound, Unprocessable
from app.core.permissions import Permission
from app.services import audit, calls

router = APIRouter(prefix="/api/usage", tags=["usage"])


@router.get("/summary", dependencies=[allowed(Permission.USAGE_VIEW)])
def summary(
    db: DB,
    _: Actor,
    days: int = Query(default=30, ge=1, le=365),
    start: date | None = None,
    end: date | None = None,
    provider: str = "",
    capability: str = "",
):
    """The last `days` days, or `start` to `end` (YYYY-MM-DD, whole days in the workspace's
    time zone, both included, 365 at most) in their place. `provider` (a provider id)
    narrows every figure to the calls made through it, `capability` (text, transcribe,
    speech) to the calls that did that."""
    if start is None and end is None:
        return calls.summary(db, days, provider_id=provider, capability=capability)
    if start is None or end is None:
        raise Unprocessable("Give both start and end, or neither.")
    if end < start:
        raise Unprocessable("end is before start.")
    if (end - start).days >= 365:
        raise Unprocessable("A range covers 365 days at most.")
    return calls.summary(db, (start, end), provider_id=provider, capability=capability)


@router.get("/calls", dependencies=[allowed(Permission.USAGE_VIEW)])
def recent_calls(
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    prompt: str = "",
    provider: str = "",
    status: str = "",
    before: str = "",
    capability: str = "",
    since: date | None = None,
    until: date | None = None,
):
    """Newest first. `offset` pages; X-Total-Count is how many match the filters.
    `since` and `until` (YYYY-MM-DD, both included) keep the calls made on those days and
    between them, in the workspace's time zone."""
    filters = {
        "prompt_key": prompt,
        "provider_id": provider,
        "status": status,
        "before": before,
        "capability": capability,
        "since": since,
        "until": until,
    }
    response.headers["X-Total-Count"] = str(calls.count(db, **filters))
    return calls.recent(db, limit=limit, offset=offset, **filters)


@router.get("/jobs", dependencies=[allowed(Permission.USAGE_VIEW)])
def job_usage(db: DB, _: Actor, ids: Annotated[list[str], Query(alias="id", max_length=200)]):
    """Calls, errors, tokens and cost per job (`?id=…&id=…`), every run of a job included.
    `cost_usd` is null when any of a job's calls is unpriced."""
    return calls.by_job(db, ids)


@router.delete("/calls", dependencies=[allowed(Permission.USAGE_MANAGE)])
def clear_calls(db: DB, actor: Actor):
    """Wipe usage history. Prompts, providers and prices stay."""
    deleted = calls.clear(db)
    audit.record(db, actor, "usage", "usage.cleared", {"calls": deleted})
    return {"deleted": deleted}


@router.get("/calls/{call_id}", dependencies=[allowed(Permission.USAGE_VIEW)])
def call_detail(call_id: str, db: DB, _: Actor):
    item = calls.detail(db, call_id)
    if not item:
        raise NotFound("Call not found.")
    return item
