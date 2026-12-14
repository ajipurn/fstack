"""Uploads: raw request bodies (the file's bytes, `upload()` in lib/api.ts), streamed to
disk. This prefix alone takes large bodies; its routes have no body parameter, so a
request without the access key is refused before its body is read."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Query, Request

from app.api.deps import Actor, DatabaseUrl, allowed
from app.api.routes._upload import MIB, receive
from app.core.config import get_settings
from app.core.permissions import Permission
from app.services import audio, files

router = APIRouter(prefix="/api/uploads", tags=["uploads"])
# The most any upload here may be (APP_AUDIO_MAX_MB's ceiling); each route caps its own.
MAX_BODY_BYTES = 2048 * MIB

Name = Annotated[str, Query(max_length=255)]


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


@router.post("/recordings", status_code=201, dependencies=[allowed(Permission.AUDIO_EDIT)])
async def recording(request: Request, actor: Actor, url: DatabaseUrl, name: Name = ""):
    """Audio or video to keep as a recording: its audio, decoded to mono FLAC."""
    path = await receive(request, get_settings().audio_max_mb * MIB)
    try:
        return await asyncio.to_thread(audio.ingest, path, name=name, actor=actor, database_url=url)
    finally:
        path.unlink(missing_ok=True)
