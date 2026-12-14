"""Agents' job kind: `agent.run` carries a run on from its journal (service.advance)."""

from typing import Any

from app.core.exceptions import Unprocessable
from app.features.agents import service
from app.workers.handlers import JobContext


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """Payload = {"run_id": …}."""
    return service.advance(payload, ctx)


def check_advance(payload: dict[str, Any]) -> None:
    if set(payload) != {"run_id"} or not isinstance(payload["run_id"], str):
        raise Unprocessable('An agent.run payload is {"run_id": …}; start runs from Agents.')


HANDLERS = {service.JOB_KIND: advance}
CHECKS = {service.JOB_KIND: check_advance}
