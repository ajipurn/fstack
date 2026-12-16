"""Recordings uploaded: audio or video as a raw body (`upload()` in lib/api.ts), streamed to
disk, then kept as a recording. Its router sits under /api/uploads/, where large bodies go,
and MAX_BODY_BYTES applies under its prefix alone (app/api/modules.py)."""

from fastapi import APIRouter, Request

from app.api.deps import Actor, DatabaseUrl, allowed
from app.api.routes._upload import MIB, Name, receive
from app.core.config import get_settings
from app.features.audio import service
from app.features.audio.lanes import DECODING
from app.features.audio.permissions import AudioPermission

router = APIRouter(prefix="/api/uploads/recordings", tags=["uploads"])
# The most a recording may be (APP_AUDIO_MAX_MB's ceiling); the route caps it at the setting.
MAX_BODY_BYTES = 2048 * MIB


@router.post("", status_code=201, dependencies=[allowed(AudioPermission.EDIT)])
async def recording(request: Request, actor: Actor, url: DatabaseUrl, name: Name = ""):
    """Audio or video to keep as a recording: its audio, decoded to mono FLAC. Decoded on
    audio's own threads, one upload of a person's at a time (lanes.py)."""
    path = await receive(request, get_settings().audio_max_mb * MIB)
    try:
        return await DECODING.run(
            request, actor, service.ingest, path, name=name, actor=actor, database_url=url
        )
    finally:
        path.unlink(missing_ok=True)
