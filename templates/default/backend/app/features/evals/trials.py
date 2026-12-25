"""A run of an eval: every case answered by every candidate, and every answer graded.

A run is one `eval.run` job. It starts from copies of the cases, the checks and each
candidate's prompt text, so what is edited meanwhile, a draft above all, changes nothing in
it. An answer is saved the moment the model gave it, before it is graded, whatever became
of the job by then: it is paid for. A run that stopped, was cancelled, or has answers that
failed carries on with Resume, which requeues its job and asks only for what is missing.
"""

import time
from collections import Counter
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import suppress
from statistics import median
from typing import Any

from app.core.exceptions import AppError, Cancelled, Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, IntegrityError, transaction
from app.features.evals import checks as rules
from app.features.evals.judge import VARIABLES as JUDGE_VARIABLES
from app.features.evals.judge import judge
from app.features.evals.outputs import JUDGE_PROMPT
from app.features.evals.schemas import Candidate, Check, RunCreate
from app.llm.output import names
from app.llm.templates import missing, placeholders
from app.schemas.models import RunPrompt
from app.services import audit, calls, jobs, prompts, runs
from app.workers.handlers import FINISHED, JobContext

JOB_KIND = "eval.run"
ACTIVE = ("queued", "running")
STOPPED_JOBS = ("failed", "interrupted", "cancelled")
# How many answers a run asks for at once: half of the requests a model may have in flight
# (APP_LLM_MAX_IN_FLIGHT), so the worker's other jobs still get theirs.
AT_ONCE = 16
# A candidate whose first answers all failed isn't asked the rest: a wrong key or model name
# fails every time.
GIVE_UP_AFTER = 5
SUMMARY = (
    "r.id, r.set_id, r.prompt_key, r.cases, r.status, r.error, r.job_id, r.created_by,"
    " r.created_at, r.finished_at, j.status AS job_status, j.error AS job_error,"
    " j.lease_until"
)


# ── starting ─────────────────────────────────────────────────────────────────


def _label(case: dict[str, Any]) -> str:
    return case["name"] or f"case {case['position']}"


def _check_cases(checks: Sequence[Check], cases: Sequence[dict[str, Any]]) -> None:
    for check in checks:
        found: dict[str, list[str]] = {}
        for case in cases:
            if problem := rules.problem(check, case["expected"]):
                found.setdefault(problem, []).append(_label(case))
        for problem, labels in found.items():
            raise Unprocessable(
                f"The check “{check.kind}” needs each case's expected answer. These have"
                f" {problem}: {names(labels)}."
            )


def _candidate(
    db: Connection, prompt_key: str, body: Candidate, cases: Sequence[dict[str, Any]]
) -> dict[str, Any]:
    """The candidate as the run keeps it: its version's text and provider as they are now."""
    plan = runs.resolve(
        db,
        RunPrompt(
            prompt_key=prompt_key,
            provider_id=body.provider_id,
            model=body.model,
            prompt_version_id=body.prompt_version_id,
            reasoning_effort=body.reasoning_effort,
        ),
    )
    version = plan.version
    required = placeholders(version["system"], version["user_template"])
    lacking = [_label(case) for case in cases if missing(required, case["variables"])]
    if lacking:
        raise Unprocessable(
            f"Version {version['version']} needs {names(required)}. These cases don't fill in"
            f" all of them: {names(lacking)}."
        )
    return {
        "version_id": version["id"],
        "version": version["version"],
        "draft": int(version["status"] == "draft"),
        "digest": prompts.digest(version["system"], version["user_template"]),
        "system": version["system"],
        "user_template": version["user_template"],
        "provider_id": plan.provider["id"],
        "provider": plan.provider["name"],
        "model": body.model,
        "reasoning_effort": body.reasoning_effort,
    }


def _judge(db: Connection, body: RunCreate) -> tuple[str, str, str]:
    """The judge's provider, model and version of its prompt."""
    if body.judge is None:
        raise Unprocessable("Pick a model to judge: one of the checks needs it.")
    plan = runs.resolve(
        db,
        RunPrompt(
            prompt_key=JUDGE_PROMPT, provider_id=body.judge.provider_id, model=body.judge.model
        ),
    )
    asked = placeholders(plan.version["system"], plan.version["user_template"])
    if unknown := missing(asked, dict.fromkeys(JUDGE_VARIABLES)):
        raise Unprocessable(
            f"The judge's prompt ({JUDGE_PROMPT}) asks for {names(unknown)}, which evals don't"
            f" fill in. It can use {names(JUDGE_VARIABLES)}."
        )
    return plan.provider["id"], body.judge.model, plan.version["id"]


def start(db: Connection, actor: dict[str, Any], set_id: str, body: RunCreate) -> dict[str, Any]:
    """A run of the eval, on copies of all it uses, and the job that carries it. Refused when
    a check can't be made, or a candidate can't be asked, on one of the cases."""
    item = db.execute("SELECT * FROM master_eval_sets WHERE id=?", (set_id,)).fetchone()
    if not item:
        raise NotFound("Eval not found.")
    cases = [
        {**row, "variables": loads(row["variables"], {})}
        for row in db.execute(
            "SELECT position, name, variables, expected FROM master_eval_cases"
            " WHERE set_id=? ORDER BY position",
            (set_id,),
        ).fetchall()
    ]
    checks = [Check.model_validate(check) for check in loads(item["checks"], [])]
    if not cases:
        raise Unprocessable("This eval has no cases yet.")
    if not checks:
        raise Unprocessable("This eval has no checks yet: say what makes an answer pass.")
    _check_cases(checks, cases)
    candidates = [_candidate(db, item["prompt_key"], one, cases) for one in body.candidates]
    asked = Counter(
        (c["version_id"], c["provider_id"], c["model"], c["reasoning_effort"]) for c in candidates
    )
    if len(asked) < len(candidates):
        raise Unprocessable("Two candidates are the same version on the same model.")
    judged = any(check.kind == "judge" for check in checks)
    judging = _judge(db, body) if judged else (None, None, None)

    run_id, now = uid(), stamp()
    job = jobs.enqueue(db, JOB_KIND, {"run_id": run_id}, actor["id"])
    db.execute(
        "INSERT INTO trans_eval_runs (id, set_id, prompt_key, checks, judge_provider_id,"
        " judge_model, judge_version_id, cases, status, job_id, created_by, created_at,"
        " updated_at) VALUES (?,?,?,?,?,?,?,?,'queued',?,?,?,?)",
        (
            run_id,
            set_id,
            item["prompt_key"],
            item["checks"],
            *judging,
            len(cases),
            job["id"],
            actor["id"],
            now,
            now,
        ),
    )
    db.executemany(
        "INSERT INTO trans_eval_candidates (id, run_id, position, version_id, version, draft,"
        " digest, `system`, user_template, provider_id, provider, model, reasoning_effort)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [(uid(), run_id, position, *c.values()) for position, c in enumerate(candidates)],
    )
    db.executemany(
        "INSERT INTO trans_eval_run_cases (id, run_id, position, name, variables, expected)"
        " VALUES (?,?,?,?,?,?)",
        [
            (uid(), run_id, c["position"], c["name"], dumps(c["variables"]), c["expected"])
            for c in cases
        ],
    )
    return run_detail(db, run_id)


# ── reading ──────────────────────────────────────────────────────────────────


def _public(row: dict[str, Any]) -> dict[str, Any]:
    """A run as people see it: one whose job stopped part-way shows how the job stopped, and
    why. `stopping`: it was cancelled, and the answers it was asking for are still coming in,
    so it can't be resumed yet."""
    item = dict(row)
    why, lease = item.pop("job_error"), item.pop("lease_until")
    stopped = row["job_status"] in STOPPED_JOBS
    if row["status"] in ACTIVE and stopped:
        item["status"] = row["job_status"]
        item["error"] = row["error"] or (why if row["job_status"] != "cancelled" else None)
    elif row["status"] in ("failed", "cancelled") and row["job_status"] in ACTIVE:
        # Its job was run again.
        item.update(status=row["job_status"], error=None, finished_at=None)
    stopping = row["job_status"] == "cancelled" and (lease or 0) > time.time()
    resumable = row["status"] != "completed" and stopped and not stopping
    return {**item, "stopping": stopping, "resumable": resumable}


def _row(db: Connection, run_id: str) -> dict[str, Any]:
    row = db.execute(
        f"SELECT {SUMMARY}, r.checks, r.judge_provider_id, r.judge_model, s.name AS eval_name"
        " FROM trans_eval_runs r JOIN master_eval_sets s ON s.id = r.set_id"
        " LEFT JOIN trans_jobs j ON j.id = r.job_id WHERE r.id=?",
        (run_id,),
    ).fetchone()
    if not row:
        raise NotFound("Run not found.")
    return dict(row)


def _candidates(db: Connection, run_ids: Sequence[str]) -> dict[str, list[dict[str, Any]]]:
    """Each run's candidates, in order, without their texts."""
    found: dict[str, list[dict[str, Any]]] = {run_id: [] for run_id in run_ids}
    if not run_ids:
        return found
    rows = db.execute(
        "SELECT id, run_id, position, version_id, version, draft, digest, provider, model,"
        " reasoning_effort FROM trans_eval_candidates"
        f" WHERE run_id IN ({','.join('?' * len(run_ids))}) ORDER BY position",
        tuple(run_ids),
    ).fetchall()
    for row in rows:
        found[row["run_id"]].append({**row, "draft": bool(row["draft"])})
    return found


def count_runs(db: Connection, set_id: str) -> int:
    sql = "SELECT COUNT(*) AS n FROM trans_eval_runs WHERE set_id=?"
    return db.execute(sql, (set_id,)).fetchone()["n"]


def list_runs(
    db: Connection, set_id: str, limit: int = 20, offset: int = 0
) -> list[dict[str, Any]]:
    """Newest first, `limit` from `offset`: each with how many answers of each candidate are
    graded and how many of those passed, and its model calls."""
    rows = db.execute(
        f"SELECT {SUMMARY} FROM trans_eval_runs r LEFT JOIN trans_jobs j ON j.id = r.job_id"
        " WHERE r.set_id=? ORDER BY r.created_at DESC LIMIT ? OFFSET ?",
        (set_id, max(1, min(limit, 200)), max(0, offset)),
    ).fetchall()
    ids = [row["id"] for row in rows]
    usage = calls.by_job(db, [row["job_id"] for row in rows])
    candidates = _candidates(db, ids)
    graded: dict[str, dict[str, int]] = {}
    if ids:
        for row in db.execute(
            "SELECT candidate_id, COUNT(failed) AS graded,"
            " COUNT(CASE WHEN failed='[]' THEN 1 END) AS passed FROM trans_eval_answers"
            f" WHERE run_id IN ({','.join('?' * len(ids))}) GROUP BY candidate_id",
            tuple(ids),
        ).fetchall():
            graded[row["candidate_id"]] = {"graded": row["graded"], "passed": row["passed"]}
    none = {"graded": 0, "passed": 0}
    return [
        {
            **_public(dict(row)),
            "candidates": [{**c, **graded.get(c["id"], none)} for c in candidates[row["id"]]],
            "usage": usage[row["job_id"]],
        }
        for row in rows
    ]


def _change(first: dict[str, Any] | None, answer: dict[str, Any] | None) -> str | None:
    """How a case's answer compares with the first candidate's: only once both are graded."""
    if not first or not answer or first["failed"] is None or answer["failed"] is None:
        return None
    if bool(first["failed"]) == bool(answer["failed"]):
        return "same"
    return "worse" if answer["failed"] else "better"


def _score(answers: Sequence[dict[str, Any] | None]) -> dict[str, Any]:
    """What a candidate's answers come to. Its cost is None once one is unpriced: a partial
    sum would read as the whole cost."""
    given = [a for a in answers if a]
    graded = [a for a in given if a["failed"] is not None]
    asked = [a for a in given if a["latency_ms"] is not None]
    costs = [a["cost_usd"] for a in asked]
    return {
        "graded": len(graded),
        "passed": sum(not a["failed"] for a in graded),
        "errors": sum(a["status"] == "error" for a in given),
        "better": sum(a["change"] == "better" for a in given),
        "worse": sum(a["change"] == "worse" for a in given),
        "compared": sum(a["change"] is not None for a in given),
        "cost_usd": None if None in costs else sum(costs),
        "latency_ms": round(median(a["latency_ms"] for a in asked)) if asked else None,
    }


def run_detail(db: Connection, run_id: str) -> dict[str, Any]:
    """The run with its candidates' scores and, for each case, each candidate's answer in
    brief: which checks it failed ([]: it passed; None: not graded yet), and whether that is
    `better` or `worse` than the first candidate's, or the `same` (None: one of the two isn't
    graded). `case_detail` has the texts."""
    row = _row(db, run_id)
    item = {**_public(row), "checks": loads(row["checks"], [])}
    provider = db.execute(
        "SELECT name FROM master_providers WHERE id=?", (row["judge_provider_id"],)
    ).fetchone()
    item["judge_provider"] = provider["name"] if provider else None
    item["usage"] = calls.by_job(db, [row["job_id"]])[row["job_id"]]
    candidates = _candidates(db, [run_id])[run_id]
    given = {
        (a["case_id"], a["candidate_id"]): {
            "status": a["status"],
            "failed": loads(a["failed"]),
            "error": a["error"],
            "cost_usd": a["cost_usd"],
            "latency_ms": a["latency_ms"],
        }
        for a in db.execute(
            "SELECT case_id, candidate_id, status, failed, error, cost_usd, latency_ms"
            " FROM trans_eval_answers WHERE run_id=?",
            (run_id,),
        ).fetchall()
    }
    item["results"] = []
    for case in db.execute(
        "SELECT id, position, name, SUBSTR(variables, 1, 200) AS preview"
        " FROM trans_eval_run_cases WHERE run_id=? ORDER BY position",
        (run_id,),
    ).fetchall():
        answers = [given.get((case["id"], candidate["id"])) for candidate in candidates]
        item["results"].append(
            {**case, "answers": [a and {**a, "change": _change(answers[0], a)} for a in answers]}
        )
    item["candidates"] = [
        {**candidate, **_score([result["answers"][n] for result in item["results"]])}
        for n, candidate in enumerate(candidates)
    ]
    return item


def case_detail(db: Connection, run_id: str, case_id: str) -> dict[str, Any]:
    """One case of a run in full: what went in, what was expected, and each candidate's
    answer with a verdict per check, in the run's order (None: not asked yet)."""
    case = db.execute(
        "SELECT id, position, name, variables, expected FROM trans_eval_run_cases"
        " WHERE id=? AND run_id=?",
        (case_id, run_id),
    ).fetchone()
    if not case:
        raise NotFound("That run has no such case.")
    answers = {
        row["candidate_id"]: {**row, "verdicts": loads(row["verdicts"])}
        for row in db.execute(
            "SELECT candidate_id, status, output, verdicts, error, cost_usd, latency_ms"
            " FROM trans_eval_answers WHERE case_id=?",
            (case_id,),
        ).fetchall()
    }
    return {
        **case,
        "variables": loads(case["variables"], {}),
        "answers": [answers.get(c["id"]) for c in _candidates(db, [run_id])[run_id]],
    }


# ── stopping and carrying on ─────────────────────────────────────────────────


def cancel(db: Connection, run_id: str) -> dict[str, Any]:
    """The answers there stay, and Resume asks for the rest."""
    run = _row(db, run_id)
    if run["status"] not in ACTIVE and run["job_status"] not in ACTIVE:
        raise Conflict("This run has finished already.")
    if run["job_status"] in ACTIVE:
        jobs.cancel(db, run["job_id"])
    now = stamp()
    db.execute(
        "UPDATE trans_eval_runs SET status='cancelled', updated_at=?, finished_at=? WHERE id=?",
        (now, now, run_id),
    )
    return run_detail(db, run_id)


def resume(db: Connection, run_id: str) -> dict[str, Any]:
    """Carry on with a run that stopped, was cancelled or has answers that failed: only what
    is missing is asked for."""
    run = _public(_row(db, run_id))
    if not run["resumable"] and not run["stopping"]:  # stopping: requeue says to wait
        raise Conflict("Only a run that stopped, or has answers that failed, can be resumed.")
    jobs.requeue(db, run["job_id"])
    db.execute(
        "UPDATE trans_eval_runs SET status='queued', error=NULL, updated_at=?, finished_at=NULL"
        " WHERE id=?",
        (stamp(), run_id),
    )
    return run_detail(db, run_id)


def _stop_job(db: Connection, run: dict[str, Any]) -> None:
    if run["job_status"] in ACTIVE:
        with suppress(Conflict):  # it finished meanwhile: nothing to stop
            jobs.cancel(db, run["job_id"])


def stop_all(db: Connection, set_id: str) -> None:
    """Stop the jobs of the eval's runs still going, before the eval is deleted."""
    for run in db.execute(
        f"SELECT {SUMMARY} FROM trans_eval_runs r JOIN trans_jobs j ON j.id = r.job_id"
        " WHERE r.set_id=? AND j.status IN ('queued','running')",
        (set_id,),
    ).fetchall():
        _stop_job(db, run)


def delete(db: Connection, actor: dict[str, Any], run_id: str) -> None:
    """The run goes with its answers; its model calls stay in Usage."""
    run = _row(db, run_id)
    _stop_job(db, run)
    db.execute("DELETE FROM trans_eval_runs WHERE id=?", (run_id,))
    audit.record(db, actor, f"eval-run:{run_id}", "eval.run_deleted", {"eval": run["set_id"]})


# ── the job ──────────────────────────────────────────────────────────────────


class Trial:
    """One attempt at a run, in the worker: what it asks and how it grades."""

    def __init__(self, db: Connection, run: dict[str, Any], ctx: JobContext) -> None:
        self.run = run
        self.ctx = ctx
        self.checks = [Check.model_validate(check) for check in loads(run["checks"], [])]
        self.candidates = [
            dict(row)
            for row in db.execute(
                "SELECT * FROM trans_eval_candidates WHERE run_id=? ORDER BY position",
                (run["id"],),
            ).fetchall()
        ]
        self.cases = [
            {**row, "variables": loads(row["variables"], {})}
            for row in db.execute(
                "SELECT * FROM trans_eval_run_cases WHERE run_id=? ORDER BY position",
                (run["id"],),
            ).fetchall()
        ]
        # The answers an earlier attempt left. One with an output is only graded.
        self.kept = {
            (row["candidate_id"], row["case_id"]): dict(row)
            for row in db.execute(
                "SELECT id, candidate_id, case_id, status, output FROM trans_eval_answers"
                " WHERE run_id=?",
                (run["id"],),
            ).fetchall()
        }
        self.answered: set[str] = set()  # candidates the model answered for, ever
        self.errors = Counter[str]()  # this attempt's failed answers, by candidate
        for row in self.kept.values():
            if row["output"] is not None:
                self.answered.add(row["candidate_id"])

    def todo(self) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        """Case by case, so the table fills from its top."""
        return [
            (candidate, case)
            for case in self.cases
            for candidate in self.candidates
            if self.kept.get((candidate["id"], case["id"]), {}).get("status") != "done"
        ]

    def one(self, candidate: dict[str, Any], case: dict[str, Any]) -> str | None:
        """Answer `case` with `candidate`, unless an earlier attempt did, and grade it. The
        error, if the model couldn't be asked or the judge couldn't."""
        if self.ctx.lost():
            raise Cancelled("The run was stopped.")
        kept = self.kept.get((candidate["id"], case["id"]))
        if kept and kept["output"] is not None:
            return self.grade(kept, case)
        if self.errors[candidate["id"]] >= GIVE_UP_AFTER and candidate["id"] not in self.answered:
            return "It wasn't asked: every answer before it failed."
        try:
            result = runs.run(
                RunPrompt(
                    prompt_key=self.run["prompt_key"],
                    variables=case["variables"],
                    provider_id=candidate["provider_id"],
                    model=candidate["model"],
                    reasoning_effort=candidate["reasoning_effort"],
                ),
                database_url=self.ctx.database_url,
                source="job",
                user_id=self.ctx.user_id,
                job_id=self.ctx.job_id,
                stop=self.ctx.lost,
                version={**candidate, "id": candidate["version_id"]},
            )
        except runs.InvalidAnswer as invalid:
            # An answer all the same, and a wrong one, whatever the checks are.
            self.answered.add(candidate["id"])
            wrong = [rules.Verdict(False, str(invalid)[:500])] * len(self.checks)
            saved = self.save(
                candidate,
                case,
                status="done",
                output=invalid.text,
                verdicts=wrong,
                cost_usd=invalid.cost_usd,
                latency_ms=invalid.latency_ms,
            )
            return self.grade(saved, case)
        except Cancelled:
            raise
        except AppError as failed:
            self.errors[candidate["id"]] += 1
            self.save(candidate, case, status="error", error=str(failed)[:1000])
            return str(failed)
        self.answered.add(candidate["id"])
        # What the app gets from a prompt that answers JSON: the parsed answer.
        output = result.text if result.data is None else dumps(result.data)
        saved = self.save(
            candidate,
            case,
            status="answered",
            output=output,
            cost_usd=result.cost_usd,
            latency_ms=result.latency_ms,
        )
        return self.grade(saved, case)

    def grade(self, answer: dict[str, Any], case: dict[str, Any]) -> str | None:
        if answer["status"] == "done":
            return None
        answer_id, output = answer["id"], answer["output"]
        criteria = [check.value for check in self.checks if check.kind == "judge"]
        judged = iter(())
        if criteria:
            try:
                judged = iter(
                    judge(
                        criteria,
                        variables=case["variables"],
                        expected=case["expected"],
                        answer=output,
                        provider_id=self.run["judge_provider_id"],
                        model=self.run["judge_model"],
                        version_id=self.run["judge_version_id"],
                        ctx=self.ctx,
                    )
                )
            except Cancelled:
                raise
            except AppError as failed:
                error = f"The judge: {failed}"[:1000]
                self.update(answer_id, status="error", error=error)
                return error
        verdicts = [
            next(judged) if check.kind == "judge" else rules.grade(check, output, case["expected"])
            for check in self.checks
        ]
        self.update(answer_id, status="done", verdicts=verdicts)
        return None

    def save(
        self,
        candidate: dict[str, Any],
        case: dict[str, Any],
        *,
        status: str,
        output: str | None = None,
        verdicts: Sequence[rules.Verdict] | None = None,
        error: str | None = None,
        cost_usd: float | None = None,
        latency_ms: int | None = None,
    ) -> dict[str, Any]:
        """The answer the run now has for the case. Not fenced by the lease, unlike the run's
        own row: a job that was just cancelled still keeps the answers it paid for. So an
        attempt that lost its lease may have saved one first: that one stays, and is the one
        to grade."""
        values = (status, output, *_graded(verdicts), error, cost_usd, latency_ms, stamp())
        answer = {"id": uid(), "status": status, "output": output}
        with suppress(IntegrityError), transaction(self.ctx.database_url) as db:
            db.execute(
                "INSERT INTO trans_eval_answers (status, output, verdicts, failed, error,"
                " cost_usd, latency_ms, created_at, id, run_id, candidate_id, case_id)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (*values, answer["id"], self.run["id"], candidate["id"], case["id"]),
            )
            return answer
        with transaction(self.ctx.database_url) as db:
            # There is one: an error is written over, an answer never is.
            db.execute(
                "UPDATE trans_eval_answers SET status=?, output=?, verdicts=?, failed=?,"
                " error=?, cost_usd=?, latency_ms=?, created_at=?"
                " WHERE candidate_id=? AND case_id=? AND output IS NULL",
                (*values, candidate["id"], case["id"]),
            )
            there = db.execute(
                "SELECT id, status, output FROM trans_eval_answers"
                " WHERE candidate_id=? AND case_id=?",
                (candidate["id"], case["id"]),
            ).fetchone()
        if not there:
            raise Cancelled("The run was deleted.")
        return dict(there)

    def update(
        self,
        answer_id: str,
        *,
        status: str,
        verdicts: Sequence[rules.Verdict] | None = None,
        error: str | None = None,
    ) -> None:
        with transaction(self.ctx.database_url) as db:
            db.execute(
                "UPDATE trans_eval_answers SET status=?, verdicts=?, failed=?, error=?"
                " WHERE id=? AND status<>'done'",
                (status, *_graded(verdicts), error, answer_id),
            )


def _graded(verdicts: Sequence[rules.Verdict] | None) -> tuple[str | None, str | None]:
    if verdicts is None:
        return None, None
    return (
        dumps([{"passed": v.passed, "reason": v.reason} for v in verdicts]),
        dumps([n for n, v in enumerate(verdicts) if not v.passed]),
    )


def advance(payload: dict[str, Any], ctx: JobContext) -> Any:
    """The `eval.run` job: ask for the answers the run still lacks, grade them, and close it."""
    run_id = payload["run_id"]
    with transaction(ctx.database_url) as db:
        # The job's row before the run's, as `cancel`, `delete` and `_close` take them: in two
        # orders they could wait for each other.
        if not db.execute(
            "UPDATE trans_jobs SET lease_token=lease_token"
            " WHERE id=? AND status='running' AND lease_token=?",
            (ctx.job_id, ctx.lease_token),
        ).rowcount:
            raise Cancelled("The job was cancelled or interrupted.")
        run = db.execute("SELECT * FROM trans_eval_runs WHERE id=?", (run_id,)).fetchone()
        if not run or run["status"] == "completed" or run["job_id"] != ctx.job_id:
            status = run["status"] if run else "deleted"
            return ctx.finish(db, {"run_id": run_id, "status": status, "skipped": True})
        # A run that failed or was cancelled is here too when its job was run again from the
        # list of jobs: that is a Resume.
        db.execute(
            "UPDATE trans_eval_runs SET status='running', error=NULL, updated_at=?,"
            " finished_at=NULL WHERE id=?",
            (stamp(), run_id),
        )
        trial = Trial(db, dict(run), ctx)
    todo = trial.todo()
    total = len(trial.cases) * len(trial.candidates)
    done = total - len(todo)
    ctx.progress(done, total)
    failures: list[str] = []
    with ThreadPoolExecutor(AT_ONCE, thread_name_prefix="eval") as pool:
        asked = [pool.submit(trial.one, candidate, case) for candidate, case in todo]
        try:
            for answer in as_completed(asked):
                if error := answer.result():
                    failures.append(error)
                done += 1
                ctx.progress(done, total)
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)  # leaving the block waits
            raise
    return _close(ctx, run_id, failures, total)


def _close(ctx: JobContext, run_id: str, failures: list[str], total: int) -> object:
    """The run's outcome and its job's, in one transaction. With answers that failed both are
    `failed`, so Resume can ask for them again; the others count all the same."""
    now = stamp()
    error = None
    if failures:
        error = f"{len(failures)} of {total} answers failed. The first: {failures[0]}"[:1000]
    with transaction(ctx.database_url) as db:
        if not error:
            ctx.finish(db, {"run_id": run_id, "status": "completed"})
        elif not jobs.finish(
            db, ctx.job_id, ctx.lease_token, error=error, progress=ctx.pending_progress()
        ):
            raise Cancelled("The job was cancelled or interrupted.")
        db.execute(
            "UPDATE trans_eval_runs SET status=?, error=?, updated_at=?, finished_at=?"
            " WHERE id=? AND status IN ('queued','running')",
            ("failed" if error else "completed", error, now, now, run_id),
        )
    return FINISHED
