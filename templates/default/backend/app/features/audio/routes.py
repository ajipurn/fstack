import asyncio
import threading

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import JSONResponse

from app.api.deps import DB, Actor, DatabaseUrl, allowed
from app.core.exceptions import Cancelled
from app.db.session import transaction
from app.features.audio import service
from app.features.audio.lanes import SPEAKING
from app.features.audio.permissions import AudioPermission
from app.features.audio.schemas import SpeechCreate, TranscriptionCreate
from app.services import files

router = APIRouter(prefix="/api/audio", tags=["audio"])


@router.get("/recordings", dependencies=[allowed(AudioPermission.VIEW)])
def list_recordings(
    db: DB,
    _: Actor,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    before: str = "",
):
    """Newest first; `offset` pages, X-Total-Count says how many. Upload one with POST
    /api/uploads/recordings."""
    response.headers["X-Total-Count"] = str(service.count_recordings(db, before))
    return service.list_recordings(db, limit, before, offset)


@router.get("/recordings/{recording_id}", dependencies=[allowed(AudioPermission.VIEW)])
def get_recording(recording_id: str, db: DB, _: Actor):
    return service.get(db, recording_id)


@router.get("/recordings/{recording_id}/waveform", dependencies=[allowed(AudioPermission.VIEW)])
def waveform(
    recording_id: str, db: DB, _: Actor, buckets: int = Query(default=200, ge=16, le=1000)
):
    """Loudness per bar, 0–1. A recording's audio never changes, so neither does this."""
    return JSONResponse(
        service.waveform(db, recording_id, buckets),
        headers={"Cache-Control": "private, max-age=86400, immutable"},
    )


@router.delete(
    "/recordings/{recording_id}", status_code=204, dependencies=[allowed(AudioPermission.EDIT)]
)
def delete_recording(recording_id: str, url: DatabaseUrl, actor: Actor) -> None:
    """Its transcripts go with it; its file's bytes once that has committed."""
    with transaction(url) as db:
        stored = service.delete(db, actor, recording_id)
    files.discard(stored)


@router.post(
    "/recordings/{recording_id}/transcriptions",
    status_code=201,
    dependencies=[allowed(AudioPermission.EDIT)],
)
def transcribe(recording_id: str, body: TranscriptionCreate, db: DB, actor: Actor):
    """Queue a transcription; the worker makes it (`uv run tasks.py worker`)."""
    return service.start_transcription(db, actor, recording_id, body)


@router.get(
    "/recordings/{recording_id}/transcriptions", dependencies=[allowed(AudioPermission.VIEW)]
)
def list_transcriptions(recording_id: str, db: DB, _: Actor):
    return service.list_transcripts(db, recording_id)


@router.get("/transcriptions/{transcript_id}", dependencies=[allowed(AudioPermission.VIEW)])
def get_transcription(transcript_id: str, db: DB, _: Actor):
    return service.transcript(db, transcript_id)


@router.post("/transcriptions/{transcript_id}/resume", dependencies=[allowed(AudioPermission.EDIT)])
def resume_transcription(transcript_id: str, db: DB, _: Actor):
    """Requeue a transcription whose job stopped part-way; it carries on after the parts
    it finished."""
    return service.resume(db, transcript_id)


@router.post("/speech", status_code=201, dependencies=[allowed(AudioPermission.EDIT)])
async def speech(body: SpeechCreate, request: Request, url: DatabaseUrl, actor: Actor):
    """Speech made while the request waits, kept as a recording. Closing the request stops
    it: no new provider request or retry starts (one already sent finishes, and is kept).
    Made on audio's own threads, one request of a person's at a time (lanes.py)."""
    stop = threading.Event()
    work = asyncio.ensure_future(
        SPEAKING.run(
            request,
            actor,
            service.speak,
            body,
            actor=actor,
            database_url=url,
            source="dashboard" if actor["id"] == "dashboard" else "api",
            stop=stop.is_set,
        )
    )
    work.add_done_callback(lambda done: done.cancelled() or done.exception())
    while True:
        finished, _ = await asyncio.wait({work}, timeout=0.25)
        if finished:
            return work.result()
        if await request.is_disconnected():
            stop.set()
            raise Cancelled("Speech stopped.")
