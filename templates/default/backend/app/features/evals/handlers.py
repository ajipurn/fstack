"""Evals' job kind: `eval.run` answers and grades what a run still lacks (trials.advance)."""

from typing import Any

from app.core.exceptions import Unprocessable
from app.features.evals import trials
from app.workers.handlers import JobContext


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"run_id": …}."""
    return trials.advance(payload, ctx)


def check_advance(payload: dict[str, Any]) -> None:
    if set(payload) != {"run_id"} or not isinstance(payload["run_id"], str):
        raise Unprocessable('An eval.run payload is {"run_id": …}; start runs from Evals.')


HANDLERS = {trials.JOB_KIND: advance}
CHECKS = {trials.JOB_KIND: check_advance}
