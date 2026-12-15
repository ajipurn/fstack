"""Flows' job kind: `flow.run` runs a flow's run, replaying the nodes an earlier attempt
finished (service.advance)."""

from typing import Any

from app.core.exceptions import Unprocessable
from app.features.flows import service
from app.workers.handlers import JobContext


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"run_id": …}."""
    return service.advance(payload, ctx)


def check_advance(payload: dict[str, Any]) -> None:
    if set(payload) != {"run_id"} or not isinstance(payload["run_id"], str):
        raise Unprocessable('A flow.run payload is {"run_id": …}; start runs from Flows.')


HANDLERS = {service.JOB_KIND: advance}
CHECKS = {service.JOB_KIND: check_advance}
