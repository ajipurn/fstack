"""Background jobs on MySQL. A job is leased by one worker and fenced by a
lease token; a lost lease marks it `interrupted` — never silently replayed,
because the provider may already have billed the request.

Workers claim the highest `priority` first, then the oldest job. A running job's
handler reports how far it got (`report`), and a failed, interrupted or cancelled job
can run again as itself (`requeue`), so resumable work carries on under one id. Every
write a worker makes is one UPDATE fenced by its lease: once a job was cancelled,
interrupted or taken by another worker, the old lease holder can't overwrite it. A job
cancelled while it runs keeps its lease until that run has returned, so it can't be
queued again, and run twice at once, while the old run is still going."""

import time
from typing import Any

from app.core.exceptions import Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, for_update
from app.workers import handlers

LEASE_SECONDS = 90
HEARTBEAT_SECONDS = 10
STALE_WORKER_SECONDS = 45
PROGRESS_SECONDS = 1.0  # a running job's progress is written at most this often
PROGRESS_MESSAGE_CHARS = 200
PRIORITY_LIMIT = 100  # priorities run from -100 to 100; 0 is the default
OUTCOMES = ("succeeded", "failed", "cancelled")
RERUNNABLE = ("failed", "interrupted", "cancelled")
NOT_RERUNNABLE = "Only failed, interrupted or cancelled jobs can run again."
STOPPING = "The job is still stopping: run it again in a few seconds."
INTERRUPTED = (
    "The worker stopped while this job was running. The provider may have processed "
    "the request; start it again if you want to retry."
)


def public(row: dict[str, Any]) -> dict[str, Any]:
    item = {k: v for k, v in row.items() if k != "lease_token"}
    item["payload"] = loads(row["payload"], {})
    item["result"] = loads(row["result"])
    item["progress"] = loads(row["progress"])
    # Cancelled while it ran, and that run hasn't returned yet: it can't be requeued now.
    item["stopping"] = row["status"] == "cancelled" and _leased(row)
    return item


def _leased(row: dict[str, Any]) -> bool:
    return row["lease_token"] is not None and (row["lease_until"] or 0) > time.time()


def submit(
    db: Connection,
    actor: dict[str, Any],
    kind: str,
    payload: dict[str, Any],
    *,
    priority: int = 0,
) -> dict[str, Any]:
    """A job submitted over the API: its payload is checked before it is queued, so a
    malformed one fails now instead of in the worker."""
    _check(kind, payload)
    return enqueue(db, kind, payload, actor["id"], priority=priority)


def enqueue(
    db: Connection,
    kind: str,
    payload: dict[str, Any],
    user_id: str | None = None,
    *,
    priority: int = 0,
) -> dict[str, Any]:
    """Queue a job. Higher `priority` is claimed first (-100 to 100, default 0)."""
    if kind not in handlers.registered().handlers:
        raise Unprocessable(f"Unknown job kind '{kind}'.")
    if not -PRIORITY_LIMIT <= priority <= PRIORITY_LIMIT:
        raise Unprocessable(f"Priority runs from -{PRIORITY_LIMIT} to {PRIORITY_LIMIT}.")
    job_id = uid()
    db.execute(
        "INSERT INTO trans_jobs (id, kind, payload, status, priority, attempts, created_by,"
        " created_at) VALUES (?,?,?,'queued',?,0,?,?)",
        (job_id, kind, dumps(payload), priority, user_id, stamp()),
    )
    return get(db, job_id)


def _check(kind: str, payload: dict[str, Any]) -> None:
    known = handlers.registered()
    if kind not in known.handlers:
        raise Unprocessable(f"Unknown job kind '{kind}'.")
    if check := known.checks.get(kind):
        check(payload)


def get(db: Connection, job_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM trans_jobs WHERE id=?", (job_id,)).fetchone()
    if not row:
        raise NotFound("Job not found.")
    return public(dict(row))


def recent(
    db: Connection, limit: int = 30, offset: int = 0, *, brief: bool = False
) -> list[dict[str, Any]]:
    """Newest first, `limit` from `offset`. `brief` leaves out what a list doesn't show: a
    job's payload and result, as long as a model's input and answer, and the end of its lease,
    which moves with every heartbeat."""
    rows = db.execute(
        "SELECT * FROM trans_jobs ORDER BY created_at DESC LIMIT ? OFFSET ?",
        (max(1, min(limit, 200)), max(0, offset)),
    ).fetchall()
    jobs = [public(dict(r)) for r in rows]
    if brief:
        for job in jobs:
            del job["payload"], job["result"], job["lease_until"]
    return jobs


def count(db: Connection) -> int:
    return db.execute("SELECT COUNT(*) AS n FROM trans_jobs").fetchone()["n"]


def cancel(db: Connection, job_id: str) -> dict[str, Any]:
    """Queued: it never runs. Running: the worker's next heartbeat or progress report finds
    it cancelled, so the run starts no new request or retry and its result is discarded (a
    request already sent finishes — it may be billed). The job keeps its lease, still
    renewed by that worker, until the run has returned (`release`): till then it is
    `stopping` and can't be requeued."""
    changed = db.execute(
        "UPDATE trans_jobs SET status='cancelled', error='Cancelled.', finished_at=?"
        " WHERE id=? AND status IN ('queued','running')",
        (stamp(), job_id),
    ).rowcount
    if not changed:
        get(db, job_id)
        raise Conflict("Only queued or running jobs can be cancelled.")
    return get(db, job_id)


def retry(db: Connection, actor: dict[str, Any], job_id: str) -> dict[str, Any]:
    """Run a finished-without-success job again, as a new job with the same payload."""
    job = get(db, job_id)
    if job["status"] not in RERUNNABLE:
        raise Conflict("Only failed, interrupted or cancelled jobs can be retried.")
    return submit(db, actor, job["kind"], job["payload"], priority=job["priority"])


def requeue(db: Connection, job_id: str) -> dict[str, Any]:
    """Run a failed, interrupted or cancelled job again as itself: same id, payload and
    priority, so what it already did (its model calls, rows it wrote under its id) stays
    with it and a resumable handler carries on from there. It keeps its place in the queue
    (it is as old as it was) and `attempts` goes on counting."""
    job = get(db, job_id)
    if job["status"] not in RERUNNABLE:
        raise Conflict(NOT_RERUNNABLE)
    if job["stopping"]:
        raise Conflict(STOPPING)
    _check(job["kind"], job["payload"])  # the kind's rules may have changed since
    changed = db.execute(
        "UPDATE trans_jobs SET status='queued', result=NULL, error=NULL, progress=NULL,"
        " started_at=NULL, finished_at=NULL, lease_token=NULL, lease_until=NULL"
        " WHERE id=? AND status IN ('failed','interrupted','cancelled')"
        " AND (lease_token IS NULL OR lease_until IS NULL OR lease_until <= ?)",
        (job_id, time.time()),
    ).rowcount
    if not changed:  # someone requeued it meanwhile (and it may be running, or stopping)
        raise Conflict(STOPPING if get(db, job_id)["stopping"] else NOT_RERUNNABLE)
    return get(db, job_id)


def release(db: Connection, job_id: str, token: str) -> None:
    """The run of a job cancelled while it ran has returned: let its lease go, so the job
    can be requeued."""
    db.execute(
        "UPDATE trans_jobs SET lease_token=NULL, lease_until=NULL"
        " WHERE id=? AND status='cancelled' AND lease_token=?",
        (job_id, token),
    )


def expire_leases(db: Connection) -> int:
    """Looks without a lock first. An UPDATE that looks for them itself locks the running
    jobs' rows, which on MySQL deadlocks with the slots that write those jobs' outcomes."""
    now = time.time()
    expired = db.execute(
        "SELECT id FROM trans_jobs WHERE status='running' AND lease_until <= ?", (now,)
    ).fetchall()
    return sum(
        db.execute(
            "UPDATE trans_jobs SET status='interrupted', error=?, finished_at=?,"
            " lease_token=NULL, lease_until=NULL"
            " WHERE id=? AND status='running' AND lease_until <= ?",
            (INTERRUPTED, stamp(), row["id"], now),
        ).rowcount
        for row in expired
    )


def claim(db: Connection) -> tuple[dict[str, Any], str] | None:
    """The next queued job: the highest priority, then the oldest. One priority level at a
    time, highest first (each found with one index lookup, however long the queue), read
    in index order (ix_jobs_claim): on MySQL SKIP LOCKED then locks only the row it takes,
    and workers claiming at the same moment get different jobs."""
    level = db.execute("SELECT MAX(priority) FROM trans_jobs WHERE status='queued'").scalar()
    row = None
    while level is not None:
        row = db.execute(
            "SELECT * FROM trans_jobs WHERE status='queued' AND priority=?"
            " ORDER BY created_at, id LIMIT 1" + for_update(db),
            (level,),
        ).fetchone()
        if row:
            break
        level = db.execute(  # every job at this level is being claimed: try the next one
            "SELECT MAX(priority) FROM trans_jobs WHERE status='queued' AND priority < ?",
            (level,),
        ).scalar()
    if not row:
        return None
    token = uid()
    claimed = db.execute(
        "UPDATE trans_jobs SET status='running', lease_token=?, lease_until=?,"
        " attempts=attempts+1, started_at=? WHERE id=? AND status='queued'",
        (token, time.time() + LEASE_SECONDS, stamp(), row["id"]),
    ).rowcount
    return (dict(row), token) if claimed else None


def heartbeat(db: Connection, job_id: str, token: str) -> bool:
    """Renew the lease while its run goes on. True while the job is running under it;
    False once it was cancelled, interrupted or taken over: the run should stop. A job
    cancelled meanwhile still has its lease renewed, so it stays `stopping` (and can't be
    requeued) until its run has returned, or its worker has gone quiet for LEASE_SECONDS."""
    now = time.time()
    fenced = "UPDATE trans_jobs SET lease_until=? WHERE id=? AND lease_token=? AND lease_until > ?"
    values = (now + LEASE_SECONDS, job_id, token, now)
    if db.execute(fenced + " AND status='running'", values).rowcount:
        return True
    db.execute(fenced + " AND status='cancelled'", values)
    return False


def progress_value(done: int, total: int | None = None, message: str = "") -> dict[str, Any]:
    """Progress as it is stored and shown: `done` of `total` steps (None while the total
    isn't known) and a short note on what the job is doing."""
    if done < 0 or (total is not None and total < 0):
        raise ValueError("Job progress can't be negative.")
    note = " ".join(message.split())[:PROGRESS_MESSAGE_CHARS]
    return {"done": int(done), "total": None if total is None else int(total), "message": note}


def report(db: Connection, job_id: str, token: str, value: dict[str, Any]) -> bool:
    """Fenced write: the lease holder's progress. False = the job isn't this lease's now."""
    return bool(
        db.execute(
            "UPDATE trans_jobs SET progress=? WHERE id=? AND status='running' AND lease_token=?",
            (dumps(value), job_id, token),
        ).rowcount
    )


def finish(
    db: Connection,
    job_id: str,
    token: str,
    *,
    result: Any = None,
    error: str | None = None,
    status: str | None = None,
    progress: dict[str, Any] | None = None,
) -> bool:
    """Record the outcome: `succeeded`, `failed` (when there's an error) or `cancelled`,
    and the last `progress` when given. One UPDATE fenced by the lease: False, and nothing
    written, once the job was cancelled, interrupted or requeued. A handler that writes
    its own rows calls it in that transaction, so both commit or neither."""
    outcome = status or ("failed" if error else "succeeded")
    if outcome not in OUTCOMES:
        raise ValueError(f"A job finishes as one of {', '.join(OUTCOMES)}.")
    if outcome == "cancelled":
        error = error or "Cancelled."
    values: list[Any] = [
        outcome,
        None if result is None else dumps(result),
        (error or "")[:1000] or None,
        stamp(),
    ]
    sql = "UPDATE trans_jobs SET status=?, result=?, error=?, finished_at=?"
    if progress is not None:
        sql += ", progress=?"
        values.append(dumps(progress))
    sql += ", lease_token=NULL, lease_until=NULL WHERE id=? AND status='running' AND lease_token=?"
    return bool(db.execute(sql, (*values, job_id, token)).rowcount)


def worker_status(db: Connection) -> dict[str, Any]:
    """`workers` counts job slots, not processes: a worker runs APP_WORKER_CONCURRENCY jobs
    at once, so two processes at 2 make 4."""
    cutoff = time.time() - STALE_WORKER_SECONDS
    live = db.execute(
        "SELECT SUM(slots) FROM sys_worker_heartbeats WHERE last_seen > ?", (cutoff,)
    ).scalar()
    queued = db.execute("SELECT COUNT(*) FROM trans_jobs WHERE status='queued'").scalar()
    running = db.execute("SELECT COUNT(*) FROM trans_jobs WHERE status='running'").scalar()
    return {
        "online": bool(live),
        "workers": int(live or 0),
        "queued": int(queued or 0),
        "running": int(running or 0),
    }
