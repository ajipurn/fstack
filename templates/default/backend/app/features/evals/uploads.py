"""Cases uploaded: a CSV file as a raw body (`upload()` in lib/api.ts)."""

import asyncio

from fastapi import APIRouter, Request

from app.api.deps import Actor, DatabaseUrl, allowed
from app.api.routes._upload import MIB, receive
from app.db.session import transaction
from app.features.evals import service
from app.features.evals.permissions import EvalPermission

router = APIRouter(prefix="/api/uploads/evals", tags=["uploads"])
MAX_BODY_BYTES = 20 * MIB


@router.post("/{set_id}/cases", status_code=201, dependencies=[allowed(EvalPermission.EDIT)])
async def cases(set_id: str, request: Request, _: Actor, url: DatabaseUrl):
    """Add a CSV file's cases to the eval: all of them, or none (422 says what is off)."""
    path = await receive(request, MAX_BODY_BYTES)

    def read() -> dict[str, int]:
        with transaction(url) as db:
            return {"added": service.import_cases(db, set_id, path)}

    try:
        return await asyncio.to_thread(read)
    finally:
        path.unlink(missing_ok=True)
