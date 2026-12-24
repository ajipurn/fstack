"""The trans_llm_calls ledger: per-job totals, the provider filter and deleting by id."""

from datetime import UTC, date, datetime, timedelta

from fastapi.testclient import TestClient

from app.core.utils import stamp
from app.db.session import Connection, transaction
from app.llm.backends import Usage
from app.schemas.models import SettingsUpdate
from app.services import calls, pricing, runs, settings, tools
from app.workers import worker
from tests.conftest import MODELS_DEV, FakeOpenAI, add_provider

OPENAI = {"id": "p-openai", "name": "OpenAI", "kind": "openai"}
OTHER = {"id": "p-other", "name": "Other", "kind": "openai"}


def record(db, job_id=None, *, status="ok", cost=0.002, provider=OPENAI, tokens=(100, 20)):
    return calls.record(
        db,
        provider=provider,
        model="gpt-test-mini",
        prompt_key="rewrite",
        version=None,
        usage=Usage(*tokens),
        cost_usd=cost,
        rates=None,
        latency_ms=40,
        status=status,
        source="job" if job_id else "api",
        job_id=job_id,
    )


def test_by_job_totals_each_job(any_database: str) -> None:
    with transaction(any_database) as db:
        record(db, "priced", cost=0.002)
        record(db, "priced", cost=0.003, tokens=(50, 5))
        failed = record(db, "priced", status="error", cost=0.0, tokens=(0, 0))
        record(db, "priced", status="error", cost=0.0, tokens=(0, 0))
        calls.mark_retried(db, [failed])
        record(db, "partly", cost=0.002)
        record(db, "partly", cost=None)
        record(db, None)  # not a job's
        totals = calls.by_job(db, ["priced", "partly", "idle"])
    assert totals["priced"] == {
        "calls": 4,
        "errors": 2,
        "retried": 1,
        "input_tokens": 150,
        "output_tokens": 25,
        "cache_read_tokens": 0,
        "cache_write_tokens": 0,
        "tokens": 175,
        "unpriced_calls": 0,
        "cost_usd": 0.005,
    }
    # One unpriced call makes the job's cost unknown, not the sum of the others.
    assert totals["partly"]["cost_usd"] is None and totals["partly"]["unpriced_calls"] == 1
    assert totals["partly"]["calls"] == 2
    assert totals["idle"]["calls"] == 0 and totals["idle"]["cost_usd"] == 0.0
    with transaction(any_database) as db:
        assert calls.by_job(db, []) == {}


def test_by_job_takes_any_number_of_jobs(database: str) -> None:
    ids = [f"job-{i}" for i in range(1203)]
    with transaction(database) as db:
        record(db, ids[0])
        record(db, ids[-1])
        totals = calls.by_job(db, ids)
    assert len(totals) == 1203
    assert totals[ids[0]]["calls"] == totals[ids[-1]]["calls"] == 1
    assert sum(t["calls"] for t in totals.values()) == 2


def test_a_job_counts_every_run_and_the_errors_its_runs_made_up_for(
    client: TestClient, database: str, fake_openai: FakeOpenAI, monkeypatch
) -> None:
    monkeypatch.setattr(runs, "BACKOFF_SECONDS", (0, 0, 0, 0, 0))
    monkeypatch.setattr(runs, "RATE_LIMIT_BACKOFF_SECONDS", (0, 0, 0, 0, 0))
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)
    provider = add_provider(client)
    payload = {
        "prompt_key": "rewrite",
        "variables": {"text": "hi", "tone": "calm"},
        "provider_id": provider["id"],
        "model": "gpt-test-mini",
    }
    job_id = client.post("/api/jobs", json={"kind": "llm.run", "payload": payload}).json()["id"]
    fake_openai.failures = [401]  # not retried: the run fails
    worker.process_one(database)
    assert client.get(f"/api/jobs/{job_id}").json()["status"] == "failed"
    client.post(f"/api/jobs/{job_id}/requeue")
    fake_openai.failures = [429]  # retried, and the retry works
    worker.process_one(database)
    assert client.get(f"/api/jobs/{job_id}").json()["status"] == "succeeded"

    usage = client.get(f"/api/usage/jobs?id={job_id}&id=other").json()
    per_call = (1200 * 0.25 + 300 * 2.0) / 1_000_000
    assert usage[job_id]["calls"] == 3 and usage[job_id]["errors"] == 2
    assert usage[job_id]["retried"] == 1  # the 429; the 401 failed its run
    assert usage[job_id]["cost_usd"] == per_call  # the failed attempts used no tokens
    assert usage["other"]["calls"] == 0
    assert client.get("/api/usage/jobs").status_code == 422


def test_a_runs_failed_attempts_are_marked_when_a_later_one_succeeds(
    client: TestClient, fake_openai: FakeOpenAI, monkeypatch
) -> None:
    monkeypatch.setattr(runs, "BACKOFF_SECONDS", (0, 0, 0, 0, 0))
    monkeypatch.setattr(runs, "RATE_LIMIT_BACKOFF_SECONDS", (0, 0, 0, 0, 0))
    provider = add_provider(client)
    fake_openai.failures = [429, 503]
    result = runs.run_prompt(
        "rewrite", {"text": "hi", "tone": "calm"}, provider=provider["id"], model="gpt-test-mini"
    )
    fake_openai.failures = [429, 429, 429]  # every try fails
    client.post(
        "/api/runs",
        json={
            "prompt_key": "rewrite",
            "variables": {"text": "hi", "tone": "calm"},
            "provider_id": provider["id"],
            "model": "gpt-test-mini",
        },
    )
    marked = {
        c["id"]: client.get(f"/api/usage/calls/{c['id']}").json()["retry_succeeded"]
        for c in client.get("/api/usage/calls").json()
    }
    assert [marked[i] for i in result.call_ids] == [1, 1, 0]  # the two errors, then the answer
    others = [v for i, v in marked.items() if i not in result.call_ids]
    assert others == [0, 0, 0]


def test_a_breakdown_adds_up_calls_that_differ_elsewhere(any_database: str) -> None:
    with transaction(any_database) as db:
        record(db, cost=0.001)
        record(db, cost=0.002, status="error")
        record(db, provider=OTHER, cost=0.004)
        db.execute("UPDATE trans_llm_calls SET prompt_key='other' WHERE status='error'")
        summary = calls.summary(db, 7)
    figures = ("calls", "errors", "cost_usd", "avg_latency_ms")
    by_provider = {r["provider_name"]: [r[f] for f in figures] for r in summary["by_provider"]}
    assert by_provider == {"Other": [1, 0, 0.004, 40], "OpenAI": [2, 1, 0.003, 40]}
    assert list(by_provider) == ["Other", "OpenAI"]  # the most expensive first
    by_prompt = {r["prompt_key"]: [r[f] for f in figures] for r in summary["by_prompt"]}
    assert by_prompt == {"rewrite": [2, 0, 0.005, 40], "other": [1, 1, 0.002, 40]}
    assert [r["calls"] for r in summary["by_capability"]] == [3]


class Explained(Connection):
    """A connection that also keeps MySQL's plan for each query that reads the ledger."""

    def __init__(self, connection) -> None:
        super().__init__(connection)
        self.plans: list[dict] = []

    def execute(self, sql, values=()):
        if "FROM trans_llm_calls" in sql:
            plan = super().execute(f"EXPLAIN {sql}", values).fetchall()
            self.plans += [dict(row) for row in plan]
        return super().execute(sql, values)


def test_usage_figures_never_read_the_rows_themselves(mysql_database: str) -> None:
    """A row can hold a whole request and answer: MySQL reads the index instead."""
    with transaction(mysql_database) as db:
        for _ in range(200):
            record(db)
    with transaction(mysql_database) as db:
        db.execute("ANALYZE TABLE trans_llm_calls").fetchall()
        explained = Explained(db.connection)
        for scope in ({}, {"provider_id": OPENAI["id"]}, {"capability": "text"}):
            calls.summary(explained, 7, **scope)
    assert explained.plans
    for plan in explained.plans:
        assert plan["key"] == "ix_llm_calls_usage" and "Using index" in plan["Extra"], plan


def test_usage_can_be_narrowed_to_one_provider(any_database: str) -> None:
    with transaction(any_database) as db:
        record(db, cost=0.002)
        record(db, status="error", cost=0.0, tokens=(0, 0))
        record(db, cost=0.010, provider=OTHER)
        everything = calls.summary(db, 7)
        mine = calls.summary(db, 7, provider_id=OPENAI["id"])
        theirs = calls.recent(db, provider_id=OTHER["id"])
        nobody = calls.summary(db, 7, provider_id="gone")
    assert everything["totals"]["calls"] == 3 and everything["provider_id"] is None
    assert mine["provider_id"] == OPENAI["id"]
    assert mine["totals"]["calls"] == 2 and mine["totals"]["errors"] == 1
    assert mine["totals"]["cost_usd"] == 0.002
    assert [r["provider_name"] for r in mine["by_model"]] == ["OpenAI"]
    assert sum(d["calls"] for d in mine["by_day"]) == 2
    assert [c["provider_id"] for c in theirs] == [OTHER["id"]]
    assert nobody["totals"]["calls"] == 0
    # Every provider has a row, priciest first, whatever how many models it ran.
    assert [
        (r["provider_id"], r["provider_name"], r["calls"], r["errors"])
        for r in everything["by_provider"]
    ] == [
        (OTHER["id"], "Other", 1, 0),
        (OPENAI["id"], "OpenAI", 2, 1),
    ]


def test_the_usage_api_takes_a_provider(client: TestClient, database: str) -> None:
    with transaction(database) as db:
        record(db)
        record(db, provider=OTHER)
    summary = client.get(f"/api/usage/summary?days=7&provider={OTHER['id']}").json()
    assert summary["totals"]["calls"] == 1 and summary["provider_id"] == OTHER["id"]
    listed = client.get(f"/api/usage/calls?provider={OPENAI['id']}").json()
    assert [c["provider_name"] for c in listed] == ["OpenAI"]
    assert len(client.get("/api/usage/calls").json()) == 2


def test_delete_ids_removes_exactly_those_calls(any_database: str) -> None:
    with transaction(any_database) as db:
        mine = [record(db) for _ in range(3)]
        kept = record(db)
        assert calls.delete_ids(db, [*mine, mine[0], "never-recorded"]) == 3
        assert calls.delete_ids(db, []) == 0
        assert [c["id"] for c in calls.recent(db)] == [kept]


def test_delete_ids_takes_any_number_of_calls(database: str) -> None:
    with transaction(database) as db:
        ids = [record(db) for _ in range(1100)]
        assert calls.delete_ids(db, ids[:-1]) == 1099
        assert [c["id"] for c in calls.recent(db)] == [ids[-1]]


def test_usage_counts_units_and_narrows_to_a_capability(client: TestClient, database: str) -> None:
    with transaction(database) as db:
        record(db)
        calls.record(
            db,
            provider=OPENAI,
            model="whisper-1",
            prompt_key=":demo.transcribe",
            version=None,
            usage=Usage(audio_seconds=61.25),
            cost_usd=0.006125,
            rates=None,
            latency_ms=900,
            status="ok",
            capability="transcribe",
        )
        calls.record(
            db,
            provider=OPENAI,
            model="gpt-test-mini-tts",
            prompt_key=":demo.speech",
            version=None,
            usage=Usage(100, 4000, output_audio_tokens=4000, characters=420),
            cost_usd=0.12,
            rates=None,
            latency_ms=9000,
            status="ok",
            capability="speech",
        )
    everything = client.get("/api/usage/summary?days=7").json()
    assert everything["totals"]["audio_seconds"] == 61.25
    assert everything["totals"]["characters"] == 420
    assert {r["capability"]: r["calls"] for r in everything["by_capability"]} == {
        "text": 1,
        "transcribe": 1,
        "speech": 1,
    }
    # Each row and each day counts what was heard and spoken, as the totals do.
    units = {r["model"]: (r["audio_seconds"], r["characters"]) for r in everything["by_model"]}
    assert units == {
        "gpt-test-mini": (0.0, 0),
        "whisper-1": (61.25, 0),
        "gpt-test-mini-tts": (0.0, 420),
    }
    assert everything["by_day"][-1]["audio_seconds"] == 61.25
    assert everything["by_day"][-1]["characters"] == 420
    assert everything["by_day"][0] | {"day": ""} == {
        "day": "",
        "calls": 0,
        "cost_usd": 0.0,
        "tokens": 0,
        "errors": 0,
        "avg_latency_ms": 0.0,
        "audio_seconds": 0.0,
        "characters": 0,
    }
    heard = client.get("/api/usage/summary?days=7&capability=transcribe").json()
    assert heard["totals"]["calls"] == 1 and heard["capability"] == "transcribe"
    listed = client.get("/api/usage/calls?capability=speech").json()
    assert [(c["model"], c["characters"]) for c in listed] == [("gpt-test-mini-tts", 420)]
    detail = client.get(f"/api/usage/calls/{listed[0]['id']}").json()
    assert detail["usage_detail"] == {"output_audio_tokens": 4000}
    text_call = client.get("/api/usage/calls?capability=text").json()[0]
    assert client.get(f"/api/usage/calls/{text_call['id']}").json()["usage_detail"] == {}


def in_zone(db, name: str) -> None:
    settings.update(db, {"id": "test"}, SettingsUpdate(timezone=name))


def record_at(db, created_at: str, **kwargs) -> str:
    call_id = record(db, **kwargs)
    db.execute("UPDATE trans_llm_calls SET created_at=? WHERE id=?", (created_at, call_id))
    return call_id


def test_usage_covers_a_range_of_whole_days(any_database: str) -> None:
    with transaction(any_database) as db:
        in_zone(db, "UTC")
        record_at(db, "2025-03-01T23:59:59.999+00:00")  # the day before
        record_at(db, "2025-03-02T00:00:00.000+00:00", cost=0.001)
        record_at(db, "2025-03-04T09:00:00.000+00:00", cost=0.002)
        record_at(db, "2025-03-04T18:00:00.000+00:00", cost=None)
        record_at(db, "2025-03-06T23:59:59.999+00:00", provider=OTHER, cost=0.004)
        record_at(db, "2025-03-07T00:00:00.000+00:00")  # the day after
        week = calls.summary(db, (date(2025, 3, 2), date(2025, 3, 6)))
        mine = calls.summary(db, (date(2025, 3, 2), date(2025, 3, 6)), provider_id=OPENAI["id"])
        one = calls.summary(db, (date(2025, 3, 4), date(2025, 3, 4)))
    assert week["days"] == 5 and week["since"] == "2025-03-02T00:00:00.000+00:00"
    assert week["totals"]["calls"] == 4 and week["totals"]["unpriced_calls"] == 1
    assert week["totals"]["cost_usd"] == 0.007
    assert [(d["day"], d["calls"]) for d in week["by_day"]] == [
        ("2025-03-02", 1),
        ("2025-03-03", 0),
        ("2025-03-04", 2),
        ("2025-03-05", 0),
        ("2025-03-06", 1),
    ]
    assert {r["provider_name"]: r["calls"] for r in week["by_model"]} == {"OpenAI": 3, "Other": 1}
    assert mine["totals"]["calls"] == 3
    assert one["days"] == 1 and [d["calls"] for d in one["by_day"]] == [2]


def test_the_usage_api_takes_a_range_and_checks_it(client: TestClient, database: str) -> None:
    with transaction(database) as db:
        record_at(db, "2025-03-04T09:00:00.000+00:00")
    summary = client.get("/api/usage/summary?start=2025-03-02&end=2025-03-06&days=7").json()
    assert summary["days"] == 5 and len(summary["by_day"]) == 5
    assert summary["totals"]["calls"] == 1
    year = client.get("/api/usage/summary?start=2024-03-05&end=2025-03-04").json()
    assert year["days"] == 365 and len(year["by_day"]) == 365 and year["totals"]["calls"] == 1

    def refused(query: str) -> str:
        response = client.get(f"/api/usage/summary?{query}")
        assert response.status_code == 422
        return response.json()["detail"]

    assert refused("start=2024-03-04&end=2025-03-04") == "A range covers 365 days at most."
    assert refused("start=2025-03-06&end=2025-03-02") == "end is before start."
    assert refused("start=2025-03-02") == "Give both start and end, or neither."
    assert refused("end=2025-03-02") == "Give both start and end, or neither."
    refused("start=2025-02-30&end=2025-03-02")


def test_days_still_counts_back_from_now(client: TestClient, database: str) -> None:
    with transaction(database) as db:
        record(db)
        record_at(db, stamp(timedelta(days=-6, hours=-23)))
        record_at(db, stamp(timedelta(days=-7, minutes=-1)))
        zone = settings.zone(db)
    before = datetime.now(UTC)
    week = client.get("/api/usage/summary?days=7").json()
    since = datetime.fromisoformat(week["since"])
    assert before - timedelta(days=7, seconds=5) < since <= datetime.now(UTC) - timedelta(days=7)
    assert week["days"] == 7 and week["totals"]["calls"] == 2
    today = datetime.now(zone).date()
    assert [d["day"] for d in week["by_day"]] == [
        (today - timedelta(days=n)).isoformat() for n in range(6, -1, -1)
    ]
    assert week["by_day"][-1]["calls"] == 1
    month = client.get("/api/usage/summary").json()
    assert month["days"] == 30 and len(month["by_day"]) == 30 and month["totals"]["calls"] == 3


def test_calls_page_with_an_offset_and_say_how_many(client: TestClient, database: str) -> None:
    with transaction(database) as db:
        ids = [record_at(db, f"2026-01-0{n}T10:00:00.000+00:00") for n in range(1, 6)]
        record_at(db, "2026-01-06T10:00:00.000+00:00", status="error")
    newest_first = [*reversed(ids)]
    page = client.get("/api/usage/calls?limit=2&offset=2&status=ok")
    assert page.status_code == 200, page.text
    assert [c["id"] for c in page.json()] == newest_first[2:4]
    assert page.headers["X-Total-Count"] == "5"
    assert client.get("/api/usage/calls?limit=2").headers["X-Total-Count"] == "6"
    assert client.get("/api/usage/calls?offset=-1").status_code == 422


def test_calls_keep_to_whole_days_in_the_workspace_zone(client: TestClient, database: str) -> None:
    # Asia/Jakarta is UTC+7: 2 January starts at 17:00 UTC on the 1st.
    with transaction(database) as db:
        record_at(db, "2026-01-01T16:59:59.999+00:00")  # 1 January, 23:59 in Jakarta
        kept = [
            record_at(db, "2026-01-01T17:00:00.000+00:00"),  # 2 January, 00:00 in Jakarta
            record_at(db, "2026-01-05T16:59:59.999+00:00"),  # 5 January, 23:59 in Jakarta
        ]
        record_at(db, "2026-01-05T17:00:00.000+00:00")  # 6 January, 00:00 in Jakarta
    page = client.get("/api/usage/calls?since=2026-01-02&until=2026-01-05")
    assert [c["id"] for c in page.json()] == [*reversed(kept)]
    assert page.headers["X-Total-Count"] == "2"
    assert client.get("/api/usage/calls?since=2026-01-02").headers["X-Total-Count"] == "3"
    assert client.get("/api/usage/calls").headers["X-Total-Count"] == "4"
    assert client.get("/api/usage/calls?since=2026-02-30").status_code == 422


def test_usage_days_are_the_workspace_zones(any_database: str) -> None:
    with transaction(any_database) as db:
        record_at(db, "2025-03-01T16:59:59.999+00:00")  # 1 March in Jakarta: before the range
        record_at(db, "2025-03-01T17:00:00.000+00:00", cost=0.001)  # 2 March, 00:00 in Jakarta
        record_at(db, "2025-03-02T16:30:00.000+00:00", cost=0.002)  # 2 March, 23:30 in Jakarta
        record_at(db, "2025-03-02T17:10:00.000+00:00")  # 3 March, 00:10 in Jakarta
        record_at(db, "2025-03-03T17:00:00.000+00:00")  # 4 March in Jakarta: after the range
        jakarta = calls.summary(db, (date(2025, 3, 2), date(2025, 3, 3)))
        in_zone(db, "Asia/Kolkata")  # UTC+5:30, a zone whose days start on the half hour
        india = calls.summary(db, (date(2025, 3, 2), date(2025, 3, 3)))
    assert jakarta["since"] == "2025-03-01T17:00:00.000+00:00"
    assert [(d["day"], d["calls"], d["cost_usd"]) for d in jakarta["by_day"]] == [
        ("2025-03-02", 2, 0.003),
        ("2025-03-03", 1, 0.002),
    ]
    assert jakarta["totals"]["calls"] == 3
    # In India, 2 March starts at 18:30 UTC on the 1st: the call at 17:00 is the day before.
    assert india["since"] == "2025-03-01T18:30:00.000+00:00"
    assert [(d["day"], d["calls"]) for d in india["by_day"]] == [
        ("2025-03-02", 2),
        ("2025-03-03", 1),
    ]
    assert india["by_day"][0]["avg_latency_ms"] == 40.0


def test_the_current_time_tool_tells_the_workspace_zones_time(database: str) -> None:
    answer, ran = tools.run(
        tools.TOOLS["current_time"], {}, tools.ToolContext(database_url=database)
    )
    assert ran and datetime.fromisoformat(answer).utcoffset() == timedelta(hours=7)
