"""Agents: a model that works on an input with tools until it answers.

An agent's instructions are a prompt (`agent-<name>`, versioned in Prompts, with
`{{input}}` as its user message), and it runs on a provider's model with the tools it may
call (`tools.registered()`).

People talk to an agent in sessions. A session keeps the prompt version, provider and model
it started with, and each input to it is a run (its next turn, `seq`), advanced by
`agent.run` jobs in the worker. A run sees the session's completed turns before it, replayed
from their journals, and a session takes its next input only once its last turn finished.

A run is durable. Every model turn, tool call and approval is a step in its journal
(trans_agent_steps, once per name), written by the job holding the lease, and a run that
starts again replays its journal instead of asking the model or running a tool twice. A
tool that changes something waits for a person: the run stops as `waiting`, and approving
or rejecting the call records the decision and queues a new job, which replays the
journal and carries on. A job that lost its lease is `interrupted` and never resumes by
itself (its model turn may already be billed): Resume requeues it.
"""

import re
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import asdict
from typing import Any

from app.core.exceptions import Cancelled, Conflict, NotFound, ProviderError, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, IntegrityError, transaction
from app.features.agents.schemas import AgentRunCreate, AgentUpdate, AgentWrite
from app.llm.backends import FILTERED, CalledTool, Turn, default_catalog
from app.llm.client import Reply, chat
from app.llm.templates import render
from app.schemas.models import PromptCreate, Publish
from app.services import audit, files, jobs, pricing, prompts, providers, runs, tools
from app.workers.handlers import JobContext

JOB_KIND = "agent.run"
APPROVED, REJECTED = "approved", "rejected"
ACTIVE = ("queued", "running")
FINISHED = ("completed", "failed", "cancelled")
STOPPED_JOBS = ("failed", "interrupted", "cancelled")
RUN_SUMMARY = (
    "r.id, r.session_id, r.seq, r.agent_id, r.agent_name, r.input, r.status, r.model, r.turns,"
    " r.error, r.approval_label, r.awaiting, r.job_id, r.created_at, r.updated_at,"
    " r.finished_at, j.status AS job_status"
)
# The most bytes of earlier turns' images a run reads and sends again (8 images at the
# default APP_IMAGE_MAX_MB, more than a hosted provider takes in one request), so a long
# session's images can't fill a worker's memory.
REPLAYED_IMAGE_BYTES = 160 * 1024 * 1024


def public(row: dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    item["tools"] = loads(row["tools"], [])
    return item


def get_row(db: Connection, agent_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM master_agents WHERE id=?", (agent_id,)).fetchone()
    if not row:
        raise NotFound("Agent not found.")
    return dict(row)


def list_agents(db: Connection) -> list[dict[str, Any]]:
    rows = db.execute(
        "SELECT a.*, (SELECT COUNT(*) FROM trans_agent_runs r WHERE r.agent_id=a.id) AS runs,"
        " (SELECT MAX(created_at) FROM trans_agent_runs r WHERE r.agent_id=a.id) AS last_run_at"
        " FROM master_agents a ORDER BY a.name"
    ).fetchall()
    return [public(dict(r)) for r in rows]


def get(db: Connection, agent_id: str) -> dict[str, Any]:
    agent = public(get_row(db, agent_id))
    prompt = db.execute(
        "SELECT v.id, v.version, v.digest, v.system FROM master_prompts p"
        " JOIN master_prompt_versions v ON v.id = p.active_version_id WHERE p.`key`=?",
        (agent["prompt_key"],),
    ).fetchone()
    agent["prompt"] = dict(prompt) if prompt else None
    return agent


def _check_tools(names: list[str]) -> None:
    known = tools.registered()
    unknown = [name for name in names if name not in known]
    if unknown:
        raise Unprocessable(f"There's no tool named {', '.join(unknown)}.")


def _prompt_key(db: Connection, name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60] or "agent"
    base = f"agent-{slug}"
    key, n = base, 1
    while db.execute("SELECT 1 FROM master_prompts WHERE `key`=?", (key,)).fetchone():
        n += 1
        key = f"{base}-{n}"
    return key


def create(db: Connection, actor: dict[str, Any], body: AgentWrite) -> dict[str, Any]:
    """The agent, and its instructions as a published prompt (`agent-<name>`)."""
    _check_tools(body.tools)
    providers.get_row(db, body.provider_id)
    key = _prompt_key(db, body.name)
    created = prompts.create(
        db,
        actor,
        PromptCreate(
            key=key,
            name=f"Agent: {body.name}"[:160],
            description=f"Instructions of the agent {body.name}"[:500],
            system=body.instructions,
            user_template="{{input}}",
        ),
    )
    draft = next(v for v in created["versions"] if v["status"] == "draft")
    prompts.publish(db, actor, key, Publish(revision=draft["revision"], note="Agent created"))
    agent_id = uid()
    now = stamp()
    try:
        db.execute(
            "INSERT INTO master_agents (id, name, description, prompt_key, provider_id, model,"
            " tools, max_turns, temperature, max_tokens, reasoning_effort, revision, created_by,"
            " created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)",
            (
                agent_id,
                body.name,
                body.description,
                key,
                body.provider_id,
                body.model,
                dumps(body.tools),
                body.max_turns,
                body.temperature,
                body.max_tokens,
                body.reasoning_effort,
                actor["id"],
                now,
                now,
            ),
        )
    except IntegrityError:
        raise Conflict("An agent with this name already exists.") from None
    audit.record(db, actor, f"agent:{agent_id}", "agent.created", {"name": body.name})
    return get(db, agent_id)


def update(
    db: Connection, actor: dict[str, Any], agent_id: str, body: AgentUpdate
) -> dict[str, Any]:
    """Everything but the instructions, which change in Prompts (a new version)."""
    get_row(db, agent_id)
    _check_tools(body.tools)
    providers.get_row(db, body.provider_id)
    try:
        changed = db.execute(
            "UPDATE master_agents SET name=?, description=?, provider_id=?, model=?, tools=?,"
            " max_turns=?, temperature=?, max_tokens=?, reasoning_effort=?,"
            " revision=revision+1, updated_at=?"
            " WHERE id=? AND revision=?",
            (
                body.name,
                body.description,
                body.provider_id,
                body.model,
                dumps(body.tools),
                body.max_turns,
                body.temperature,
                body.max_tokens,
                body.reasoning_effort,
                stamp(),
                agent_id,
                body.revision,
            ),
        ).rowcount
    except IntegrityError:
        raise Conflict("An agent with this name already exists.") from None
    if not changed:
        raise Conflict("Someone else changed this agent. Reload and try again.")
    audit.record(db, actor, f"agent:{agent_id}", "agent.updated")
    return get(db, agent_id)


def delete(db: Connection, actor: dict[str, Any], agent_id: str) -> None:
    """The agent goes; its sessions, their runs and journals and its prompt stay (history)."""
    get_row(db, agent_id)
    db.execute("DELETE FROM master_agents WHERE id=?", (agent_id,))
    audit.record(db, actor, f"agent:{agent_id}", "agent.deleted")


def _run_row(db: Connection, run_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM trans_agent_runs WHERE id=?", (run_id,)).fetchone()
    if not row:
        raise NotFound("Run not found.")
    return dict(row)


def _shown(run: dict[str, Any], job_status: str | None) -> str:
    """The run's status as people see it: a run whose job stopped before finishing it
    shows how the job stopped (interrupted, failed, cancelled) until it is resumed."""
    if run["status"] in ACTIVE and job_status in STOPPED_JOBS:
        return job_status
    return run["status"]


def _public_run(run: dict[str, Any], job_status: str | None) -> dict[str, Any]:
    item = dict(run)
    item["status"] = _shown(run, job_status)
    item["job_status"] = job_status
    item["resumable"] = run["status"] in ACTIVE and job_status in STOPPED_JOBS
    return item


def _session_row(db: Connection, session_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM trans_agent_sessions WHERE id=?", (session_id,)).fetchone()
    if not row:
        raise NotFound("Session not found.")
    return dict(row)


def _session_status(run: dict[str, Any], job_status: str | None) -> str:
    """The session's status from its last turn (`run`, as stored): `idle` once that finished,
    so it takes the next input; `stopped` while its job stopped part-way (resume or cancel
    it); otherwise that turn's `queued`, `running` or `waiting`."""
    if run["status"] in FINISHED:
        return "idle"
    return "stopped" if run["status"] in ACTIVE and job_status in STOPPED_JOBS else run["status"]


def start_session(
    db: Connection, actor: dict[str, Any], agent_id: str, body: AgentRunCreate
) -> dict[str, Any]:
    """A session on the agent's prompt version, provider and model of now, with its first
    turn on `body` queued."""
    agent = get_row(db, agent_id)
    version = db.execute(
        "SELECT v.id FROM master_prompts p JOIN master_prompt_versions v"
        " ON v.id = p.active_version_id WHERE p.`key`=?",
        (agent["prompt_key"],),
    ).fetchone()
    if not version:
        raise Unprocessable(f"The agent's prompt '{agent['prompt_key']}' has no active version.")
    session = {
        "id": uid(),
        "agent_id": agent_id,
        "agent_name": agent["name"],
        "prompt_key": agent["prompt_key"],
        "prompt_version_id": version["id"],
        "provider_id": agent["provider_id"],
        "model": agent["model"],
    }
    db.execute(
        "INSERT INTO trans_agent_sessions (id, agent_id, agent_name, prompt_key,"
        " prompt_version_id, provider_id, model, created_by, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (*session.values(), actor["id"], stamp()),
    )
    _queue_turn(db, actor, session, 1, body)
    return session_detail(db, session["id"])


def send(
    db: Connection, actor: dict[str, Any], session_id: str, body: AgentRunCreate
) -> dict[str, Any]:
    """The session's next turn on `body`, queued. A session works on one input at a time:
    its last turn must have finished."""
    session = _session_row(db, session_id)
    if not db.execute("SELECT 1 FROM master_agents WHERE id=?", (session["agent_id"],)).fetchone():
        raise Conflict("Its agent was deleted, so the session can't go on.")
    last = db.execute(
        "SELECT seq, status FROM trans_agent_runs WHERE session_id=? ORDER BY seq DESC LIMIT 1",
        (session_id,),
    ).fetchone()
    if last["status"] not in FINISHED:
        raise Conflict("The session's last turn hasn't finished: wait, or resume or cancel it.")
    return _queue_turn(db, actor, session, last["seq"] + 1, body)


def _queue_turn(
    db: Connection, actor: dict[str, Any], session: dict[str, Any], seq: int, body: AgentRunCreate
) -> dict[str, Any]:
    """A run of `session` on `body` as its `seq`-th turn, and the job that advances it."""
    provider = providers.get_row(db, session["provider_id"])
    if not provider["enabled"]:
        raise Conflict(f"Provider '{provider['name']}' is disabled.")
    for file_id in body.attachments:
        if files.get(db, file_id, purpose="attachment")["content_type"] not in files.IMAGES:
            raise Unprocessable("Only images can be attached to a run.")
    run_id = uid()
    job = jobs.enqueue(db, JOB_KIND, {"run_id": run_id}, actor["id"])
    now = stamp()
    try:
        db.execute(
            "INSERT INTO trans_agent_runs (id, session_id, seq, agent_id, agent_name, input,"
            " attachments, status, prompt_key, prompt_version_id, provider_id, model, turns,"
            " job_id, created_by, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,'queued',?,?,?,?,0,?,?,?,?)",
            (
                run_id,
                session["id"],
                seq,
                session["agent_id"],
                session["agent_name"],
                body.input,
                dumps(list(dict.fromkeys(body.attachments))) if body.attachments else None,
                session["prompt_key"],
                session["prompt_version_id"],
                session["provider_id"],
                session["model"],
                job["id"],
                actor["id"],
                now,
                now,
            ),
        )
    except IntegrityError:
        raise Conflict("Another input reached this session first. Reload it.") from None
    return run_detail(db, run_id)


def count_sessions(db: Connection, agent_id: str) -> int:
    sql = "SELECT COUNT(*) AS n FROM trans_agent_sessions WHERE agent_id=?"
    return db.execute(sql, (agent_id,)).fetchone()["n"]


def list_sessions(
    db: Connection, agent_id: str, limit: int = 50, offset: int = 0
) -> list[dict[str, Any]]:
    """Newest first, `limit` from `offset`: each with its first input, how many turns it
    has (`runs`), its status and last activity (its last turn's), and its usage."""
    rows = db.execute(
        "SELECT s.id, s.agent_id, s.agent_name, s.provider_id, s.model, s.created_at,"
        " f.input, l.seq AS runs, l.status, l.updated_at AS last_activity_at,"
        " j.status AS job_status FROM trans_agent_sessions s"
        " JOIN trans_agent_runs f ON f.session_id = s.id AND f.seq = 1"
        " JOIN trans_agent_runs l ON l.session_id = s.id AND l.seq ="
        " (SELECT MAX(m.seq) FROM trans_agent_runs m WHERE m.session_id = s.id)"
        " LEFT JOIN trans_jobs j ON j.id = l.job_id"
        " WHERE s.agent_id=? ORDER BY s.created_at DESC LIMIT ? OFFSET ?",
        (agent_id, max(1, min(limit, 200)), max(0, offset)),
    ).fetchall()
    usage = session_usage(db, [row["id"] for row in rows])
    out = []
    for row in rows:
        item = dict(row)
        item["input"] = item["input"][:300]
        item["status"] = _session_status(item, item.pop("job_status"))
        item["usage"] = usage[item["id"]]
        out.append(item)
    return out


def session_detail(db: Connection, session_id: str) -> dict[str, Any]:
    """The session, its status and last activity (its last turn's), its turns in order
    (`runs`, each with its answer, images and journal), its model requests (`calls`, one
    per attempt; a model step names its own in `output.call_id`) and its usage."""
    item = _session_row(db, session_id)
    rows = db.execute(
        f"SELECT {RUN_SUMMARY}, r.answer, r.attachments FROM trans_agent_runs r"
        " LEFT JOIN trans_jobs j ON j.id = r.job_id WHERE r.session_id=? ORDER BY r.seq",
        (session_id,),
    ).fetchall()
    steps: dict[str, list[dict[str, Any]]] = {row["id"]: [] for row in rows}
    for step in db.execute(
        "SELECT s.run_id, s.name, s.kind, s.output, s.started_at, s.finished_at"
        " FROM trans_agent_steps s JOIN trans_agent_runs r ON r.id = s.run_id"
        " WHERE r.session_id=? ORDER BY s.started_at, s.finished_at",
        (session_id,),
    ).fetchall():
        journaled = dict(step)
        steps[journaled.pop("run_id")].append({**journaled, "output": loads(step["output"])})
    last = dict(rows[-1])
    item["status"] = _session_status(last, last["job_status"])
    item["last_activity_at"] = last["updated_at"]
    item["runs"] = []
    for run in map(dict, rows):
        attachments = _stored(db, loads(run.pop("attachments"), []))
        public = _public_run(run, run.pop("job_status"))
        public["attachments"] = [files.public(row) for row in attachments]
        public["steps"] = steps[run["id"]]
        item["runs"].append(public)
    item["calls"] = [
        dict(row)
        for row in db.execute(
            "SELECT c.id, c.run_id, c.status, c.error, c.input_tokens, c.output_tokens,"
            " c.cost_usd, c.latency_ms, c.created_at FROM trans_llm_calls c"
            " JOIN trans_agent_runs r ON r.id = c.run_id WHERE r.session_id=?"
            " ORDER BY c.created_at",
            (session_id,),
        ).fetchall()
    ]
    provider = db.execute(
        "SELECT name FROM master_providers WHERE id=?", (item["provider_id"],)
    ).fetchone()
    version = db.execute(
        "SELECT version FROM master_prompt_versions WHERE id=?", (item["prompt_version_id"],)
    ).fetchone()
    item["provider"] = provider["name"] if provider else None
    item["prompt_version"] = version["version"] if version else None
    item["usage"] = session_usage(db, [session_id])[session_id]
    return item


def delete_session(db: Connection, actor: dict[str, Any], session_id: str) -> None:
    """The session goes with its runs, their journals and notes; their model requests stay
    in Usage. A turn still queued or running is cancelled first."""
    _session_row(db, session_id)
    for job in db.execute(
        "SELECT j.id FROM trans_agent_runs r JOIN trans_jobs j ON j.id = r.job_id"
        " WHERE r.session_id=? AND j.status IN ('queued','running')",
        (session_id,),
    ).fetchall():
        with suppress(Conflict):  # it finished meanwhile: nothing to stop
            jobs.cancel(db, job["id"])
    runs_of = "SELECT id FROM trans_agent_runs WHERE session_id=?"
    db.execute(f"DELETE FROM trans_agent_notes WHERE run_id IN ({runs_of})", (session_id,))
    db.execute(f"DELETE FROM trans_agent_steps WHERE run_id IN ({runs_of})", (session_id,))
    db.execute("DELETE FROM trans_agent_runs WHERE session_id=?", (session_id,))
    db.execute("DELETE FROM trans_agent_sessions WHERE id=?", (session_id,))
    audit.record(db, actor, f"agent-session:{session_id}", "agent.session_deleted")


_USAGE = (
    "COUNT(*) AS calls, COALESCE(SUM(c.input_tokens),0) AS input_tokens,"
    " COALESCE(SUM(c.output_tokens),0) AS output_tokens, SUM(c.cost_usd) AS cost_usd,"
    " SUM(CASE WHEN c.cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced"
)


def _usage_of(row: Any) -> dict[str, Any]:
    unpriced = int(row["unpriced"] or 0)
    return {
        "calls": int(row["calls"] or 0),
        "input_tokens": int(row["input_tokens"] or 0),
        "output_tokens": int(row["output_tokens"] or 0),
        "cost_usd": None if unpriced else float(row["cost_usd"] or 0),
    }


def run_usage(db: Connection, run_id: str) -> dict[str, Any]:
    """A run's model requests (the trans_llm_calls rows that name it, as runs.Recorder
    writes them): how many, tokens and cost (None once any is unpriced)."""
    sql = f"SELECT {_USAGE} FROM trans_llm_calls c WHERE c.run_id=?"
    return _usage_of(db.execute(sql, (run_id,)).fetchone())


def session_usage(db: Connection, session_ids: Sequence[str]) -> dict[str, dict[str, Any]]:
    """Each session's requests (its runs'), as `run_usage` counts them. The ids are a page
    of sessions at most (200), well within one IN list."""
    found = {}
    if session_ids:
        marks = ",".join("?" * len(session_ids))
        found = {
            row["session_id"]: _usage_of(row)
            for row in db.execute(
                f"SELECT r.session_id, {_USAGE} FROM trans_agent_runs r"
                f" JOIN trans_llm_calls c ON c.run_id = r.id WHERE r.session_id IN ({marks})"
                " GROUP BY r.session_id",
                list(session_ids),
            ).fetchall()
        }
    none = {"calls": 0, "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0}
    return {session_id: found.get(session_id, none) for session_id in session_ids}


def _stored(db: Connection, file_ids: list[str]) -> list[dict[str, Any]]:
    """The files of these ids that are still stored, in order."""
    found = (
        db.execute(f"SELECT {files.COLUMNS} FROM trans_stored_files WHERE id=?", (i,)).fetchone()
        for i in file_ids
    )
    return [dict(row) for row in found if row]


def run_detail(db: Connection, run_id: str) -> dict[str, Any]:
    run = _run_row(db, run_id)
    job = db.execute("SELECT status FROM trans_jobs WHERE id=?", (run["job_id"],)).fetchone()
    item = _public_run(run, job["status"] if job else None)
    item["attachments"] = [files.public(row) for row in _stored(db, loads(run["attachments"], []))]
    provider = db.execute(
        "SELECT name FROM master_providers WHERE id=?", (run["provider_id"],)
    ).fetchone()
    version = db.execute(
        "SELECT version, digest FROM master_prompt_versions WHERE id=?",
        (run["prompt_version_id"],),
    ).fetchone()
    item["provider"] = provider["name"] if provider else None
    item["prompt_version"] = version["version"] if version else None
    item["steps"] = [
        {**dict(step), "output": loads(step["output"])}
        for step in db.execute(
            "SELECT name, kind, output, started_at, finished_at FROM trans_agent_steps"
            " WHERE run_id=? ORDER BY started_at, finished_at",
            (run_id,),
        ).fetchall()
    ]
    item["notes"] = [
        dict(note)
        for note in db.execute(
            "SELECT id, step, body, created_at FROM trans_agent_notes WHERE run_id=?"
            " ORDER BY created_at",
            (run_id,),
        ).fetchall()
    ]
    item["usage"] = run_usage(db, run_id)
    return item


def decide(
    db: Connection,
    actor: dict[str, Any],
    run_id: str,
    decision: str,
    reason: str | None = None,
    *,
    label: str,
) -> dict[str, Any]:
    """Approve or reject `label`, the call a waiting run asks about, and queue it to carry
    on. The approval keeps the sentence the person decided on, and a rejection's `reason`."""
    run = _run_row(db, run_id)
    if run["status"] != "waiting" or not run["approval_label"]:
        raise Conflict("This run isn't waiting for an approval.")
    if run["approval_label"] != label:
        # The person saw another call: deciding this one would run a call nobody saw.
        raise Conflict("The run waits on another call now: review that one first.")
    output = {"decision": decision, "by": actor["id"], "awaiting": run["awaiting"]}
    if decision == REJECTED and reason:
        output["reason"] = reason
    now = stamp()
    try:
        db.execute(
            "INSERT INTO trans_agent_steps (id, run_id, name, kind, output, job_id, started_at,"
            " finished_at) VALUES (?,?,?,'approval',?,NULL,?,?)",
            (
                uid(),
                run_id,
                f"approval {run['approval_label']}",
                dumps(output),
                now,
                now,
            ),
        )
    except IntegrityError:
        raise Conflict("That call was decided already.") from None
    job = jobs.enqueue(db, JOB_KIND, {"run_id": run_id}, actor["id"])
    changed = db.execute(
        "UPDATE trans_agent_runs SET status='queued', approval_label=NULL, awaiting=NULL,"
        " job_id=?, updated_at=? WHERE id=? AND status='waiting'",
        (job["id"], now, run_id),
    ).rowcount
    if not changed:
        raise Conflict("This run isn't waiting for an approval.")
    audit.record(db, actor, f"agent-run:{run_id}", f"agent.call_{decision}")
    return run_detail(db, run_id)


def resume(db: Connection, run_id: str) -> dict[str, Any]:
    """Carry on with a run whose job stopped before finishing it: the job runs again under
    its id and replays the journal. A model turn that was in flight is asked again."""
    run = _run_row(db, run_id)
    job = jobs.get(db, run["job_id"]) if run["job_id"] else None
    if run["status"] not in ACTIVE or not job or job["status"] not in STOPPED_JOBS:
        raise Conflict("Only a run whose job stopped part-way can be resumed.")
    jobs.requeue(db, job["id"])
    return run_detail(db, run_id)


def cancel(db: Connection, run_id: str) -> dict[str, Any]:
    run = _run_row(db, run_id)
    if run["status"] not in (*ACTIVE, "waiting"):
        raise Conflict("This run has finished already.")
    if run["job_id"]:
        job = jobs.get(db, run["job_id"])
        if job["status"] in ("queued", "running"):
            jobs.cancel(db, job["id"])
    now = stamp()
    db.execute(
        "UPDATE trans_agent_runs SET status='cancelled', approval_label=NULL, awaiting=NULL,"
        " updated_at=?, finished_at=? WHERE id=?",
        (now, now, run_id),
    )
    return run_detail(db, run_id)


def _fenced(ctx: JobContext) -> tuple[str, tuple[str, str]]:
    """The clause that makes a write the lease holder's alone."""
    return (
        " FROM trans_jobs WHERE id=? AND status='running' AND lease_token=?",
        (ctx.job_id, ctx.lease_token),
    )


def _step(ctx: JobContext, run_id: str, name: str, kind: str, output: Any, started: str) -> None:
    """Journal a step, as the lease holder: nothing is written once the job isn't ours."""
    clause, fence = _fenced(ctx)
    with transaction(ctx.database_url) as db:
        written = db.execute(
            "INSERT INTO trans_agent_steps (id, run_id, name, kind, output, job_id, started_at,"
            f" finished_at) SELECT ?,?,?,?,?,?,?,?{clause}",
            (uid(), run_id, name, kind, dumps(output), ctx.job_id, started, stamp(), *fence),
        ).rowcount
    if not written:
        raise Cancelled("The job was cancelled or interrupted; the step wasn't saved.")


def _close(ctx: JobContext, run_id: str, status: str, turns: int, **fields: Any) -> Any:
    """The run's outcome and the job's success, in one transaction: both or neither. The
    job's row first, as `cancel` and `delete_session` take them: in two orders they could
    wait for each other."""
    now = stamp()
    values = {
        "status": status,
        "turns": turns,
        "answer": fields.get("answer"),
        "error": (fields.get("error") or "")[:1000] or None,
        "approval_label": fields.get("approval_label"),
        "awaiting": (fields.get("awaiting") or "")[:1000] or None,
        "updated_at": now,
        "finished_at": None if status == "waiting" else now,
    }
    with transaction(ctx.database_url) as db:
        finished = ctx.finish(db, {"run_id": run_id, "status": status})
        db.execute(
            f"UPDATE trans_agent_runs SET {', '.join(f'{k}=?' for k in values)}"
            " WHERE id=? AND status IN ('queued','running')",
            (*values.values(), run_id),
        )
    return finished


def _unusable(reply: Reply) -> str | None:
    if reply.truncated:
        return "The answer was cut off at max_tokens."
    if reply.finish_reason == FILTERED:
        return "The provider withheld the answer (content filter)."
    if not reply.text and not reply.calls:
        return "The model returned an empty answer."
    return None


def _model_step(n: int) -> str:
    return f"model turn {n}"


def _tool_step(n: int, i: int, name: str) -> str:
    """The journal name of the `i`-th call model turn `n` made."""
    return f"tool {n}.{i} {name}"[:120]


def _calls(said: dict[str, Any]) -> tuple[CalledTool, ...]:
    return tuple(CalledTool(**c) for c in said["calls"])


def _asked(version: dict[str, Any], run: dict[str, Any], images: list[dict[str, Any]]) -> Turn:
    """A run's input as the user message its model reads. Reads the images: outside any
    transaction."""
    text = render(version["user_template"], {"input": run["input"]})
    return Turn("user", text, images=tuple((files.read(i), i["content_type"]) for i in images))


def _replayed(asked: Turn, journal: dict[str, Any]) -> list[Turn]:
    """A completed run as its model saw it: the input, then each model turn and the results
    of the calls it made, up to its answer."""
    turns = [asked]
    n = 1
    while (said := journal.get(_model_step(n))) is not None:
        called = _calls(said)
        turns.append(Turn("assistant", said["text"], calls=called))
        for i, call in enumerate(called, 1):
            result = journal[_tool_step(n, i, call.name)]["output"]
            turns.append(Turn("tool", call_id=call.id, name=call.name, result=result))
        n += 1
    return turns


def _earlier(
    db: Connection, run: dict[str, Any]
) -> list[tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]]:
    """The completed turns before `run` in its session, in order: each one's row, its images
    (those still stored) and its journal. A turn that failed or was cancelled is left out.
    From the newest back, turns keep their images while those add up to
    REPLAYED_IMAGE_BYTES at most; the first turn past it and every one before it are
    replayed without theirs (their text and journals stay)."""
    where = "session_id=? AND seq<? AND status='completed'"
    params = (run["session_id"], run["seq"])
    rows = db.execute(
        f"SELECT id, input, attachments FROM trans_agent_runs WHERE {where} ORDER BY seq", params
    ).fetchall()
    journals: dict[str, dict[str, Any]] = {row["id"]: {} for row in rows}
    for step in db.execute(
        "SELECT run_id, name, output FROM trans_agent_steps WHERE run_id IN"
        f" (SELECT id FROM trans_agent_runs WHERE {where})",
        params,
    ).fetchall():
        journals[step["run_id"]][step["name"]] = loads(step["output"])
    left = REPLAYED_IMAGE_BYTES
    replayed = []
    for row in reversed(rows):
        images = _stored(db, loads(row["attachments"], []))
        left -= sum(int(image["bytes"]) for image in images)
        replayed.append((dict(row), images if left >= 0 else [], journals[row["id"]]))
    return replayed[::-1]


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """The `agent.run` job: carry the run on from its journal until it answers, waits for
    a person, fails, or uses its turns."""
    run_id = payload["run_id"]
    with transaction(ctx.database_url) as db:
        run = _run_row(db, run_id)
        if run["status"] not in ACTIVE or run["job_id"] != ctx.job_id:
            return ctx.finish(db, {"run_id": run_id, "status": run["status"], "skipped": True})
        agent = db.execute("SELECT * FROM master_agents WHERE id=?", (run["agent_id"],)).fetchone()
        version = db.execute(
            "SELECT id, prompt_key, version, digest, `system`, user_template"
            " FROM master_prompt_versions WHERE id=?",
            (run["prompt_version_id"],),
        ).fetchone()
        provider = db.execute(
            "SELECT * FROM master_providers WHERE id=?", (run["provider_id"],)
        ).fetchone()
        attached = [files.get(db, file_id) for file_id in loads(run["attachments"], [])]
        journal = {
            step["name"]: loads(step["output"])
            for step in db.execute(
                "SELECT name, output FROM trans_agent_steps WHERE run_id=?", (run_id,)
            ).fetchall()
        }
        earlier = _earlier(db, run)
        rates = None
        if provider:
            catalog = provider["catalog_id"] or default_catalog(
                provider["kind"], provider["base_url"]
            )
            rates = pricing.find_rates(db, catalog, run["model"])
        clause, fence = _fenced(ctx)
        db.execute(
            f"UPDATE trans_agent_runs SET status='running', updated_at=? WHERE id=?"
            f" AND EXISTS (SELECT 1{clause})",
            (stamp(), run_id, *fence),
        )
    if not provider or not version:
        return _close(ctx, run_id, "failed", run["turns"], error="Its provider or prompt is gone.")
    provider = dict(provider)
    version = dict(version)
    names = loads(agent["tools"], []) if agent else []
    known = tools.registered()
    offered = {name: known[name] for name in names if name in known}
    definitions = [tool.definition() for tool in offered.values()]
    max_turns = int(agent["max_turns"]) if agent else 8
    max_tokens = agent["max_tokens"] if agent else None
    if max_tokens is None and provider["kind"] == "anthropic":
        max_tokens = (rates.output_limit if rates else None) or runs.ANTHROPIC_MAX_TOKENS
    spec = providers.spec_for(
        provider,
        run["model"],
        temperature=agent["temperature"] if agent else None,
        max_tokens=max_tokens,
        effort=agent["reasoning_effort"] if agent else None,
    )
    record = runs.Recorder(
        provider=provider,
        model=run["model"],
        prompt_key=version["prompt_key"],
        version=version,
        rates=rates,
        database_url=ctx.database_url,
        source="job",
        user_id=ctx.user_id,
        job_id=ctx.job_id,
        run_id=run_id,
    )
    patience = runs.Patience(runs.MAX_WAIT_SECONDS)
    system = version["system"]
    turns = [
        *(
            turn
            for before, images, steps in earlier
            for turn in _replayed(_asked(version, before, images), steps)
        ),
        _asked(version, run, attached),
    ]

    for n in range(1, max_turns + 1):
        name = _model_step(n)
        if name in journal:
            said = journal[name]
        else:
            started = stamp()
            request = {
                "system": system,
                "input": run["input"],
                "attachments": [row["id"] for row in attached],
                "turns": len(turns),
                "tools": list(offered),
            }
            try:
                reply, spec = runs.call_with_retries(
                    provider["id"],
                    spec,
                    lambda current: chat(current, system, turns, definitions),
                    request=request,
                    record=record,
                    retries=2,
                    stop=ctx.lost,
                    patience=patience,
                )
            except ProviderError as failed:
                return _close(ctx, run_id, "failed", n - 1, error=str(failed.detail))
            answer = reply.text or dumps([asdict(c) for c in reply.calls])
            if problem := _unusable(reply):
                record(reply.usage, reply.latency_ms, "error", problem, request, answer)
                return _close(ctx, run_id, "failed", n - 1, error=problem)
            record(reply.usage, reply.latency_ms, "ok", None, request, answer)
            said = {
                "text": reply.text,
                "calls": [asdict(c) for c in reply.calls],
                "call_id": record.call_ids[-1],
            }
            _step(ctx, run_id, name, "model", said, started)
        called = _calls(said)
        if not called:
            return _close(ctx, run_id, "completed", n, answer=said["text"])
        turns.append(Turn("assistant", said["text"], calls=called))
        for i, call in enumerate(called, 1):
            label = f"{n}.{i}"
            step = _tool_step(n, i, call.name)
            if step in journal:
                output = journal[step]["output"]
            else:
                started = stamp()
                tool = offered.get(call.name)
                decided = journal.get(f"approval {label}")
                ran = False  # an unknown tool, a rejected call, bad arguments: it didn't run
                if tool is None:
                    output = f"There's no tool named {call.name} for this agent."
                elif not tool.read_only and decided is None:
                    awaiting = tools.describe(tool, call.arguments)
                    return _close(
                        ctx, run_id, "waiting", n, approval_label=label, awaiting=awaiting
                    )
                elif tool.read_only or decided["decision"] == APPROVED:
                    if ctx.lost():
                        raise Cancelled("Run stopped.")
                    context = tools.ToolContext(ctx.database_url, run_id, step)
                    output, ran = tools.run(tool, call.arguments, context)
                else:
                    output = "The person rejected this action."
                    if decided.get("reason"):
                        output += f" Their note: {decided['reason']}"
                result = {
                    "name": call.name,
                    "arguments": call.arguments,
                    "output": output,
                    "ran": ran,
                }
                _step(ctx, run_id, step, "tool", result, started)
            turns.append(Turn("tool", call_id=call.id, name=call.name, result=output))
        ctx.progress(n, max_turns, f"turn {n} of {max_turns}")
    return _close(
        ctx,
        run_id,
        "failed",
        max_turns,
        error=f"The agent used its {max_turns} turns without answering.",
    )
