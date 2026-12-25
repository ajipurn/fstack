"""`uv run tasks.py worker` — leased job loop. Run it as its own process/service; API
restarts don't stop it and it never replays a job whose lease was lost."""

import logging
import signal
import socket
import threading
import time
from typing import Any

from app.core.config import feature_settings, get_settings
from app.core.exceptions import AppError, Cancelled
from app.core.utils import loads, stamp, uid
from app.db.migrations import check_schema
from app.db.session import transaction
from app.llm import output
from app.llm.errors import scrub
from app.services import jobs, tools
from app.workers import handlers
from app.workers.handlers import FINISHED, JobContext

log = logging.getLogger("worker")


class Progress:
    """A running job's progress reports. The first is written at once, then at most one
    every jobs.PROGRESS_SECONDS; one in between waits for the next report, the next
    heartbeat or the job's outcome. A write that finds the job gone marks the lease lost."""

    def __init__(self, database_url: str, job_id: str, token: str, lost: threading.Event):
        self.database_url = database_url
        self.job_id = job_id
        self.token = token
        self.lost = lost
        self.lock = threading.Lock()  # handlers may report from threads of their own
        self.pending: dict[str, Any] | None = None
        self.written = float("-inf")

    def __call__(self, done: int, total: int | None = None, message: str = "") -> None:
        value = jobs.progress_value(done, total, message)  # a bad value fails the handler
        with self.lock:
            self.pending = value
            if time.monotonic() - self.written >= jobs.PROGRESS_SECONDS:
                self._write()

    def flush(self) -> None:
        with self.lock:
            self._write()

    def take(self) -> dict[str, Any] | None:
        """The report not written yet, to write with the outcome."""
        with self.lock:
            value, self.pending = self.pending, None
            return value

    def peek(self) -> dict[str, Any] | None:
        """The report not written yet, left in place: for a handler's own outcome write
        (JobContext.finish), whose transaction may still roll back."""
        with self.lock:
            return self.pending

    def _write(self) -> None:  # under the lock: one write at a time, in order
        if self.pending is None or self.lost.is_set():
            return
        value, self.pending = self.pending, None
        self.written = time.monotonic()
        try:
            with transaction(self.database_url) as db:
                if not jobs.report(db, self.job_id, self.token, value):
                    self.lost.set()  # cancelled or interrupted: stop early
        except Exception:  # noqa: BLE001 — progress is only shown; the job goes on
            log.warning("progress update failed for job %s", self.job_id)


def process_one(database_url: str) -> bool:
    claimed = _next(database_url)
    if not claimed:
        return False
    _run(database_url, *claimed)
    return True


def _next(database_url: str) -> tuple[dict[str, Any], str] | None:
    with transaction(database_url) as db:
        jobs.expire_leases(db)
        return jobs.claim(db)


def _run(database_url: str, job: dict[str, Any], token: str) -> None:
    lost = threading.Event()
    done = threading.Event()
    progress = Progress(database_url, job["id"], token, lost)

    def beat() -> None:
        # Beats until the handler returns, also once the lease is lost: a job cancelled
        # meanwhile keeps its lease renewed, so nobody requeues it while this run goes on.
        while not done.wait(jobs.HEARTBEAT_SECONDS):
            try:
                with transaction(database_url) as db:
                    if not jobs.heartbeat(db, job["id"], token):
                        lost.set()
            except Exception:  # noqa: BLE001 — a missed beat is retried next tick
                log.warning("heartbeat failed for job %s", job["id"])
            progress.flush()

    beater = threading.Thread(target=beat, daemon=True)
    beater.start()
    result: Any = None
    error: str | None = None
    status: str | None = None
    try:
        handler = handlers.registered().handlers[job["kind"]]
        ctx = JobContext(
            job["id"], database_url, job["created_by"], lost.is_set, token, progress, progress.peek
        )
        result = handler(loads(job["payload"], {}), ctx)
    except Cancelled as exc:
        status, error = "cancelled", str(exc.detail)
    except AppError as exc:
        error = str(exc.detail)
    except Exception as exc:  # noqa: BLE001
        log.exception("job %s failed", job["id"])
        error = scrub(f"{type(exc).__name__}: {exc}")
    finally:
        done.set()
        beater.join(timeout=2)
    if result is FINISHED:  # the handler recorded it with its own rows
        log.info("job %s succeeded", job["id"])
        return
    finished = False
    if not lost.is_set():
        with transaction(database_url) as db:
            finished = jobs.finish(
                db,
                job["id"],
                token,
                result=result,
                error=error,
                status=status,
                progress=progress.take(),
            )
    if finished:
        log.info("job %s %s", job["id"], status or ("failed" if error else "succeeded"))
        return
    log.warning("job %s lost its lease; result dropped", job["id"])
    with transaction(database_url) as db:  # cancelled meanwhile: this run has now stopped
        jobs.release(db, job["id"], token)


def _loop(database_url: str, stop: threading.Event, looking: threading.Lock) -> None:
    while not stop.is_set():
        try:
            with looking:  # one idle slot looks for all: more slots don't ask more often
                if stop.is_set():
                    return
                claimed = _next(database_url)
                if not claimed:
                    stop.wait(1)
                    continue
            _run(database_url, *claimed)
        except Exception:  # noqa: BLE001
            log.exception("worker iteration failed; lease expiry will recover")
            stop.wait(1)


def _presence(database_url: str, worker_id: str, slots: int, stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            with transaction(database_url) as db:
                db.execute("DELETE FROM sys_worker_heartbeats WHERE id=?", (worker_id,))
                db.execute(
                    "INSERT INTO sys_worker_heartbeats (id, host, last_seen, slots, started_at)"
                    " VALUES (?,?,?,?,?)",
                    (worker_id, socket.gethostname()[:255], time.time(), slots, stamp()),
                )
        except Exception:  # noqa: BLE001
            log.warning("presence update failed")
        stop.wait(jobs.HEARTBEAT_SECONDS)
    with transaction(database_url) as db:
        db.execute("DELETE FROM sys_worker_heartbeats WHERE id=?", (worker_id,))


def serve(database_url: str, stop: threading.Event, concurrency: int) -> None:
    worker_id = uid()
    looking = threading.Lock()
    threads = [
        threading.Thread(target=_presence, args=(database_url, worker_id, concurrency, stop))
    ]
    threads += [
        threading.Thread(target=_loop, args=(database_url, stop, looking), daemon=True)
        for _ in range(concurrency)
    ]
    for thread in threads:
        thread.start()
    log.info("worker %s up · %d slot(s)", worker_id[:8], concurrency)
    for thread in threads:
        thread.join()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    settings = get_settings()
    settings.require_safe_runtime()
    # Features' settings, job kinds, outputs and tools load now: a broken feature stops the
    # worker, not its first job.
    feature_settings()
    handlers.registered()
    output.registered()
    tools.registered()
    check_schema(settings.database_url)
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    serve(settings.database_url, stop, settings.worker_concurrency)


if __name__ == "__main__":
    main()
