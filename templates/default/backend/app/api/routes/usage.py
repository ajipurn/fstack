from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import DB, Actor
from app.core.exceptions import NotFound
from app.services import audit, calls

router = APIRouter(prefix="/api/usage", tags=["usage"])


@router.get("/summary")
def summary(
    db: DB,
    _: Actor,
    days: int = Query(default=30, ge=1, le=365),
    provider: str = "",
    capability: str = "",
):
    """`provider` (a provider id) narrows every figure to the calls made through it,
    `capability` (text, transcribe, speech, image) to the calls that did that."""
    return calls.summary(db, days, provider_id=provider, capability=capability)


@router.get("/calls")
def recent_calls(
    db: DB,
    _: Actor,
    limit: int = Query(default=50, ge=1, le=200),
    prompt: str = "",
    provider: str = "",
    status: str = "",
    before: str = "",
    capability: str = "",
):
    return calls.recent(
        db,
        limit=limit,
        prompt_key=prompt,
        provider_id=provider,
        status=status,
        before=before,
        capability=capability,
    )


@router.get("/jobs")
def job_usage(db: DB, _: Actor, ids: Annotated[list[str], Query(alias="id", max_length=200)]):
    """Calls, errors, tokens and cost per job (`?id=…&id=…`), every run of a job included.
    `cost_usd` is null when any of a job's calls is unpriced."""
    return calls.by_job(db, ids)


@router.delete("/calls")
def clear_calls(db: DB, actor: Actor):
    """Wipe usage history. Prompts, providers and prices stay."""
    deleted = calls.clear(db)
    audit.record(db, actor, "usage", "usage.cleared", {"calls": deleted})
    return {"deleted": deleted}


@router.get("/calls/{call_id}")
def call_detail(call_id: str, db: DB, _: Actor):
    item = calls.detail(db, call_id)
    if not item:
        raise NotFound("Call not found.")
    return item
