"""The trans_llm_calls ledger: per-job totals, the provider filter and deleting by id."""

from fastapi.testclient import TestClient

from app.db.session import transaction
from app.llm.backends import Usage
from app.services import calls, pricing, runs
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
            prompt_key=":audio.transcribe",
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
            model="gpt-image-test",
            prompt_key=":images.generate",
            version=None,
            usage=Usage(100, 4000, output_image_tokens=4000, images=1),
            cost_usd=0.12,
            rates=None,
            latency_ms=9000,
            status="ok",
            capability="image",
        )
    everything = client.get("/api/usage/summary?days=7").json()
    assert everything["totals"]["audio_seconds"] == 61.25
    assert everything["totals"]["images"] == 1 and everything["totals"]["characters"] == 0
    assert {r["capability"]: r["calls"] for r in everything["by_capability"]} == {
        "text": 1,
        "transcribe": 1,
        "image": 1,
    }
    heard = client.get("/api/usage/summary?days=7&capability=transcribe").json()
    assert heard["totals"]["calls"] == 1 and heard["capability"] == "transcribe"
    listed = client.get("/api/usage/calls?capability=image").json()
    assert [(c["model"], c["images"]) for c in listed] == [("gpt-image-test", 1)]
    detail = client.get(f"/api/usage/calls/{listed[0]['id']}").json()
    assert detail["usage_detail"] == {"output_image_tokens": 4000}
    text_call = client.get("/api/usage/calls?capability=text").json()[0]
    assert client.get(f"/api/usage/calls/{text_call['id']}").json()["usage_detail"] == {}
