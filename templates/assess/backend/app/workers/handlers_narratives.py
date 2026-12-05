"""The narratives module's job kind (a module of app/workers/handlers.py):
`narrative.generate` writes a queued narrative run (services/narratives/generate.py).

Runs are queued, retried and cancelled through /api/narratives/runs, which writes the run
row the job's payload names. A job submitted another way finds no run of its own and fails
with a message saying so.

Spec: docs/narratives.md §11.
"""

from typing import Any

from app.core.exceptions import Unprocessable
from app.services.narratives import generate
from app.workers.handlers import JobContext


def narrative_generate(payload: dict[str, Any], ctx: JobContext) -> dict[str, Any]:
    return generate.execute(payload["run_id"], ctx)


def check_narrative_generate(payload: dict[str, Any]) -> None:
    run_id = payload.get("run_id")
    if set(payload) != {"run_id"} or not isinstance(run_id, str) or not run_id:
        raise Unprocessable(
            'A narrative.generate payload is {"run_id": "…"}: queue narratives with'
            " POST /api/narratives/runs."
        )


HANDLERS = {generate.KIND: narrative_generate}
CHECKS = {generate.KIND: check_narrative_generate}
