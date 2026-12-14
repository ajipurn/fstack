"""Audio's job kind: `audio.transcribe` transcribes a recording (service.run_transcription)."""

from typing import Any

from app.core.exceptions import Unprocessable
from app.features.audio import service
from app.workers.handlers import JobContext


def transcribe(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"transcript_id": …}."""
    return service.run_transcription(payload, ctx)


def check_transcribe(payload: dict[str, Any]) -> None:
    if set(payload) != {"transcript_id"} or not isinstance(payload["transcript_id"], str):
        raise Unprocessable(
            'An audio.transcribe payload is {"transcript_id": …}; start transcriptions from Audio.'
        )


HANDLERS = {service.JOB_KIND: transcribe}
CHECKS = {service.JOB_KIND: check_transcribe}
