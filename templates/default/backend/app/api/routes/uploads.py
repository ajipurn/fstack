"""Uploads: raw request bodies (the file's bytes, `upload()` in lib/api.ts), streamed to
disk. Large bodies are only taken under /api/uploads/: here, and a feature's own uploads
(app/features/<f>/uploads.py, prefixed /api/uploads/<x>, under their own MAX_BODY_BYTES).
These routes have no body parameter, so a request without the access key is refused
before its body is read."""

import asyncio

from fastapi import APIRouter, Request

from app.api.deps import Actor, DatabaseUrl, allowed
from app.api.routes._upload import MIB, Name, receive
from app.core.config import get_settings
from app.core.permissions import Permission
from app.services import files

router = APIRouter(prefix="/api/uploads", tags=["uploads"])
# The most an upload here may be (APP_IMAGE_MAX_MB's ceiling); each route caps its own.
MAX_BODY_BYTES = 100 * MIB


@router.post(
    "/attachments",
    status_code=201,
    dependencies=[allowed(Permission.PLAYGROUND_USE, Permission.AGENTS_RUN)],
)
async def attachment(request: Request, actor: Actor, url: DatabaseUrl, name: Name = ""):
    """An image to send to a model with a message (PNG, JPEG, GIF, WebP)."""
    path = await receive(request, get_settings().image_max_mb * MIB)
    try:
        return await asyncio.to_thread(
            files.store,
            path,
            purpose="attachment",
            filename=name,
            accept=files.IMAGES,
            actor=actor,
            database_url=url,
        )
    finally:
        path.unlink(missing_ok=True)
