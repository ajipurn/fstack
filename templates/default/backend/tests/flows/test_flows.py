import re
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.exceptions import Cancelled, ProviderError
from app.db.session import transaction
from app.features.flows import catalog, service
from app.llm.backends import Usage
from app.services import jobs, prompts, runs
from app.workers import worker
from app.workers.handlers import JobContext
from tests.conftest import FakeOpenAI, add_provider

PROMPTS = Path(__file__).resolve().parents[2] / "prompts"


class Asked:
    """Stands in for runs.run_prompt: answers each prompt with its key in capitals, after
    `before(key, variables)`, and records what each call was asked with."""

    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.before = lambda key, variables: None
        self.lock = threading.Lock()

    def __call__(self, key: str, variables: dict | None = None, **options) -> runs.RunResult:
        with self.lock:
            self.calls.append({"key": key, "variables": variables, **options})
        self.before(key, variables)
        return runs.RunResult(
            prompt=key,
            text=key.removeprefix("flow-digest-").upper(),
            data=None,
            usage=Usage(),
            cost_usd=None,
            latency_ms=1,
            model=options["model"],
            provider="OpenAI",
            prompt_version=1,
            prompt_digest="",
        )

    def keys(self) -> list[str]:
        return [call["key"].removeprefix("flow-digest-") for call in self.calls]


@pytest.fixture()
def asked(monkeypatch: pytest.MonkeyPatch) -> Asked:
    fake = Asked()
    monkeypatch.setattr(runs, "run_prompt", fake)
    return fake


@pytest.fixture()
def provider(client: TestClient) -> dict:
    return add_provider(client)


def start(client: TestClient, provider: dict, text: str = "A long text.") -> dict:
    body = {"input": {"text": text}, "provider_id": provider["id"], "model": "gpt-test-mini"}
    response = client.post("/api/flows/digest/runs", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def detail(client: TestClient, run: dict) -> dict:
    return client.get(f"/api/flows/runs/{run['id']}").json()


def nodes(run: dict) -> list[str]:
    return [checkpoint["node"] for checkpoint in run["checkpoints"]]


def failing(key: str, times: int = 1):
    """`before` for Asked: the prompt `key` fails its first `times` calls."""
    left = {"n": times}

    def before(asked: str, _: dict | None) -> None:
        if asked == key and left["n"]:
            left["n"] -= 1
            raise ProviderError("The provider is overloaded.")

    return before


def test_a_run_completes_with_its_output_and_checkpoints(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    assert run["status"] == "queued" and run["title"] == "Digest" and run["checkpoints"] == []
    assert worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["error"] is None
    assert done["output"] == {
        "text": "A long text.",
        "summary": "SUMMARY",
        "headline": "HEADLINE",
        "points": "POINTS",
        "digest": "# HEADLINE\n\nSUMMARY\n\nPOINTS",
    }
    order = nodes(done)
    assert order[0] == "summarize" and order[-1] == "compose"
    assert sorted(order[1:3]) == ["headline", "key_points"]
    summarize = done["checkpoints"][0]
    assert summarize["updates"] == {"summary": "SUMMARY"}
    assert summarize["updated_fields"] == ["summary"] and summarize["attempt"] == 1
    assert summarize["prev_node"] == "__start__"
    assert len({c["invoke_id"] for c in done["checkpoints"]}) == 1
    # Every call ran as the run's job, on its provider and model.
    assert sorted(asked.keys()) == ["headline", "points", "summary"]
    assert {(c["provider"], c["model"], c["job_id"], c["source"]) for c in asked.calls} == {
        (provider["id"], "gpt-test-mini", run["job_id"], "job")
    }
    assert asked.calls[0]["variables"] == {"text": "A long text."}
    assert worker.process_one(database) is False  # nothing left to run


def test_the_fan_out_branches_both_run_side_by_side(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    both = threading.Barrier(2, timeout=5)  # breaks unless headline and points meet

    def before(key: str, _: dict | None) -> None:
        if key != "flow-digest-summary":
            both.wait()

    asked.before = before
    run = start(client, provider)
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed", done["error"]
    assert done["output"]["headline"] == "HEADLINE" and done["output"]["points"] == "POINTS"


def test_a_failing_node_leaves_the_run_failed_with_its_error(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    asked.before = failing("flow-digest-summary")
    run = start(client, provider)
    worker.process_one(database)
    failed = detail(client, run)
    assert failed["status"] == "failed" and failed["resumable"] is True
    assert (
        failed["error"] == "Node 'summarize' failed after 1 attempt(s): The provider is overloaded."
    )
    assert failed["output"] is None and failed["checkpoints"] == []
    assert failed["job_status"] == "failed" and asked.keys() == ["summary"]
    assert client.post(f"/api/flows/runs/{run['id']}/cancel").status_code == 409


def test_resume_replays_the_nodes_that_finished(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    """A branch fails after the other one finished: llmfy's own resume would go on to the
    join without the failed branch. The run replays summarize and headline and runs
    key_points again."""
    fail = failing("flow-digest-points")

    def before(key: str, variables: dict | None) -> None:
        if key == "flow-digest-points":
            wait_for_checkpoint(database, "headline")
        fail(key, variables)

    asked.before = before
    run = start(client, provider)
    worker.process_one(database)
    failed = detail(client, run)
    assert failed["status"] == "failed" and nodes(failed) == ["summarize", "headline"]
    assert sorted(asked.keys()) == ["headline", "points", "summary"]

    resumed = client.post(f"/api/flows/runs/{run['id']}/resume")
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["status"] == "queued" and resumed.json()["error"] is None
    asked.calls.clear()
    assert worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed"
    assert asked.keys() == ["points"]  # summarize and headline came from their checkpoints
    assert done["output"]["digest"] == "# HEADLINE\n\nSUMMARY\n\nPOINTS"
    assert nodes(done) == ["summarize", "headline", "key_points", "compose"]
    first, second = (done["checkpoints"][0]["invoke_id"], done["checkpoints"][2]["invoke_id"])
    assert first != second  # one attempt each
    assert client.post(f"/api/flows/runs/{run['id']}/resume").status_code == 409


def test_run_again_on_the_job_is_a_resume(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    """The list of jobs offers it for the job of a run that failed."""

    def before(key: str, variables: dict | None) -> None:
        if key == "flow-digest-points":
            wait_for_checkpoint(database, "headline")
        failing("flow-digest-points")(key, variables)

    asked.before = before
    run = start(client, provider)
    worker.process_one(database)
    assert detail(client, run)["status"] == "failed"

    assert client.post(f"/api/jobs/{run['job_id']}/requeue").status_code == 202
    [listed] = client.get("/api/flows/runs").json()
    for again in (detail(client, run), listed):
        assert again["status"] == "queued" and again["error"] is None
        assert again["finished_at"] is None and again["resumable"] is False
    asked.before = lambda key, variables: None
    asked.calls.clear()
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["error"] is None and done["finished_at"]
    assert asked.keys() == ["points"]  # the others came from their checkpoints


def test_a_failed_run_whose_job_runs_again_can_be_cancelled(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    asked.before = failing("flow-digest-summary")
    run = start(client, provider)
    worker.process_one(database)
    client.post(f"/api/jobs/{run['job_id']}/requeue")
    cancelled = client.post(f"/api/flows/runs/{run['id']}/cancel")
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    # A cancelled run is final: its job, run again, leaves it as it is.
    asked.calls.clear()
    assert client.post(f"/api/jobs/{run['job_id']}/requeue").status_code == 202
    worker.process_one(database)
    assert detail(client, run)["status"] == "cancelled" and asked.calls == []


def wait_for_checkpoint(database: str, node: str) -> None:
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        with transaction(database) as db:
            sql = "SELECT 1 FROM trans_flow_checkpoints WHERE node=?"
            if db.execute(sql, (node,)).fetchone():
                return
        time.sleep(0.01)
    raise AssertionError(f"{node} never finished")


def claimed(database: str) -> tuple[JobContext, threading.Event]:
    """The next job, claimed as a worker would, with its lease, and the flag its `lost`
    reads: set it, and the job has lost its lease."""
    with transaction(database) as db:
        job, token = jobs.claim(db)
    lost = threading.Event()
    return JobContext(job["id"], database, None, lost.is_set, lease_token=token), lost


def test_a_lost_lease_stops_the_run_between_nodes(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    ctx, lost = claimed(database)
    asked.before = lambda key, _: lost.set()  # the lease goes while summarize asks
    with pytest.raises(Cancelled, match="Run stopped"):
        service.advance({"run_id": run["id"]}, ctx)
    assert asked.keys() == ["summary"]  # neither branch started
    assert nodes(detail(client, run)) == ["summarize"]


def test_only_the_lease_holder_saves_checkpoints(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    ctx, _ = claimed(database)

    def interrupted(key: str, _: dict | None) -> None:  # the job's lease expired meanwhile
        with transaction(database) as db:
            db.execute(
                "UPDATE trans_jobs SET status='interrupted', lease_token=NULL WHERE id=?",
                (ctx.job_id,),
            )

    asked.before = interrupted
    with pytest.raises(Cancelled):
        service.advance({"run_id": run["id"]}, ctx)
    stopped = detail(client, run)
    assert stopped["status"] == "interrupted" and stopped["resumable"] is True
    assert stopped["checkpoints"] == [] and asked.keys() == ["summary"]

    asked.before = lambda key, variables: None
    asked.calls.clear()
    assert client.post(f"/api/flows/runs/{run['id']}/resume").status_code == 200
    worker.process_one(database)
    assert detail(client, run)["status"] == "completed"
    assert sorted(asked.keys()) == ["headline", "points", "summary"]  # summarize again


@pytest.mark.parametrize(
    ("body", "refusal"),
    [
        ({}, "Invalid input: text: Field required."),
        ({"text": ""}, "Invalid input: text: String should have at least 1 character."),
        ({"text": "x", "title": "y"}, "Invalid input: title: Extra inputs are not permitted."),
    ],
)
def test_bad_input_returns_422(
    client: TestClient, provider: dict, body: dict, refusal: str
) -> None:
    response = client.post(
        "/api/flows/digest/runs",
        json={"input": body, "provider_id": provider["id"], "model": "gpt-test-mini"},
    )
    assert response.status_code == 422 and response.json() == {"detail": refusal}
    assert client.get("/api/flows/runs").json() == []


def test_a_run_needs_a_flow_and_an_enabled_provider(
    client: TestClient, provider: dict, database: str
) -> None:
    body = {"input": {"text": "x"}, "provider_id": provider["id"], "model": "gpt-test-mini"}
    assert client.post("/api/flows/nope/runs", json=body).status_code == 404
    with transaction(database) as db:
        db.execute("UPDATE master_providers SET enabled=0 WHERE id=?", (provider["id"],))
    assert client.post("/api/flows/digest/runs", json=body).status_code == 409


def test_the_catalog_lists_each_flow_with_its_runs(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    [digest] = client.get("/api/flows").json()
    assert digest["name"] == "digest" and digest["runs"] == 0 and digest["last_run_at"] is None
    assert digest["input_schema"]["required"] == ["text"]
    assert digest["prompts"] == [
        "flow-digest-summary",
        "flow-digest-headline",
        "flow-digest-points",
    ]
    first = start(client, provider, "one")
    second = start(client, provider, "two")
    [digest] = client.get("/api/flows").json()
    assert digest["runs"] == 2 and digest["last_run_at"] == second["created_at"]
    listed = client.get("/api/flows/runs?flow=digest&limit=1")
    assert listed.headers["X-Total-Count"] == "2"
    assert [r["id"] for r in listed.json()] == [second["id"]]
    assert listed.json()[0]["preview"] == '{"text":"two"}'
    assert client.get("/api/flows/runs?flow=other").json() == []
    assert first["usage"]["calls"] == 0 and first["usage"]["cost_usd"] == 0


def test_cancel_stops_a_run_and_delete_takes_it_with_its_checkpoints(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    cancelled = client.post(f"/api/flows/runs/{run['id']}/cancel").json()
    assert cancelled["status"] == "cancelled" and cancelled["job_status"] == "cancelled"
    assert cancelled["resumable"] is False
    assert worker.process_one(database) is False and asked.calls == []

    done = start(client, provider)
    worker.process_one(database)
    assert client.delete(f"/api/flows/runs/{done['id']}").status_code == 204
    assert client.get(f"/api/flows/runs/{done['id']}").status_code == 404
    with transaction(database) as db:
        assert db.execute("SELECT COUNT(*) AS n FROM trans_flow_checkpoints").fetchone()["n"] == 0


def test_every_call_is_a_run_of_a_prompt_under_the_job(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    """Without a stand-in: run_prompt asks the provider and records each call, which the
    run lists with its usage."""
    with transaction(database) as db:
        prompts.sync_files(db, PROMPTS)
    fake_openai.replies = ["A summary.", "A headline", "- a point"]
    run = start(client, provider)
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed", done["error"]
    assert done["output"]["summary"] == "A summary."
    assert sorted(c["prompt_key"] for c in done["calls"]) == [
        "flow-digest-headline",
        "flow-digest-points",
        "flow-digest-summary",
    ]
    assert done["usage"]["calls"] == 3 and done["usage"]["input_tokens"] == 3600
    assert fake_openai.requests[0]["messages"][-1]["content"] == "A long text."


def test_prompts_lists_the_flow_under_the_prompts_it_asks(
    client: TestClient, database: str
) -> None:
    with transaction(database) as db:
        prompts.sync_files(db, PROMPTS)
    for key in catalog.FLOWS[0].prompts:
        prompt = client.get(f"/api/prompts/{key}").json()
        assert prompt["used_by"] == [{"label": "Flow Digest", "href": "/flows/digest"}]
        assert client.delete(f"/api/prompts/{key}").status_code == 409


def test_each_flow_has_its_own_url_safe_name_and_its_prompt_files() -> None:
    names = [flow.name for flow in catalog.FLOWS]
    assert len(set(names)) == len(names)
    assert all(re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) for name in names)
    assert "runs" not in names  # /flows/runs is the runs' page and API
    for key in catalog.FLOWS[0].prompts:
        assert prompts.parse_prompt_file(PROMPTS / f"{key}.md")["key"] == key


def test_the_api_and_the_worker_start_without_llmfy() -> None:
    """`import llmfy` loads every provider SDK it finds, which the app loads only when it
    calls one: the catalog's flows import it nowhere (flow.py), and drawing one doesn't."""
    loaded = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys, app.main, app.workers.worker\n"
            "from app.features.flows import catalog, graph, handlers, prompts, routes\n"
            "assert all(graph.read(flow) for flow in catalog.FLOWS)\n"
            "print(sorted(m for m in ('llmfy', 'openai', 'anthropic') if m in sys.modules))",
        ],
        cwd=Path(__file__).resolve().parents[2],
        capture_output=True,
        text=True,
        check=True,
    )
    assert loaded.stdout.strip() == "[]"
