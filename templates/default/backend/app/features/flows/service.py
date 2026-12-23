"""Flows: multi-step model work, each flow an llmfy FlowEngine whose nodes ask prompts
through `runs.run_prompt` (flow.py). The flows are catalog.FLOWS, in code.

A run of a flow is a `flow.run` job in the worker, on an input its flow's model checks, and
on the provider and model every call of the run uses. llmfy saves a checkpoint after each
node that finishes (trans_flow_checkpoints, written by the job's lease holder only): they
are the run's trace. A node that fails, or a job that stops, leaves the run failed,
interrupted or cancelled, and Resume requeues its job: the new attempt replays the nodes
that finished, with what they returned then, and runs the rest. A node that was running
when it stopped runs again; its model call may be billed twice.
"""

import asyncio
from contextlib import suppress
from typing import Any

from pydantic import ValidationError

from app.core.exceptions import Cancelled, Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, transaction
from app.features.flows import catalog, graph
from app.features.flows.flow import STOPPED, Flow, Run
from app.features.flows.schemas import FlowRunCreate
from app.llm.errors import scrub
from app.services import audit, calls, jobs, providers
from app.workers.handlers import FINISHED, JobContext

JOB_KIND = "flow.run"
ACTIVE = ("queued", "running")
STOPPED_JOBS = ("failed", "interrupted", "cancelled")
SUMMARY = (
    "r.id, r.flow, SUBSTR(r.input, 1, 300) AS preview, r.provider_id, r.model, r.status,"
    " r.error, r.job_id, r.created_by, r.created_at, r.updated_at, r.finished_at,"
    " j.status AS job_status"
)


def _flow(name: str) -> Flow | None:
    return next((flow for flow in catalog.FLOWS if flow.name == name), None)


def list_flows(db: Connection) -> list[dict[str, Any]]:
    """The catalog, in its order: each flow with its input's JSON schema, the prompts it
    asks, how many runs it has and when it last ran."""
    counted = {
        row["flow"]: row
        for row in db.execute(
            "SELECT flow, COUNT(*) AS runs, MAX(created_at) AS last_run_at"
            " FROM trans_flow_runs GROUP BY flow"
        ).fetchall()
    }
    return [
        {
            "name": flow.name,
            "title": flow.title,
            "about": flow.about,
            "input_schema": flow.input.model_json_schema(),
            "prompts": list(flow.prompts),
            "runs": counted[flow.name]["runs"] if flow.name in counted else 0,
            "last_run_at": counted[flow.name]["last_run_at"] if flow.name in counted else None,
        }
        for flow in catalog.FLOWS
    ]


def flow_graph(name: str) -> graph.Graph | None:
    """The flow's nodes and edges as its code has them now; None when they can't be read."""
    flow = _flow(name)
    if flow is None:
        raise NotFound(f"There's no flow named {name}.")
    return graph.read(flow)


def _problems(invalid: ValidationError) -> str:
    return "; ".join(
        f"{'.'.join(str(p) for p in error['loc']) or 'input'}: {error['msg']}"
        for error in invalid.errors()
    )


def start(db: Connection, actor: dict[str, Any], name: str, body: FlowRunCreate) -> dict[str, Any]:
    """A run of the flow `name` on `body.input`, and the job that runs it."""
    flow = _flow(name)
    if flow is None:
        raise NotFound(f"There's no flow named {name}.")
    try:
        state = flow.input.model_validate(body.input).model_dump(mode="json")
    except ValidationError as invalid:
        raise Unprocessable(f"Invalid input: {_problems(invalid)}.") from None
    provider = providers.get_row(db, body.provider_id)
    if not provider["enabled"]:
        raise Conflict(f"Provider '{provider['name']}' is disabled.")
    run_id = uid()
    drawn = graph.read(flow)
    job = jobs.enqueue(db, JOB_KIND, {"run_id": run_id}, actor["id"])
    now = stamp()
    db.execute(
        "INSERT INTO trans_flow_runs (id, flow, input, graph, provider_id, model, status, job_id,"
        " created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,'queued',?,?,?,?)",
        (
            run_id,
            name,
            dumps(state),
            dumps(drawn) if drawn else None,
            body.provider_id,
            body.model,
            job["id"],
            actor["id"],
            now,
            now,
        ),
    )
    return run_detail(db, run_id)


def _public(row: dict[str, Any], usage: dict[str, Any]) -> dict[str, Any]:
    """A run as people see it: a run whose job stopped part-way shows how the job stopped
    (interrupted, failed, cancelled); it and a failed run can be resumed."""
    item = dict(row)
    job_status = item["job_status"]
    flow = _flow(item["flow"])
    item["title"] = flow.title if flow else None
    stopped = job_status in STOPPED_JOBS
    if item["status"] in ACTIVE and stopped:
        item["status"] = job_status
    elif item["status"] == "failed" and job_status in ACTIVE:  # its job was run again
        item.update(status=job_status, error=None, finished_at=None)
    item["resumable"] = row["status"] in (*ACTIVE, "failed") and stopped
    item["usage"] = usage
    return item


def count_runs(db: Connection, flow: str | None) -> int:
    sql = "SELECT COUNT(*) AS n FROM trans_flow_runs"
    params = (flow,) if flow else ()
    return db.execute(f"{sql} WHERE flow=?" if flow else sql, params).fetchone()["n"]


def list_runs(
    db: Connection, flow: str | None, limit: int = 50, offset: int = 0
) -> list[dict[str, Any]]:
    """Newest first, `limit` from `offset`, every flow's or one's: each with the first 300
    characters of its input's JSON (`preview`) and its usage."""
    where = " WHERE r.flow=?" if flow else ""
    rows = db.execute(
        f"SELECT {SUMMARY} FROM trans_flow_runs r LEFT JOIN trans_jobs j ON j.id = r.job_id"
        f"{where} ORDER BY r.created_at DESC LIMIT ? OFFSET ?",
        (*([flow] if flow else []), max(1, min(limit, 200)), max(0, offset)),
    ).fetchall()
    usage = calls.by_job(db, [row["job_id"] for row in rows])
    return [_public(dict(row), usage[row["job_id"]]) for row in rows]


def _row(db: Connection, run_id: str) -> dict[str, Any]:
    row = db.execute(
        f"SELECT {SUMMARY}, r.input, r.output, r.graph, r.current_nodes FROM trans_flow_runs r"
        " LEFT JOIN trans_jobs j ON j.id = r.job_id WHERE r.id=?",
        (run_id,),
    ).fetchone()
    if not row:
        raise NotFound("Run not found.")
    return dict(row)


def run_detail(db: Connection, run_id: str) -> dict[str, Any]:
    """The run with its input, output, its flow's graph (None for a run older than the
    column), the nodes it is at (running now, or where it failed or stopped), checkpoints
    (oldest first, what each node returned without the whole state) and its model calls
    (its job's, every attempt's)."""
    row = _row(db, run_id)
    item = _public(row, calls.by_job(db, [row["job_id"]])[row["job_id"]])
    del item["preview"]
    item["input"] = loads(row["input"], {})
    item["output"] = loads(row["output"])
    item["graph"] = loads(row["graph"])
    item["current_nodes"] = loads(row["current_nodes"], [])
    provider = db.execute(
        "SELECT name FROM master_providers WHERE id=?", (row["provider_id"],)
    ).fetchone()
    item["provider"] = provider["name"] if provider else None
    item["checkpoints"] = [
        {
            **dict(checkpoint),
            "updated_fields": loads(checkpoint["updated_fields"], []),
            "updates": loads(checkpoint["updates"]),
        }
        for checkpoint in db.execute(
            "SELECT id, invoke_id, node, prev_node, step, updated_fields, attempt, dispatch_id,"
            " updates, created_at FROM trans_flow_checkpoints WHERE run_id=?"
            " ORDER BY created_at, step",
            (run_id,),
        ).fetchall()
    ]
    item["calls"] = [
        dict(call)
        for call in db.execute(
            "SELECT id, prompt_key, status, error, input_tokens, output_tokens, cost_usd,"
            " latency_ms, created_at FROM trans_llm_calls WHERE job_id=? ORDER BY created_at",
            (row["job_id"],),
        ).fetchall()
    ]
    return item


def resume(db: Connection, run_id: str) -> dict[str, Any]:
    """Run again a run that failed or whose job stopped part-way: its job runs again under
    its id, and replays the nodes that finished."""
    run = _row(db, run_id)
    if run["status"] not in (*ACTIVE, "failed") or run["job_status"] not in STOPPED_JOBS:
        raise Conflict("Only a run that failed or stopped part-way can be resumed.")
    jobs.requeue(db, run["job_id"])
    db.execute(
        "UPDATE trans_flow_runs SET status='queued', error=NULL, updated_at=?,"
        " finished_at=NULL WHERE id=?",
        (stamp(), run_id),
    )
    return run_detail(db, run_id)


def cancel(db: Connection, run_id: str) -> dict[str, Any]:
    run = _row(db, run_id)
    if run["status"] not in ACTIVE and not (
        run["status"] == "failed" and run["job_status"] in ACTIVE
    ):
        raise Conflict("This run has finished already.")
    if run["job_status"] in ACTIVE:
        jobs.cancel(db, run["job_id"])
    now = stamp()
    db.execute(
        "UPDATE trans_flow_runs SET status='cancelled', updated_at=?, finished_at=? WHERE id=?",
        (now, now, run_id),
    )
    return run_detail(db, run_id)


def delete(db: Connection, actor: dict[str, Any], run_id: str) -> None:
    """The run goes with its checkpoints; its model calls stay in Usage. A run still
    queued or running is cancelled first."""
    run = _row(db, run_id)
    if run["job_status"] in ACTIVE:
        with suppress(Conflict):  # it finished meanwhile: nothing to stop
            jobs.cancel(db, run["job_id"])
    db.execute("DELETE FROM trans_flow_runs WHERE id=?", (run_id,))
    audit.record(db, actor, f"flow-run:{run_id}", "flow.run_deleted", {"flow": run["flow"]})


def _fenced(ctx: JobContext) -> tuple[str, tuple[str, str]]:
    """The clause that makes a write the lease holder's alone."""
    return (
        " FROM trans_jobs WHERE id=? AND status='running' AND lease_token=?",
        (ctx.job_id, ctx.lease_token),
    )


def _close(
    ctx: JobContext,
    run_id: str,
    *,
    output: Any = None,
    error: str | None = None,
    failed_at: list[str] | None = None,
) -> object:
    """The run's outcome and its job's, in one transaction: completed with its output, or
    failed with `error` at the node `failed_at` names, its job failed too, so Resume can
    requeue it. The job's row first, as `cancel`, `delete` and `resume` take them: in two
    orders they could wait for each other."""
    now = stamp()
    with transaction(ctx.database_url) as db:
        if not error:
            ctx.finish(db, {"run_id": run_id, "status": "completed"})
        elif not jobs.finish(
            db, ctx.job_id, ctx.lease_token, error=error, progress=ctx.pending_progress()
        ):
            raise Cancelled("The job was cancelled or interrupted; nothing was saved.")
        db.execute(
            "UPDATE trans_flow_runs SET status=?, output=?, error=?, current_nodes=?,"
            " updated_at=?, finished_at=? WHERE id=? AND status IN ('queued','running')",
            (
                "failed" if error else "completed",
                None if error else dumps(output),
                error[:1000] if error else None,
                dumps(failed_at or []),
                now,
                now,
                run_id,
            ),
        )
    return FINISHED


def _stopped(error: BaseException | None) -> bool:
    """llmfy wraps what a node raised: was it the run being stopped?"""
    while error is not None:
        if isinstance(error, Cancelled):
            return True
        error = error.__cause__
    return False


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """The `flow.run` job: run the flow from its start on the run's input, replaying the
    nodes an earlier attempt finished, until it ends or a node fails. A failed run is here
    when its job was run again from the list of jobs: that is a Resume."""
    run_id = payload["run_id"]
    with transaction(ctx.database_url) as db:
        run = db.execute("SELECT * FROM trans_flow_runs WHERE id=?", (run_id,)).fetchone()
        if not run or run["status"] not in (*ACTIVE, "failed") or run["job_id"] != ctx.job_id:
            status = run["status"] if run else "deleted"
            return ctx.finish(db, {"run_id": run_id, "status": status, "skipped": True})
        finished = [
            (row["node"], loads(row["updates"]))
            for row in db.execute(
                "SELECT node, updates FROM trans_flow_checkpoints"
                " WHERE run_id=? AND updates IS NOT NULL ORDER BY created_at, step",
                (run_id,),
            ).fetchall()
        ]
        clause, fence = _fenced(ctx)
        db.execute(
            f"UPDATE trans_flow_runs SET status='running', error=NULL, current_nodes='[]',"
            f" updated_at=?, finished_at=NULL WHERE id=? AND EXISTS (SELECT 1{clause})",
            (stamp(), run_id, *fence),
        )
    flow = _flow(run["flow"])
    if flow is None:
        return _close(ctx, run_id, error=f"There's no flow named {run['flow']} any more.")
    from app.features.flows.engine import Checkpoints  # llmfy, with every SDK: see flow.py

    checkpoints = Checkpoints(run_id, ctx, finished)
    try:
        engine = flow.build(Run(run_id, run["provider_id"], run["model"], ctx, checkpoints))
        if not engine.is_built:
            engine.build()
        with transaction(ctx.database_url) as db:
            db.execute(
                f"UPDATE trans_flow_runs SET graph=? WHERE id=? AND EXISTS (SELECT 1{clause})",
                (dumps(engine.notes.graph()), run_id, *fence),
            )
        state = asyncio.run(engine.invoke(loads(run["input"], {}), session_id=uid()))
    except Exception as failed:
        if _stopped(failed):
            raise Cancelled(STOPPED) from None
        error = scrub(str(failed)) or type(failed).__name__
        return _close(ctx, run_id, error=error, failed_at=checkpoints.failed_at(failed))
    return _close(ctx, run_id, output=state)
