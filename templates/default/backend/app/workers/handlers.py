"""Job handlers: kind → callable(payload, context) -> JSON-serialisable result.

Handlers run outside any transaction and may take minutes. Raise to fail the
job; the message is stored on the job row (keep it secret-free). Raise
`Cancelled` to end it as cancelled instead. `ctx.progress(done, total, message)`
shows how far it got while it runs.

A handler that writes rows of its own records its success in that same
transaction with `ctx.finish(db, result)` and returns what that returns: the rows
and the outcome commit together, or neither does when the job was cancelled or
interrupted meanwhile. A requeued job (`jobs.requeue`) runs again under its id,
so a handler that keeps its work under `ctx.job_id` can skip what is done: a job
cancelled while it runs can only be requeued once that run has returned, so two
runs of one job never overlap. Check `ctx.lost()` between steps and stop when it
is True.

CHECKS validate a payload submitted over the API before it is queued, so a bad
one is rejected with 422 instead of failing later in the worker.

Add the project's own kinds to HANDLERS and CHECKS below. A module's go in
`app/workers/handlers_<m>.py` (app.core.discover), in HANDLERS and CHECKS dicts of its
own: it may import JobContext from here and any service. The jobs service and the
worker read `registered()`: these, with every module's merged in.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, NamedTuple

from pydantic import ValidationError

from app.core.discover import collect
from app.core.exceptions import Cancelled, Unprocessable
from app.db.session import Connection
from app.schemas.models import RunPrompt
from app.services import runs

# Returned by a handler that recorded its outcome itself (JobContext.finish).
FINISHED = object()


def _unreported(done: int, total: int | None = None, message: str = "") -> None:
    """Outside a worker (a test, a script) progress goes nowhere."""


def _nothing_pending() -> dict[str, Any] | None:
    return None


@dataclass(frozen=True)
class JobContext:
    job_id: str
    database_url: str
    user_id: str | None
    lost: Callable[[], bool]  # True once the lease is gone — stop early, don't write
    lease_token: str = ""
    report: Callable[[int, int | None, str], None] = _unreported
    # The last report the worker hasn't written yet (held back by its once-a-second limit).
    pending_progress: Callable[[], dict[str, Any] | None] = _nothing_pending

    def progress(self, done: int, total: int | None = None, message: str = "") -> None:
        """How far the job got: `done` of `total` steps (None while unknown) and a short
        note, shown with the job while it runs. Call it as often as you like, between your
        own transactions: the worker writes it in one of its own, at most once a second."""
        self.report(done, total, message)

    def finish(self, db: Connection, result: Any = None) -> object:
        """Record success, with the last progress reported, in the transaction that writes
        the job's own rows, so they commit together. Raises Cancelled (rolling those rows
        back) when the job is no longer this worker's. Return what it returns from the
        handler."""
        from app.services import jobs  # jobs imports this module

        last = self.pending_progress()
        if not jobs.finish(db, self.job_id, self.lease_token, result=result, progress=last):
            raise Cancelled("The job was cancelled or interrupted; nothing was saved.")
        return FINISHED


def llm_run(payload: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    """Payload = a RunPrompt: {prompt_key, variables, provider_id, model, …}."""
    result = runs.run(
        RunPrompt.model_validate(payload),
        database_url=ctx.database_url,
        source="job",
        user_id=ctx.user_id,
        job_id=ctx.job_id,
        stop=ctx.lost,  # cancelled (or lease lost): no new request or retry starts
    )
    return result.public()


def check_llm_run(payload: dict[str, Any]) -> None:
    try:
        RunPrompt.model_validate(payload)
    except ValidationError as exc:
        fields = ", ".join(".".join(str(p) for p in err["loc"]) for err in exc.errors())
        raise Unprocessable(f"Invalid llm.run payload: {fields}.") from None


def agent_run(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"run_id": …}: carry an agent run on (services/agents.advance)."""
    from app.services import agents  # agents imports the jobs service, which imports this

    return agents.advance(payload, ctx)


def check_agent_run(payload: dict[str, Any]) -> None:
    if set(payload) != {"run_id"} or not isinstance(payload["run_id"], str):
        raise Unprocessable('An agent.run payload is {"run_id": …}; start runs from Agents.')


def audio_transcribe(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"transcript_id": …}: transcribe a recording (services/audio)."""
    from app.services import audio  # audio imports the jobs service, which imports this

    return audio.run_transcription(payload, ctx)


def check_audio_transcribe(payload: dict[str, Any]) -> None:
    if set(payload) != {"transcript_id"} or not isinstance(payload["transcript_id"], str):
        raise Unprocessable(
            'An audio.transcribe payload is {"transcript_id": …}; start transcriptions from Audio.'
        )


HANDLERS: dict[str, Callable[[dict[str, Any], JobContext], Any]] = {
    "llm.run": llm_run,
    "agent.run": agent_run,
    "audio.transcribe": audio_transcribe,
}

CHECKS: dict[str, Callable[[dict[str, Any]], None]] = {
    "llm.run": check_llm_run,
    "agent.run": check_agent_run,
    "audio.transcribe": check_audio_transcribe,
}


class Registered(NamedTuple):
    handlers: dict[str, Callable[[dict[str, Any], JobContext], Any]]
    checks: dict[str, Callable[[dict[str, Any]], None]]


def registered() -> Registered:
    """HANDLERS and CHECKS with every handlers_<m> module's merged in; a kind two of them
    define fails here. Merged when called, never at import: services.jobs imports this
    module, and a module's handlers import services, so merging while this module loads
    would meet a half-loaded services.jobs. Modules are imported on the first call only
    (discover.modules is cached); the API and the worker call it as they start, so a
    broken module stops them there instead of failing its first job."""
    return Registered(
        collect(HANDLERS, "app.workers", "handlers_", "HANDLERS"),
        collect(CHECKS, "app.workers", "handlers_", "CHECKS", optional=True),
    )
