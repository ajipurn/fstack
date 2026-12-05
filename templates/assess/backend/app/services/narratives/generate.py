"""Generate narratives in the background (job kind `narrative.generate`).

A run is some participants of one level, with its provider, model, the published prompt
versions of the five sections, the rules and the output language fixed when it is queued.
One run per level is queued or running at a time. Before queueing, each section's prompt
must have a published version that uses `{{payload}}` and no other variable.

The worker reads every participant's inputs once, then calls the model outside any
transaction: one call per paragraph (unit), a participant's units in turn, `concurrency`
participants at once (default 4, at most 16; the model's throttle still caps requests in
flight). A participant is saved, all its paragraphs at once, only when every one of them
came back and passed its checks (checks.py), in a transaction that first checks the job
still holds its lease: once it was cancelled or lost, nothing more is saved. A participant
whose inputs can't be written from is skipped with the reason; one whose call failed is
marked failed with the reason. Retry runs the same job again (`jobs.requeue`, so its calls
stay on it): only the failed participants, and those a stopped run never reached.

Spec: docs/narratives.md §11.
"""

import time
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from itertools import islice
from threading import Event
from typing import TYPE_CHECKING, Any

from app.core.exceptions import Cancelled, Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, transaction
from app.llm.templates import placeholders
from app.schemas.models import RunPrompt
from app.services import audit, calls, jobs, runs
from app.services.narratives import (
    checks,
    inputs,
    levels,
    library,
    ranking,
    selection,
    settings,
)
from app.services.narratives.selection import SECTIONS, ParticipantInput, Plan, Unit

if TYPE_CHECKING:
    from app.workers.handlers import JobContext

KIND = "narrative.generate"
MAX_PARTICIPANTS = 1000
CONCURRENCY = 4
MAX_CONCURRENCY = 16
ACTIVE = ("queued", "running")
STATUSES = ("queued", "succeeded", "failed", "skipped")
STOPPED = "Narrative generation stopped."


def prompts(db: Connection, provider_id: str, model: str) -> dict[str, runs.Plan]:
    """Each section's active prompt version on this provider and model, checked: published,
    and using {{payload}} and nothing else."""
    found = {}
    for key, section in SECTIONS.items():
        name = section.prompt
        if not db.execute("SELECT 1 FROM master_prompts WHERE `key`=?", (name,)).fetchone():
            raise Unprocessable(f"Add the {name} prompt first: `uv run tasks.py seed` adds it.")
        plan = runs.resolve(db, RunPrompt(prompt_key=name, provider_id=provider_id, model=model))
        version = plan.version
        if version["status"] != "published":
            raise Unprocessable(f"Publish a version of the {name} prompt first.")
        if set(placeholders(version["system"], version["user_template"])) != {"payload"}:
            raise Unprocessable(
                f"The {name} prompt must use {{{{payload}}}} and no other variable."
            )
        found[key] = plan
    return found


def _no_other_run(db: Connection, level: str, run_id: str | None = None) -> None:
    """One run per level is queued or running at a time. Starting one locks the level's
    library rows first, so two requests can't both find none (MySQL)."""
    if db.dialect == "mysql":
        db.execute(
            "SELECT code FROM master_competencies WHERE level=? ORDER BY code FOR UPDATE", (level,)
        )
    found = db.execute(
        "SELECT r.id FROM trans_narrative_runs r JOIN trans_jobs j ON j.id=r.job_id"
        " WHERE r.level=? AND j.status IN ('queued','running') AND r.id<>? LIMIT 1",
        (level, run_id or ""),
    ).scalar()
    if found:
        raise Conflict(f"A narrative run for {level} is already queued or running.")


def start(
    db: Connection,
    actor: dict[str, Any],
    *,
    level: str,
    participant_ids: list[str],
    provider_id: str,
    model: str,
    concurrency: int = CONCURRENCY,
    by: str,
) -> dict[str, Any]:
    """Queue a run for these participants of `level`. Regenerating one participant is a run
    of their own."""
    stored = library.catalog(db).level_of(level)
    if stored is None:
        raise Unprocessable(f"No library has the level {level}: import it first.")
    ids = sorted(set(participant_ids))
    if not 1 <= len(ids) <= MAX_PARTICIPANTS:
        raise Unprocessable(f"Choose 1 to {MAX_PARTICIPANTS} participants.")
    if not 1 <= concurrency <= MAX_CONCURRENCY:
        raise Unprocessable(f"Concurrency is 1 to {MAX_CONCURRENCY}.")
    known: set[str] = set()
    for at in range(0, len(ids), inputs.BATCH):
        batch = ids[at : at + inputs.BATCH]
        marks = ",".join("?" for _ in batch)
        known |= {
            row["id"]
            for row in db.execute(
                f"SELECT id FROM trans_participants WHERE level=? AND id IN ({marks})",
                (stored, *batch),
            ).fetchall()
        }
    if outside := len(set(ids) - known):
        raise NotFound(f"{outside} of the chosen participants aren't at the {stored} level.")
    if not levels.load(db):
        raise Unprocessable("Set the rating levels first.")
    _no_other_run(db, stored)
    plans = prompts(db, provider_id, model)
    first = next(iter(plans.values()))
    language = settings.language(db)
    run_id = uid()
    job = jobs.enqueue(db, KIND, {"run_id": run_id}, actor["id"])
    db.execute(
        "INSERT INTO trans_narrative_runs (id, job_id, level, provider_id, provider, model,"
        " prompts, ranking_rule, selection_rule, language, concurrency, created_by, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            run_id,
            job["id"],
            stored,
            first.provider["id"],
            first.provider["name"],
            first.model_spec.model,
            dumps(
                {
                    section: {
                        "key": plan.prompt_key,
                        "version_id": plan.version["id"],
                        "version": plan.version["version"],
                        "digest": plan.version["digest"],
                    }
                    for section, plan in plans.items()
                }
            ),
            ranking.RULE,
            selection.RULE,
            language,
            concurrency,
            by,
            stamp(),
        ),
    )
    db.executemany(
        "INSERT INTO trans_narrative_run_participants (run_id, participant_id, status)"
        " VALUES (?,?,'queued')",
        [(run_id, pid) for pid in ids],
    )
    audit.record(
        db,
        actor,
        f"narrative_run:{run_id}",
        "narrative.run_queued",
        {
            "by": by,
            "level": stored,
            "participants": len(ids),
            "provider": first.provider["name"],
            "model": first.model_spec.model,
            "language": language,
        },
    )
    return run(db, run_id)


_RUN = (
    "SELECT r.id, r.job_id, r.level, r.provider_id, r.provider, r.model, r.prompts,"
    " r.ranking_rule, r.selection_rule, r.language, r.concurrency, r.created_by, r.created_at,"
    " j.status, j.error, j.progress, j.started_at, j.finished_at, j.lease_token, j.lease_until"
    " FROM trans_narrative_runs r JOIN trans_jobs j ON j.id=r.job_id"
)


def _public(row: dict[str, Any], counts: dict[str, int], usage: dict[str, Any] | None) -> dict:
    held = row["lease_token"] is not None and (row["lease_until"] or 0) > time.time()
    return {
        **{k: v for k, v in row.items() if k not in ("lease_token", "lease_until")},
        "prompts": loads(row["prompts"], {}),
        "progress": loads(row["progress"]),
        # Cancelled while it ran, and that run hasn't returned yet: it can't be retried now.
        "stopping": row["status"] == "cancelled" and held,
        "counts": {status: counts.get(status, 0) for status in STATUSES},
        "usage": usage,
    }


def _counts(db: Connection, run_ids: list[str]) -> dict[str, dict[str, int]]:
    found: dict[str, dict[str, int]] = {}
    for at in range(0, len(run_ids), inputs.BATCH):
        batch = run_ids[at : at + inputs.BATCH]
        marks = ",".join("?" for _ in batch)
        for row in db.execute(
            "SELECT run_id, status, COUNT(*) AS n FROM trans_narrative_run_participants"
            f" WHERE run_id IN ({marks}) GROUP BY run_id, status",
            batch,
        ).fetchall():
            found.setdefault(row["run_id"], {})[row["status"]] = int(row["n"])
    return found


def run(db: Connection, run_id: str) -> dict[str, Any]:
    """A run with each participant's status and reason, and what its calls cost."""
    row = db.execute(_RUN + " WHERE r.id=?", (run_id,)).fetchone()
    if row is None:
        raise NotFound("No such narrative run.")
    people = [
        dict(p)
        for p in db.execute(
            "SELECT p.participant_id, t.ref, t.name, p.status, p.reason, p.narrative_id,"
            " p.finished_at FROM trans_narrative_run_participants p"
            " LEFT JOIN trans_participants t ON t.id=p.participant_id WHERE p.run_id=?"
            " ORDER BY t.ref, p.participant_id",
            (run_id,),
        ).fetchall()
    ]
    counts: dict[str, int] = {}
    for person in people:
        counts[person["status"]] = counts.get(person["status"], 0) + 1
    usage = calls.by_job(db, [row["job_id"]])[row["job_id"]]
    return {**_public(row, counts, usage), "participants": people}


def recent(db: Connection, level: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
    """The latest runs (of `level`), newest first, with their counts and cost."""
    where, values = (" WHERE r.level=?", [level]) if level else ("", [])
    rows = db.execute(
        _RUN + where + " ORDER BY r.created_at DESC, r.id DESC LIMIT ?", (*values, limit)
    ).fetchall()
    counts = _counts(db, [row["id"] for row in rows])
    usage = calls.by_job(db, [row["job_id"] for row in rows])
    return [_public(row, counts.get(row["id"], {}), usage[row["job_id"]]) for row in rows]


def retry(db: Connection, actor: dict[str, Any], run_id: str, *, by: str) -> dict[str, Any]:
    """Run the failed participants again, and those a stopped run never reached, in the same
    job: its earlier calls stay on it, and its pinned prompts and model are used again."""
    found = run(db, run_id)
    _no_other_run(db, found["level"], run_id)
    jobs.requeue(db, found["job_id"])
    db.execute(
        "UPDATE trans_narrative_run_participants SET status='queued', reason=NULL,"
        " finished_at=NULL WHERE run_id=? AND status='failed'",
        (run_id,),
    )
    again = run(db, run_id)
    audit.record(
        db,
        actor,
        f"narrative_run:{run_id}",
        "narrative.run_retried",
        {"by": by, "participants": again["counts"]["queued"]},
    )
    return again


def cancel(db: Connection, actor: dict[str, Any], run_id: str, *, by: str) -> dict[str, Any]:
    """Stop a run: queued, it never starts; running, it saves no more participants."""
    jobs.cancel(db, run(db, run_id)["job_id"])
    audit.record(db, actor, f"narrative_run:{run_id}", "narrative.run_cancelled", {"by": by})
    return run(db, run_id)


# ── the worker ───────────────────────────────────────────────────────────────


class Stop:
    """True once the job is no longer this worker's: cancelled, or its lease lost (the
    worker's own signal), or a save found it so (this run's)."""

    def __init__(self, ctx: "JobContext") -> None:
        self.ctx = ctx
        self.event = Event()

    def __call__(self) -> bool:
        return self.event.is_set() or self.ctx.lost()


def _hold(db: Connection, ctx: "JobContext", stop: Stop) -> None:
    """The job still runs under this worker's lease (locked till the save commits), or
    Cancelled and nothing more is saved."""
    lock = " FOR UPDATE" if db.dialect == "mysql" else ""
    held = db.execute(
        "SELECT id FROM trans_jobs WHERE id=? AND status='running' AND lease_token=?"
        " AND lease_until>?" + lock,
        (ctx.job_id, ctx.lease_token, time.time()),
    ).scalar()
    if stop() or not held:
        stop.event.set()
        raise Cancelled(STOPPED)


def _write(
    units: tuple[Unit, ...], stored: dict[str, Any], ctx: "JobContext", stop: Stop
) -> list[tuple[Unit, runs.RunResult]]:
    """Every unit of one participant, in turn. No database transaction is open."""
    written = []
    for unit in units:
        if stop():
            raise Cancelled(STOPPED)
        prompt = stored["prompts"][unit.section]
        result = runs.run_prompt(
            prompt["key"],
            {"payload": unit.payload},
            provider=stored["provider_id"],
            model=stored["model"],
            prompt_version_id=prompt["version_id"],
            database_url=ctx.database_url,
            source="job",
            user_id=ctx.user_id,
            job_id=ctx.job_id,
            stop=stop,
            validate_output=checks.paragraph(unit, stored["language"]),
        )
        if result.data is None:
            raise Unprocessable("The model returned no paragraph.")
        written.append((unit, result))
    return written


def text_of(unit: Unit, data: dict[str, Any]) -> str:
    """The text a unit's answer is stored as: the executive summary's three paragraphs
    with a blank line between them."""
    if unit.section == "executive_summary":
        return "\n\n".join(data["paragraphs"])
    return data["paragraph"]


def _save(
    db: Connection,
    stored: dict[str, Any],
    found: ParticipantInput,
    order: ranking.Ranking,
    plan: Plan,
    written: list[tuple[Unit, runs.RunResult]],
) -> str:
    narrative_id = uid()
    db.execute(
        "INSERT INTO trans_narratives (id, run_id, participant_id, level, status, source_digest,"
        " ranking_rule, selection_rule, language, inputs, revision, created_at)"
        " VALUES (?,?,?,?,'draft',?,?,?,?,?,1,?)",
        (
            narrative_id,
            stored["id"],
            found.participant_id,
            found.level,
            selection.source_digest(found, order),
            order.rule,
            selection.RULE,
            stored["language"],
            dumps(inputs_of(found, order, plan)),
            stamp(),
        ),
    )
    for unit, result in written:
        data = result.data or {}
        prompt = stored["prompts"][unit.section]
        place = (narrative_id, unit.section, unit.slot)
        db.execute(
            "INSERT INTO trans_narrative_paragraphs (narrative_id, section, slot,"
            " competency_code, paragraph, prompt_key, prompt_version_id, prompt_version,"
            " prompt_digest, payload, payload_digest, library_digest, call_ids)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                *place,
                unit.competency,
                text_of(unit, data),
                prompt["key"],
                prompt["version_id"],
                prompt["version"],
                prompt["digest"],
                dumps(unit.payload),
                unit.digest,
                unit.library_digest,
                dumps(result.call_ids),
            ),
        )
        actions = {action.code: action for action in unit.actions}
        points = data.get("used_items") or []
        db.executemany(
            "INSERT INTO trans_narrative_points (narrative_id, section, slot, point_no, mark,"
            " list, item_no, text) VALUES (?,?,?,?,?,?,?,?)",
            [
                (
                    *place,
                    number,
                    actions[used["key_actions"][0]].mark,
                    used["list"],
                    used["item"],
                    unit.offered[used["list"]][used["item"] - 1],
                )
                for number, used in enumerate(points, start=1)
            ],
        )
        db.executemany(
            "INSERT INTO trans_narrative_point_actions (narrative_id, section, slot, point_no,"
            " key_action_code, activity) VALUES (?,?,?,?,?,?)",
            [
                (*place, number, code, actions[code].activity[:255])
                for number, used in enumerate(points, start=1)
                for code in dict.fromkeys(used["key_actions"])
            ],
        )
    return narrative_id


def inputs_of(found: ParticipantInput, order: ranking.Ranking, plan: Plan) -> dict[str, Any]:
    """What a narrative keeps of how it was planned: the ranking with `decided_by`, the
    overall category, the sections left out and the plan's issues."""
    category = found.category
    return {
        "ranking": order.as_dict(),
        "mean": found.mean,
        "category": (
            {"score": category.score, "label": category.label} if category is not None else None
        ),
        "skipped": list(plan.skipped),
        "issues": list(plan.issues),
    }


def _finish(
    db: Connection,
    run_id: str,
    pid: str,
    status: str,
    reason: str | None,
    narrative_id: str | None = None,
) -> None:
    db.execute(
        "UPDATE trans_narrative_run_participants SET status=?, reason=?, narrative_id=?,"
        " finished_at=? WHERE run_id=? AND participant_id=?",
        (status, reason[:1000] if reason else None, narrative_id, stamp(), run_id, pid),
    )


def _reason(exc: Exception) -> str:
    return str(getattr(exc, "detail", None) or exc or type(exc).__name__)


def execute(run_id: str, ctx: "JobContext") -> dict[str, Any]:
    with transaction(ctx.database_url, write=False) as db:
        row = db.execute(
            "SELECT id, job_id, level, provider_id, model, prompts, language, concurrency"
            " FROM trans_narrative_runs WHERE id=?",
            (run_id,),
        ).fetchone()
        if row is None or row["job_id"] != ctx.job_id:
            raise Unprocessable(
                "This job doesn't run that narrative run: queue narratives with"
                " POST /api/narratives/runs, and retry one there."
            )
        stored = {**row, "prompts": loads(row["prompts"], {})}
        ids = [
            r["participant_id"]
            for r in db.execute(
                "SELECT participant_id FROM trans_narrative_run_participants"
                " WHERE run_id=? AND status IN ('queued','failed')",
                (run_id,),
            ).fetchall()
        ]
        found = inputs.read(db, stored["level"], ids)
    work: list[tuple[ParticipantInput, ranking.Ranking, Plan]] = []
    skipped: list[tuple[str, str]] = []
    gone = sorted(set(ids) - set(found.participants))
    skipped += [(pid, "No longer a participant at this level.") for pid in gone]
    for pid, entry in found.participants.items():  # in ref order
        if entry.skip or found.library is None:
            skipped.append((pid, entry.skip or "Their level has no library."))
            continue
        order = ranking.rank(entry.competencies)
        work.append((entry, order, selection.plan(found.library, entry, order, row["language"])))
    stop = Stop(ctx)
    if skipped:
        with transaction(ctx.database_url) as db:
            _hold(db, ctx, stop)
            for pid, reason in skipped:
                _finish(db, run_id, pid, "skipped", reason)
    tally = {"succeeded": 0, "failed": 0, "skipped": len(skipped)}

    def report() -> None:
        ctx.progress(
            tally["succeeded"] + tally["failed"],
            len(work),
            f"{tally['succeeded']} written, {tally['failed']} failed, {tally['skipped']} skipped",
        )

    report()
    width = int(row["concurrency"]) or CONCURRENCY
    pending = iter(work)
    with ThreadPoolExecutor(max_workers=width) as pool:
        running: dict[Future, tuple[ParticipantInput, ranking.Ranking, Plan]] = {}
        while True:
            if not stop():
                for item in islice(pending, width - len(running)):
                    running[pool.submit(_write, item[2].units, stored, ctx, stop)] = item
            if not running:
                break
            finished, _ = wait(running, return_when=FIRST_COMPLETED)
            for future in finished:
                entry, order, plan = running.pop(future)
                written: list[tuple[Unit, runs.RunResult]] = []
                reason = None
                try:
                    written = future.result()
                except Cancelled:
                    continue
                except Exception as exc:  # noqa: BLE001 — one participant fails; the rest go on
                    reason = _reason(exc)
                status = "failed" if reason else "succeeded"
                try:
                    with transaction(ctx.database_url) as db:
                        _hold(db, ctx, stop)
                        narrative_id = (
                            None if reason else _save(db, stored, entry, order, plan, written)
                        )
                        _finish(db, run_id, entry.participant_id, status, reason, narrative_id)
                except Cancelled:
                    continue
                tally[status] += 1
                report()
    if stop():
        raise Cancelled(STOPPED)
    if tally["failed"]:
        raise Unprocessable(
            f"{tally['failed']} of {len(work)} participants failed: Retry runs only those."
        )
    return {"run_id": run_id, **tally}
