"""Jobs: priority, progress, requeue in place and fenced outcomes. Service tests take
`any_database` (SQLite, and MySQL with TEST_DATABASE_URL); API tests run on SQLite."""

import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.exceptions import Cancelled, Conflict, Unprocessable
from app.db.session import Connection, transaction
from app.services import audit, jobs
from app.workers import handlers, worker
from app.workers.handlers import JobContext

KIND = "test.steps"


@pytest.fixture()
def steps(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A job kind whose handler the test sets: `steps["run"] = fn(payload, ctx)`."""
    state: dict[str, Any] = {"run": lambda payload, ctx: {"ok": True}}
    monkeypatch.setitem(handlers.HANDLERS, KIND, lambda payload, ctx: state["run"](payload, ctx))
    return state


def enqueue(url: str, priority: int = 0, created_at: str | None = None) -> str:
    with transaction(url) as db:
        job = jobs.enqueue(db, KIND, {"n": 1}, priority=priority)
        if created_at:
            db.execute("UPDATE trans_jobs SET created_at=? WHERE id=?", (created_at, job["id"]))
    return job["id"]


def job(url: str, job_id: str) -> dict[str, Any]:
    with transaction(url, write=False) as db:
        return jobs.get(db, job_id)


def claim(url: str) -> tuple[dict[str, Any], str]:
    with transaction(url) as db:
        claimed = jobs.claim(db)
    assert claimed
    return claimed


@contextmanager
def serving(url: str, slots: int) -> Iterator[None]:
    """The worker, running until the block ends."""
    stop = threading.Event()
    serve = threading.Thread(target=worker.serve, args=(url, stop, slots))
    serve.start()
    try:
        yield
    finally:
        stop.set()
        serve.join(10)
        assert not serve.is_alive()


def finished(url: str, ids: list[str]) -> list[str]:
    """The jobs' statuses once none is queued or running, or after 10 seconds."""
    deadline = time.time() + 10
    while time.time() < deadline:
        statuses = [job(url, i)["status"] for i in ids]
        if not {"queued", "running"} & set(statuses):
            break
        time.sleep(0.05)
    return statuses


# ── priority ─────────────────────────────────────────────────────────────────


def test_claim_takes_the_highest_priority_then_the_oldest(any_database: str, steps) -> None:
    url = any_database
    order = {
        "low": enqueue(url, -1, "2026-01-01T00:00:00.000+00:00"),
        "normal-old": enqueue(url, 0, "2026-01-02T00:00:00.000+00:00"),
        "urgent-new": enqueue(url, 5, "2026-01-05T00:00:00.000+00:00"),
        "urgent-old": enqueue(url, 5, "2026-01-04T00:00:00.000+00:00"),
        "normal-new": enqueue(url, 0, "2026-01-03T00:00:00.000+00:00"),
    }
    claimed = [claim(url)[0]["id"] for _ in order]
    names = {v: k for k, v in order.items()}
    assert [names[i] for i in claimed] == [
        "urgent-old",
        "urgent-new",
        "normal-old",
        "normal-new",
        "low",
    ]
    with transaction(url) as db:
        assert jobs.claim(db) is None


def test_workers_claiming_at_once_get_different_jobs(mysql_database: str, steps) -> None:
    """MySQL: SKIP LOCKED passes over the row another worker is claiming, in its priority
    and in the next, instead of locking the whole queue."""
    url = mysql_database
    first = enqueue(url, 5, "2026-01-01T00:00:00.000+00:00")
    second = enqueue(url, 5, "2026-01-02T00:00:00.000+00:00")
    third = enqueue(url, 0, "2026-01-01T00:00:00.000+00:00")
    with transaction(url) as a, transaction(url) as b, transaction(url) as c:
        taken = [jobs.claim(db) for db in (a, b, c)]
        assert [t[0]["id"] for t in taken if t] == [first, second, third]
        with transaction(url) as d:
            assert jobs.claim(d) is None


def test_priority_is_set_on_submit_and_kept_by_retry(client: TestClient, steps) -> None:
    created = client.post("/api/jobs", json={"kind": KIND, "payload": {}, "priority": 7})
    assert created.status_code == 202 and created.json()["priority"] == 7
    assert client.post("/api/jobs", json={"kind": KIND}).json()["priority"] == 0
    refused = client.post("/api/jobs", json={"kind": KIND, "priority": 101})
    assert refused.status_code == 422 and "-100 to 100" in refused.json()["detail"]
    job_id = created.json()["id"]
    client.post(f"/api/jobs/{job_id}/cancel")
    assert client.post(f"/api/jobs/{job_id}/retry").json()["priority"] == 7


# ── progress ─────────────────────────────────────────────────────────────────


def test_progress_is_stored_on_the_job_and_listed(
    client: TestClient, database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 0)
    seen: list[Any] = []

    def run(payload: dict, ctx: JobContext) -> dict:
        ctx.progress(0, 3, "Starting")
        ctx.progress(2, 3, "  Reading\n  page two  " + "x" * 300)
        listed = client.get("/api/jobs").json()["jobs"]
        seen.append(next(j for j in listed if j["id"] == ctx.job_id)["progress"])
        return {"pages": 3}

    steps["run"] = run
    job_id = client.post("/api/jobs", json={"kind": KIND}).json()["id"]
    assert client.get(f"/api/jobs/{job_id}").json()["progress"] is None
    assert worker.process_one(database)
    message = seen[0]["message"]
    assert seen[0]["done"] == 2 and seen[0]["total"] == 3
    assert message.startswith("Reading page two x") and len(message) == 200
    done = client.get(f"/api/jobs/{job_id}").json()
    assert done["status"] == "succeeded" and done["progress"]["done"] == 2


def test_progress_is_written_at_most_once_a_second_and_the_last_with_the_outcome(
    any_database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = any_database
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 60)
    seen: list[Any] = []

    def run(payload: dict, ctx: JobContext) -> None:
        for done in range(4):
            ctx.progress(done, None, f"step {done}")
            seen.append(job(url, ctx.job_id)["progress"])

    steps["run"] = run
    job_id = enqueue(url)
    assert worker.process_one(url)
    # The first report is written at once; the ones after it wait.
    assert all(p == {"done": 0, "total": None, "message": "step 0"} for p in seen)
    assert job(url, job_id)["progress"] == {"done": 3, "total": None, "message": "step 3"}


def test_a_held_back_report_is_written_with_the_next_heartbeat(
    database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 60)
    monkeypatch.setattr(jobs, "HEARTBEAT_SECONDS", 0.05)
    seen: list[Any] = []

    def run(payload: dict, ctx: JobContext) -> None:
        ctx.progress(1, 2)
        ctx.progress(2, 2)  # held back
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and job(database, ctx.job_id)["progress"]["done"] < 2:
            time.sleep(0.02)
        seen.append(job(database, ctx.job_id)["progress"]["done"])

    steps["run"] = run
    enqueue(database)
    assert worker.process_one(database)
    assert seen == [2]


def test_bad_progress_fails_the_job(database: str, steps) -> None:
    steps["run"] = lambda payload, ctx: ctx.progress(-1, 3)
    job_id = enqueue(database)
    assert worker.process_one(database)
    failed = job(database, job_id)
    assert failed["status"] == "failed" and "negative" in failed["error"]


def test_a_report_that_finds_the_job_cancelled_stops_it(
    database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 0)
    seen: list[bool] = []

    def run(payload: dict, ctx: JobContext) -> dict:
        ctx.progress(1, 10)
        with transaction(database) as db:
            jobs.cancel(db, ctx.job_id)
        ctx.progress(2, 10)
        seen.append(ctx.lost())
        return {"late": True}

    steps["run"] = run
    job_id = enqueue(database)
    assert worker.process_one(database)
    assert seen == [True]
    cancelled = job(database, job_id)
    assert cancelled["status"] == "cancelled" and cancelled["result"] is None
    assert cancelled["progress"] == {"done": 1, "total": 10, "message": ""}


def test_progress_outside_a_worker_goes_nowhere() -> None:
    JobContext("job", "sqlite://", None, lambda: False).progress(1, 2, "fine")


# ── requeue in place ─────────────────────────────────────────────────────────


def test_a_failed_job_runs_again_as_itself(client: TestClient, database: str, steps) -> None:
    runs: list[int] = []

    def run(payload: dict, ctx: JobContext) -> dict:
        runs.append(1)
        ctx.progress(len(runs), 2)
        if len(runs) == 1:
            raise ValueError("disk full")
        return {"runs": len(runs)}

    steps["run"] = run
    job_id = client.post("/api/jobs", json={"kind": KIND, "priority": 3}).json()["id"]
    assert client.post(f"/api/jobs/{job_id}/requeue").status_code == 409  # still queued
    worker.process_one(database)
    failed = client.get(f"/api/jobs/{job_id}").json()
    assert failed["status"] == "failed" and failed["attempts"] == 1

    again = client.post(f"/api/jobs/{job_id}/requeue")
    assert again.status_code == 202
    queued = again.json()
    assert queued["id"] == job_id and queued["status"] == "queued"
    assert queued["attempts"] == 1 and queued["priority"] == 3
    assert queued["error"] is None and queued["progress"] is None
    assert queued["started_at"] is None and queued["finished_at"] is None
    assert client.post(f"/api/jobs/{job_id}/requeue").status_code == 409

    worker.process_one(database)
    done = client.get(f"/api/jobs/{job_id}").json()
    assert done["status"] == "succeeded" and done["attempts"] == 2
    assert done["result"] == {"runs": 2}
    assert client.post(f"/api/jobs/{job_id}/requeue").status_code == 409  # it succeeded
    assert client.post("/api/jobs/nope/requeue").status_code == 404


def test_requeue_checks_the_payload_again(
    client: TestClient, database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    job_id = client.post("/api/jobs", json={"kind": KIND}).json()["id"]
    client.post(f"/api/jobs/{job_id}/cancel")

    def refuse(payload: dict) -> None:
        raise Unprocessable("Invalid test.steps payload: n.")

    monkeypatch.setitem(handlers.CHECKS, KIND, refuse)
    response = client.post(f"/api/jobs/{job_id}/requeue")
    assert response.status_code == 422
    assert client.get(f"/api/jobs/{job_id}").json()["status"] == "cancelled"


def test_the_old_lease_of_a_requeued_job_writes_nothing(any_database: str, steps) -> None:
    url = any_database
    job_id = enqueue(url)
    _, old = claim(url)
    with transaction(url) as db:  # the worker went quiet: its lease runs out
        db.execute("UPDATE trans_jobs SET lease_until=? WHERE id=?", (time.time() - 1, job_id))
        assert jobs.expire_leases(db) == 1
        jobs.requeue(db, job_id)
    _, new = claim(url)
    with transaction(url) as db:
        assert jobs.heartbeat(db, job_id, old) is False
        assert jobs.report(db, job_id, old, jobs.progress_value(9, 9)) is False
        assert jobs.finish(db, job_id, old, error="late failure") is False
    running = job(url, job_id)
    assert running["status"] == "running" and running["attempts"] == 2
    assert running["error"] is None and running["progress"] is None
    with transaction(url) as db:
        assert jobs.finish(db, job_id, new, result={"ok": True}) is True
    assert job(url, job_id)["status"] == "succeeded"


def test_a_job_cancelled_while_it_runs_runs_again_only_once_that_run_returns(
    any_database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its old run may be inside a provider call: the job keeps that run's lease, renewed
    by its worker, until the run returns, so two runs of one job never overlap. The test
    moves the leases' clock itself, so a worker thread the machine starves for a moment
    can't let the lease run out."""
    url = any_database
    clock = [time.time()]
    monkeypatch.setattr(jobs, "time", SimpleNamespace(time=lambda: clock[0]))
    monkeypatch.setattr(jobs, "HEARTBEAT_SECONDS", 0.05)
    started, answer = threading.Event(), threading.Event()
    live: list[str] = []
    most = 0

    def run(payload: dict, ctx: JobContext) -> dict:
        nonlocal most
        live.append(ctx.lease_token)
        most = max(most, len(live))
        started.set()
        answer.wait(10)  # a request in flight
        live.remove(ctx.lease_token)
        return {"done": True}

    steps["run"] = run
    job_id = enqueue(url)
    first = threading.Thread(target=worker.process_one, args=(url,))
    first.start()
    assert started.wait(5)
    with transaction(url) as db:
        held = jobs.cancel(db, job_id)["lease_until"]
    clock[0] += jobs.LEASE_SECONDS / 2  # halfway through that lease, the old worker beats on
    deadline = time.monotonic() + 5
    while job(url, job_id)["lease_until"] <= held:
        assert time.monotonic() < deadline, "the old worker never renewed the lease"
        time.sleep(0.01)
    clock[0] = held + 1  # past the lease it held when cancelled: only those beats keep it
    with transaction(url) as db:
        assert jobs.get(db, job_id)["stopping"]
        with pytest.raises(Conflict, match="still stopping"):
            jobs.requeue(db, job_id)
    answer.set()
    first.join(5)
    cancelled = job(url, job_id)
    assert cancelled["status"] == "cancelled" and cancelled["result"] is None
    assert not cancelled["stopping"] and cancelled["lease_until"] is None
    with transaction(url) as db:
        jobs.requeue(db, job_id)
    assert worker.process_one(url)
    assert job(url, job_id)["status"] == "succeeded" and most == 1


def test_a_cancelled_job_whose_worker_went_quiet_can_run_again(any_database: str, steps) -> None:
    url = any_database
    job_id = enqueue(url)
    _, token = claim(url)
    with transaction(url) as db:
        assert jobs.cancel(db, job_id)["stopping"]
        assert jobs.heartbeat(db, job_id, token) is False  # renewed, and told to stop
        assert jobs.get(db, job_id)["stopping"]
        db.execute("UPDATE trans_jobs SET lease_until=? WHERE id=?", (time.time() - 1, job_id))
        assert jobs.heartbeat(db, job_id, token) is False  # an expired lease stays expired
        assert not jobs.get(db, job_id)["stopping"]
        assert jobs.requeue(db, job_id)["status"] == "queued"


# ── fenced outcomes ──────────────────────────────────────────────────────────


def test_finish_writes_each_outcome_once(any_database: str, steps) -> None:
    url = any_database
    outcomes = {}
    for status in ("succeeded", "failed", "cancelled"):
        job_id = enqueue(url)
        _, token = claim(url)
        with transaction(url) as db:
            error = "broke" if status == "failed" else None
            done = jobs.progress_value(1, 1, "done")
            assert jobs.finish(db, job_id, token, status=status, error=error, progress=done)
            assert not jobs.finish(db, job_id, token, result={"twice": True})
        outcomes[status] = job(url, job_id)
    assert outcomes["succeeded"]["error"] is None
    assert outcomes["failed"]["error"] == "broke"
    assert outcomes["cancelled"]["error"] == "Cancelled."
    assert all(j["status"] == s for s, j in outcomes.items())
    assert all(j["result"] is None and j["progress"]["done"] == 1 for j in outcomes.values())
    with transaction(url) as db, pytest.raises(ValueError):
        jobs.finish(db, job_id, token, status="interrupted")


def test_a_handler_can_end_its_job_as_cancelled(database: str, steps) -> None:
    def run(payload: dict, ctx: JobContext) -> None:
        raise Cancelled("Nothing left to do.")

    steps["run"] = run
    job_id = enqueue(database)
    worker.process_one(database)
    ended = job(database, job_id)
    assert ended["status"] == "cancelled" and ended["error"] == "Nothing left to do."


def test_a_handler_finishes_its_job_with_its_own_rows(any_database: str, steps) -> None:
    url = any_database

    def run(payload: dict, ctx: JobContext) -> object:
        with transaction(ctx.database_url) as db:
            audit.record(db, None, f"job:{ctx.job_id}", "job.saved", {"rows": 3})
            return ctx.finish(db, {"rows": 3})

    steps["run"] = run
    job_id = enqueue(url)
    worker.process_one(url)
    done = job(url, job_id)
    assert done["status"] == "succeeded" and done["result"] == {"rows": 3}
    with transaction(url, write=False) as db:
        assert [e["action"] for e in audit.recent(db, f"job:{job_id}")] == ["job.saved"]


def test_a_cancelled_job_saves_none_of_its_rows(any_database: str, steps) -> None:
    url = any_database

    def run(payload: dict, ctx: JobContext) -> object:
        with transaction(ctx.database_url) as db:
            jobs.cancel(db, ctx.job_id)  # as if someone pressed Cancel just now
        with transaction(ctx.database_url) as db:
            audit.record(db, None, f"job:{ctx.job_id}", "job.saved", {"rows": 3})
            return ctx.finish(db, {"rows": 3})

    steps["run"] = run
    job_id = enqueue(url)
    worker.process_one(url)
    cancelled = job(url, job_id)
    assert cancelled["status"] == "cancelled" and cancelled["result"] is None
    assert cancelled["error"] == "Cancelled."  # the worker's own outcome didn't replace it
    with transaction(url, write=False) as db:
        assert audit.recent(db, f"job:{job_id}") == []


def test_finishing_with_its_own_rows_writes_the_last_report(
    any_database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = any_database
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 60)

    def run(payload: dict, ctx: JobContext) -> object:
        ctx.progress(1, 10, "first")
        ctx.progress(10, 10, "all done")  # held back by the once-a-second limit
        with transaction(ctx.database_url) as db:
            return ctx.finish(db, {"rows": 10})

    steps["run"] = run
    job_id = enqueue(url)
    worker.process_one(url)
    done = job(url, job_id)
    assert done["status"] == "succeeded"
    assert done["progress"] == {"done": 10, "total": 10, "message": "all done"}


def test_a_finish_that_rolled_back_leaves_the_last_report_to_the_worker(
    database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(jobs, "PROGRESS_SECONDS", 60)

    def run(payload: dict, ctx: JobContext) -> object:
        ctx.progress(1, 2)
        ctx.progress(2, 2, "saving")
        with transaction(ctx.database_url) as db:
            ctx.finish(db, {"rows": 2})
            raise ValueError("disk full")  # its rows and the outcome roll back

    steps["run"] = run
    job_id = enqueue(database)
    worker.process_one(database)
    failed = job(database, job_id)
    assert failed["status"] == "failed" and "disk full" in failed["error"]
    assert failed["progress"] == {"done": 2, "total": 2, "message": "saving"}


def test_jobs_page_with_an_offset_and_say_how_many(
    client: TestClient, database: str, steps
) -> None:
    ids = [enqueue(database, created_at=f"2026-01-0{n}T10:00:00.000+00:00") for n in range(1, 5)]
    listed = client.get("/api/jobs?limit=2&offset=1").json()
    assert [j["id"] for j in listed["jobs"]] == [ids[2], ids[1]]
    assert listed["total"] == 4
    assert len(client.get("/api/jobs").json()["jobs"]) == 4


def test_the_newest_jobs_are_read_without_sorting_every_job(
    any_database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every open Overview asks for them again and again, and a sort reads the whole table,
    payloads and results included."""
    plans: list[str] = []
    execute = Connection.execute

    def explained(self: Connection, sql: str, values=()):
        explain = "EXPLAIN QUERY PLAN" if self.dialect == "sqlite" else "EXPLAIN"
        plan = execute(self, f"{explain} {sql}", values).fetchall()
        plans.append(str([dict(row) for row in plan]))
        return execute(self, sql, values)

    with transaction(any_database) as db:
        for _ in range(200):
            # MySQL sorts a table of a few pages whatever its indexes: give these some size.
            jobs.enqueue(db, KIND, {"text": "x" * 8000})
    with transaction(any_database) as db:
        if db.dialect == "mysql":
            db.execute("ANALYZE TABLE trans_jobs").fetchall()
        monkeypatch.setattr(Connection, "execute", explained)
        assert len(jobs.recent(db, 25)) == 25
    assert plans
    for plan in plans:
        assert "filesort" not in plan and "TEMP B-TREE" not in plan, plan


def test_a_brief_list_stays_the_same_through_a_heartbeat(
    client: TestClient, database: str, steps
) -> None:
    """A page that waits for a job polls it: without what no list shows, and nothing in it
    moves while the job does nothing new."""
    job_id = enqueue(database)
    _, token = claim(database)
    whole, brief = client.get("/api/jobs"), client.get("/api/jobs?brief=true")
    [job], [short] = whole.json()["jobs"], brief.json()["jobs"]
    assert job["payload"] == {"n": 1} and job["lease_until"] > time.time()
    assert short == {k: v for k, v in job.items() if k not in ("payload", "result", "lease_until")}
    time.sleep(0.01)
    with transaction(database) as db:
        assert jobs.heartbeat(db, job_id, token)
    assert client.get("/api/jobs").content != whole.content
    assert client.get("/api/jobs?brief=true").content == brief.content


def test_the_status_counts_each_live_workers_slots(client: TestClient, database: str) -> None:
    """A worker runs APP_WORKER_CONCURRENCY jobs at once: the status counts those, not
    processes, and drops a worker that stopped beating."""
    workers = lambda: client.get("/api/health").json()["worker"]["workers"]  # noqa: E731
    stop = threading.Event()
    presence = threading.Thread(target=worker._presence, args=(database, "w-a", 3, stop))
    presence.start()
    try:
        deadline = time.time() + 5
        while workers() == 0 and time.time() < deadline:
            time.sleep(0.05)
        assert workers() == 3
        stale = time.time() - jobs.STALE_WORKER_SECONDS - 1
        with transaction(database) as db:
            for worker_id, slots, seen in (("w-b", 2, time.time()), ("w-gone", 5, stale)):
                db.execute(
                    "INSERT INTO sys_worker_heartbeats (id, host, last_seen, slots, started_at)"
                    " VALUES (?,?,?,?,?)",
                    (worker_id, "h", seen, slots, "2026-12-14T00:00:00.000+00:00"),
                )
        assert workers() == 5
    finally:
        stop.set()
        presence.join()
    assert workers() == 2  # w-a took its heartbeat with it


def test_a_worker_runs_as_many_jobs_at_once_as_it_has_slots(database: str, steps) -> None:
    """Jobs mostly wait for a model. Each here ends only once all of them have started."""
    together = threading.Barrier(6, timeout=10)
    steps["run"] = lambda payload, ctx: {"place": together.wait()}
    ids = [enqueue(database) for _ in range(6)]
    with serving(database, slots=6):
        assert finished(database, ids) == ["succeeded"] * 6


def test_idle_slots_look_for_a_job_in_turn(
    database: str, steps, monkeypatch: pytest.MonkeyPatch
) -> None:
    """More slots don't ask the database more often."""
    looks = []
    claim = jobs.claim
    monkeypatch.setattr(jobs, "claim", lambda db: looks.append(time.time()) or claim(db))
    with serving(database, slots=16):
        time.sleep(1.5)
        assert 1 <= len(looks) <= 3  # one at once, then one a second
        assert finished(database, [enqueue(database)]) == ["succeeded"]


def test_looking_for_lost_jobs_never_waits_for_a_running_one(mysql_database: str, steps) -> None:
    """A slot looks while the others write their jobs' outcomes. An UPDATE over all running
    jobs waited for those rows, and could deadlock with them: the outcome was lost."""
    enqueue(mysql_database)
    enqueue(mysql_database)
    writing, token = claim(mysql_database)
    gone, _ = claim(mysql_database)
    with transaction(mysql_database) as db:
        db.execute("UPDATE trans_jobs SET lease_until=1 WHERE id=?", (gone["id"],))
    with transaction(mysql_database) as slot, transaction(mysql_database) as other:
        assert jobs.finish(slot, writing["id"], token, result={})
        other.execute("SET SESSION innodb_lock_wait_timeout=1")
        assert jobs.expire_leases(other) == 1
        other.execute("SET SESSION innodb_lock_wait_timeout=DEFAULT")
    assert job(mysql_database, writing["id"])["status"] == "succeeded"
    assert job(mysql_database, gone["id"])["status"] == "interrupted"
