import socket

import pytest
from fastapi.testclient import TestClient

from app.core.exceptions import Cancelled
from app.db.session import transaction
from app.features.agents import service
from app.services import files
from app.workers import worker
from tests.conftest import FakeOpenAI, add_provider


@pytest.fixture()
def agent(client: TestClient) -> dict:
    provider = add_provider(client)
    body = {
        "name": "Ops Helper",
        "instructions": "Help the team. Use tools when they help.",
        "provider_id": provider["id"],
        "model": "gpt-test-mini",
        "tools": ["current_time", "save_note"],
    }
    response = client.post("/api/agents", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def open_session(client: TestClient, agent: dict, text: str = "What time is it?") -> dict:
    response = client.post(f"/api/agents/{agent['id']}/sessions", json={"input": text})
    assert response.status_code == 201, response.text
    return response.json()


def start(client: TestClient, agent: dict, text: str = "What time is it?") -> dict:
    """The first turn of a new session on `text`."""
    [run] = open_session(client, agent, text)["runs"]
    return run


def send(client: TestClient, session: dict, text: str):
    return client.post(f"/api/agent-sessions/{session['id']}/runs", json={"input": text})


def session_of(client: TestClient, session_id: str) -> dict:
    return client.get(f"/api/agent-sessions/{session_id}").json()


def detail(client: TestClient, run: dict) -> dict:
    return client.get(f"/api/agent-runs/{run['id']}").json()


def test_an_agent_answers_with_its_tools(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    assert agent["prompt_key"] == "agent-ops-helper"
    prompt = client.get("/api/prompts/agent-ops-helper").json()
    active = next(v for v in prompt["versions"] if v["id"] == prompt["active_version_id"])
    assert active["user_template"] == "{{input}}"
    assert agent["prompt"]["version"] == active["version"]

    fake_openai.replies = [[("current_time", {})], "It's noon."]
    run = start(client, agent)
    assert run["status"] == "queued"
    assert worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["answer"] == "It's noon."
    assert done["turns"] == 2 and done["provider"] == "OpenAI"
    assert [s["name"] for s in done["steps"]] == [
        "model turn 1",
        "tool 1.1 current_time",
        "model turn 2",
    ]
    assert done["usage"]["calls"] == 2
    first = fake_openai.requests[0]
    assert [m["role"] for m in first["messages"]] == ["system", "user"]
    assert first["messages"][1]["content"] == "What time is it?"
    assert [t["function"]["name"] for t in first["tools"]] == ["current_time", "save_note"]
    listed = client.get("/api/usage/calls?prompt=agent-ops-helper").json()
    assert len(listed) == 2 and {c["source"] for c in listed} == {"job"}


def test_a_change_waits_for_a_person_then_carries_on(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("save_note", {"text": "The launch moves to Friday."})], "Saved it."]
    run = start(client, agent, "Note that the launch moves to Friday.")
    assert worker.process_one(database)
    waiting = detail(client, run)
    assert waiting["status"] == "waiting" and waiting["approval_label"] == "1.1"
    assert waiting["awaiting"] == "Save a note: “The launch moves to Friday.”"
    assert waiting["notes"] == [] and len(fake_openai.requests) == 1
    session = session_of(client, run["session_id"])
    assert session["status"] == "waiting"
    assert send(client, session, "And another thing").status_code == 409

    url = f"/api/agent-runs/{run['id']}/decision"
    decided = client.post(url, json={"decision": "approved", "approval_label": "1.1"})
    assert decided.status_code == 200, decided.text
    assert decided.json()["status"] == "queued" and decided.json()["awaiting"] is None
    again = client.post(url, json={"decision": "approved", "approval_label": "1.1"})
    assert again.status_code == 409
    assert worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["answer"] == "Saved it."
    assert len(fake_openai.requests) == 2  # the first turn was replayed, not asked again
    assert [n["body"] for n in done["notes"]] == ["The launch moves to Friday."]
    assert [s["kind"] for s in done["steps"]] == ["model", "approval", "tool", "model"]
    assert fake_openai.requests[1]["messages"][-1]["content"].startswith("Saved note")


def test_a_decision_lands_only_on_the_call_it_names(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    """A page still showing a call that was decided elsewhere can't approve the next one."""
    fake_openai.replies = [
        [("save_note", {"text": "Total: 42"})],
        [("save_note", {"text": "A sentence nobody saw."})],
        "Done.",
    ]
    run = start(client, agent)
    assert worker.process_one(database)
    url = f"/api/agent-runs/{run['id']}/decision"
    # Approved in another tab; the worker carries on to the next call that writes.
    assert client.post(url, json={"decision": "approved", "approval_label": "1.1"}).is_success
    assert worker.process_one(database)
    assert detail(client, run)["approval_label"] == "2.1"

    # The stale page still names 1.1, and a decision that names no call is refused.
    stale = client.post(url, json={"decision": "approved", "approval_label": "1.1"})
    assert stale.status_code == 409
    assert stale.json()["detail"] == "The run waits on another call now: review that one first."
    assert client.post(url, json={"decision": "approved"}).status_code == 422
    still = detail(client, run)
    assert still["status"] == "waiting" and still["approval_label"] == "2.1"
    assert [s["name"] for s in still["steps"] if s["kind"] == "approval"] == ["approval 1.1"]
    assert [n["body"] for n in still["notes"]] == ["Total: 42"]

    seen = client.post(url, json={"decision": "approved", "approval_label": "2.1"})
    assert seen.status_code == 200, seen.text
    assert worker.process_one(database)
    assert [n["body"] for n in detail(client, run)["notes"]] == [
        "Total: 42",
        "A sentence nobody saw.",
    ]


@pytest.mark.parametrize("note", [{}, {"reason": None}, {"reason": "   "}])
def test_a_rejected_change_is_not_made(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str, note: dict
) -> None:
    fake_openai.replies = [[("save_note", {"text": "x"})], "Understood."]
    run = start(client, agent)
    worker.process_one(database)
    decided = client.post(
        f"/api/agent-runs/{run['id']}/decision",
        json={"decision": "rejected", "approval_label": "1.1", **note},
    )
    assert decided.status_code == 200, decided.text
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["notes"] == []
    assert fake_openai.requests[1]["messages"][-1]["content"] == "The person rejected this action."
    assert "reason" not in done["steps"][1]["output"]


def test_a_rejection_sends_the_agent_its_note(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("save_note", {"text": "x"})], "Understood."]
    run = start(client, agent)
    worker.process_one(database)
    url = f"/api/agent-runs/{run['id']}/decision"
    call = {"decision": "rejected", "approval_label": "1.1"}
    assert client.post(url, json={**call, "reason": "n" * 501}).status_code == 422
    decided = client.post(url, json={**call, "reason": " Not before Friday. "})
    assert decided.status_code == 200, decided.text
    worker.process_one(database)
    done = detail(client, run)
    assert done["notes"] == []
    # The approval keeps the sentence the person decided on, and their note.
    assert done["steps"][1]["output"] == {
        "decision": "rejected",
        "by": "dashboard",
        "awaiting": "Save a note: “x”",
        "reason": "Not before Friday.",
    }
    assert (
        fake_openai.requests[1]["messages"][-1]["content"]
        == "The person rejected this action. Their note: Not before Friday."
    )


def test_an_interrupted_run_resumes_from_its_journal(
    client: TestClient,
    agent: dict,
    fake_openai: FakeOpenAI,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_openai.replies = [[("current_time", {})], "Done."]
    original = service._step

    def interrupted(ctx, run_id, name, *args):
        original(ctx, run_id, name, *args)
        if name == "model turn 1":  # the worker goes away right after the first turn
            with transaction(database) as db:
                db.execute(
                    "UPDATE trans_jobs SET status='interrupted', lease_token=NULL WHERE id=?",
                    (ctx.job_id,),
                )
            raise Cancelled("lease lost")

    monkeypatch.setattr(service, "_step", interrupted)
    run = start(client, agent)
    worker.process_one(database)
    stopped = detail(client, run)
    assert stopped["status"] == "interrupted" and stopped["resumable"] is True
    session = session_of(client, run["session_id"])
    assert session["status"] == "stopped"
    assert send(client, session, "Next").status_code == 409  # resume or cancel it first
    monkeypatch.setattr(service, "_step", original)

    assert client.post(f"/api/agent-runs/{run['id']}/resume").status_code == 200
    assert worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["answer"] == "Done."
    assert len(fake_openai.requests) == 2  # turn 1 came from the journal
    assert client.post(f"/api/agent-runs/{run['id']}/resume").status_code == 409


def test_only_the_lease_holder_writes_steps(client: TestClient, agent: dict, database: str) -> None:
    from app.workers.handlers import JobContext

    run = start(client, agent)
    stale = JobContext(run["job_id"], database, None, lambda: False, lease_token="not-mine")
    with pytest.raises(Cancelled):
        service._step(stale, run["id"], "model turn 1", "model", {"text": "x"}, "2026-01-01")
    assert detail(client, run)["steps"] == []


def test_a_cancelled_run_never_runs(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    run = start(client, agent)
    cancelled = client.post(f"/api/agent-runs/{run['id']}/cancel")
    assert cancelled.json()["status"] == "cancelled"
    assert not worker.process_one(database)  # its job was cancelled too
    assert fake_openai.requests == []
    assert client.post(f"/api/agent-runs/{run['id']}/cancel").status_code == 409


def test_an_agent_has_a_number_of_turns(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    body = {**{k: agent[k] for k in ("name", "provider_id", "model", "tools")}}
    updated = client.put(
        f"/api/agents/{agent['id']}", json={**body, "max_turns": 2, "revision": agent["revision"]}
    )
    assert updated.status_code == 200, updated.text
    fake_openai.replies = [[("current_time", {})]] * 5
    run = start(client, agent)
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "failed" and "2 turns" in done["error"]
    assert len(fake_openai.requests) == 2


def test_a_provider_failure_fails_the_run(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.failures = [400]
    run = start(client, agent)
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "failed" and "simulated failure" in done["error"]


def test_an_agents_reasoning_effort_is_kept_and_sent(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    assert agent["reasoning_effort"] is None  # the model's own default, not sent
    settings = {k: agent[k] for k in ("name", "description", "provider_id", "model", "tools")}
    body = {**settings, "reasoning_effort": "high", "revision": agent["revision"]}
    saved = client.put(f"/api/agents/{agent['id']}", json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["reasoning_effort"] == "high"
    start(client, agent)
    assert worker.process_one(database)
    assert fake_openai.requests[0]["reasoning_effort"] == "high"
    refused = client.put(f"/api/agents/{agent['id']}", json={**body, "reasoning_effort": "huge"})
    assert refused.status_code == 422


def test_agents_are_checked_before_they_are_saved(client: TestClient, agent: dict) -> None:
    base = {"name": "Other", "instructions": "x", "provider_id": agent["provider_id"], "model": "m"}
    assert client.post("/api/agents", json={**base, "tools": ["nope"]}).status_code == 422
    assert client.post("/api/agents", json={**base, "provider_id": "gone"}).status_code == 404
    assert client.post("/api/agents", json={**base, "instructions": "{{ Bad }}"}).status_code == 422
    assert client.post("/api/agents", json={**base, "name": "Ops Helper"}).status_code == 409
    second = client.post("/api/agents", json={**base, "name": "Ops helper!"}).json()
    assert second["prompt_key"] == "agent-ops-helper-2"
    tools = client.get("/api/agents/tools").json()
    assert {t["name"]: t["read_only"] for t in tools}["save_note"] is False
    job = client.post("/api/jobs", json={"kind": "agent.run", "payload": {"run_id": 1}})
    assert job.status_code == 422
    assert client.delete(f"/api/agents/{second['id']}").status_code == 204
    assert [a["name"] for a in client.get("/api/agents").json()] == ["Ops Helper"]


def test_an_agent_sees_the_images_sent_with_its_input(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"\x02" * 32
    image = client.post("/api/uploads/attachments?name=chart.png", content=png).json()
    url = f"/api/agents/{agent['id']}/sessions"
    response = client.post(url, json={"input": "Read this chart.", "attachments": [image["id"]]})
    assert response.status_code == 201, response.text
    run = detail(client, response.json()["runs"][0])
    assert [a["id"] for a in run["attachments"]] == [image["id"]]
    worker.process_one(database)
    [user] = [m for m in fake_openai.requests[0]["messages"] if m["role"] == "user"]
    assert user["content"][0] == {"type": "text", "text": "Read this chart."}
    assert user["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert client.post(url, json={"attachments": [image["id"]]}).status_code == 201
    assert client.post(url, json={"input": " "}).status_code == 422
    missing = client.post(url, json={"input": "x", "attachments": ["gone"]})
    assert missing.status_code == 404
    # The session it would have started went with its turn: every session has one.
    assert client.get(url).headers["X-Total-Count"] == "2"


def test_a_prompt_an_agent_runs_on_stays_until_the_agent_goes(
    client: TestClient, agent: dict
) -> None:
    key = agent["prompt_key"]
    used = [{"label": "Agent Ops Helper", "href": f"/agents/{agent['id']}"}]
    listed = {p["key"]: p["used_by"] for p in client.get("/api/prompts").json()}
    assert listed[key] == used and listed["summarize"] == []
    assert client.get(f"/api/prompts/{key}").json()["used_by"] == used

    refused = client.delete(f"/api/prompts/{key}")
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Agent Ops Helper runs on this prompt. Delete it first."
    assert client.get(f"/api/prompts/{key}").status_code == 200

    assert client.delete(f"/api/agents/{agent['id']}").status_code == 204
    assert client.get(f"/api/prompts/{key}").json()["used_by"] == []
    assert client.delete(f"/api/prompts/{key}").status_code == 204


def test_agents_get_save_note_and_the_playground_never_runs_it(client: TestClient) -> None:
    offered = {tool["name"]: tool["read_only"] for tool in client.get("/api/agents/tools").json()}
    assert offered["save_note"] is False and offered["current_time"] is True
    provider = add_provider(client)
    body = {
        "provider_id": provider["id"],
        "model": "gpt-test-mini",
        "messages": [{"role": "user", "content": "Note it"}],
        "tools": ["save_note"],
    }
    refused = client.post("/api/playground/chat", json=body)
    assert refused.status_code == 422 and "read-only" in refused.json()["detail"]


def test_a_session_remembers_its_earlier_turns(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("current_time", {})], "It's noon.", "You asked for the time."]
    session = open_session(client, agent, "What time is it?")
    assert worker.process_one(database)
    sent = send(client, session, "What did I ask?")
    assert sent.status_code == 201, sent.text
    assert sent.json()["session_id"] == session["id"] and sent.json()["seq"] == 2
    assert worker.process_one(database)

    messages = fake_openai.requests[2]["messages"]
    assert [m["role"] for m in messages] == [
        "system",
        "user",
        "assistant",
        "tool",
        "assistant",
        "user",
    ]
    assert messages[1]["content"] == "What time is it?"
    assert messages[2]["tool_calls"][0]["function"]["name"] == "current_time"
    assert messages[3]["tool_call_id"] == messages[2]["tool_calls"][0]["id"]
    assert messages[4]["content"] == "It's noon."
    assert messages[5]["content"] == "What did I ask?"

    done = session_of(client, session["id"])
    assert done["status"] == "idle" and done["provider"] == "OpenAI"
    # Each turn's journal, and the request each model step made.
    first = done["runs"][0]
    assert [s["name"] for s in first["steps"]] == [
        "model turn 1",
        "tool 1.1 current_time",
        "model turn 2",
    ]
    assert len(done["calls"]) == 3 and {c["status"] for c in done["calls"]} == {"ok"}
    made = [
        s["output"]["call_id"] for r in done["runs"] for s in r["steps"] if s["kind"] == "model"
    ]
    assert made == [c["id"] for c in done["calls"]]
    assert [(r["seq"], r["answer"]) for r in done["runs"]] == [
        (1, "It's noon."),
        (2, "You asked for the time."),
    ]
    assert done["usage"]["calls"] == 3 and done["usage"]["input_tokens"] == 3600
    assert done["last_activity_at"] == done["runs"][-1]["updated_at"]


def test_a_session_replays_its_newest_images_up_to_a_budget(
    client: TestClient, fake_openai: FakeOpenAI, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Earlier turns' images are read and sent again up to REPLAYED_IMAGE_BYTES, newest
    first: a turn before that is replayed with its text alone."""

    def no_network(*args, **kwargs):
        raise AssertionError("The test reached for the network.")

    monkeypatch.setattr(socket, "getaddrinfo", no_network)
    monkeypatch.setattr(socket.socket, "connect", no_network)
    provider = add_provider(client, name="Local", base_url="https://127.0.0.1/v1")
    body = {
        "name": "Viewer",
        "instructions": "Look at the images.",
        "provider_id": provider["id"],
        "model": "gpt-test-mini",
    }
    agent = client.post("/api/agents", json=body).json()
    old, new = (
        client.post(
            f"/api/uploads/attachments?name={name}.png",
            content=b"\x89PNG\r\n\x1a\n" + bytes([fill]) * 32,  # 40 bytes
        ).json()
        for name, fill in (("old", 2), ("new", 3))
    )
    monkeypatch.setattr(service, "REPLAYED_IMAGE_BYTES", 60)  # one of the two images
    url = f"/api/agents/{agent['id']}/sessions"
    session = client.post(url, json={"input": "First.", "attachments": [old["id"]]}).json()
    assert worker.process_one(database)
    runs = f"/api/agent-sessions/{session['id']}/runs"
    sent = client.post(runs, json={"input": "Second.", "attachments": [new["id"]]})
    assert sent.status_code == 201, sent.text
    assert worker.process_one(database)
    # Within the budget, the first turn's image is sent again with the second turn.
    first, second = [m for m in fake_openai.requests[1]["messages"] if m["role"] == "user"]
    assert first["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")

    read: list[str] = []
    original = files.read
    monkeypatch.setattr(files, "read", lambda row: read.append(row["id"]) or original(row))
    assert send(client, session, "Third.").status_code == 201
    assert worker.process_one(database)
    first, second, third = [m for m in fake_openai.requests[2]["messages"] if m["role"] == "user"]
    assert first["content"] == "First."  # its image is past the budget: never read
    assert second["content"][0] == {"type": "text", "text": "Second."}
    assert second["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert third["content"] == "Third."
    assert read == [new["id"]]
    done = session_of(client, session["id"])
    assert [r["status"] for r in done["runs"]] == ["completed"] * 3
    assert [a["id"] for a in done["runs"][0]["attachments"]] == [old["id"]]


def test_a_session_takes_one_input_at_a_time_and_forgets_a_failed_turn(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.failures = [400]
    session = open_session(client, agent, "First")
    assert session["status"] == "queued"
    refused = send(client, session, "Too soon")
    assert refused.status_code == 409
    assert "hasn't finished" in refused.json()["detail"]
    assert worker.process_one(database)  # the first turn fails
    assert session_of(client, session["id"])["status"] == "idle"

    assert send(client, session, "Second").status_code == 201
    assert worker.process_one(database)
    asked = [m["content"] for m in fake_openai.requests[-1]["messages"] if m["role"] == "user"]
    assert asked == ["Second"]


def test_a_session_keeps_the_model_it_started_with(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    session = open_session(client, agent, "One")
    assert worker.process_one(database)
    settings = {k: agent[k] for k in ("name", "description", "provider_id", "tools")}
    body = {**settings, "model": "gpt-test-large", "revision": agent["revision"]}
    assert client.put(f"/api/agents/{agent['id']}", json=body).status_code == 200
    assert send(client, session, "Two").status_code == 201
    assert worker.process_one(database)
    open_session(client, agent, "Three")
    assert worker.process_one(database)
    assert [r["model"] for r in fake_openai.requests] == [
        "gpt-test-mini",
        "gpt-test-mini",
        "gpt-test-large",
    ]


def test_an_agents_sessions_are_listed_newest_first(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    older = open_session(client, agent, "Older")
    assert worker.process_one(database)
    assert send(client, older, "Follow-up").status_code == 201
    newer = open_session(client, agent, "Newer")
    with transaction(database) as db:
        db.execute(
            "UPDATE trans_agent_sessions SET created_at='2026-01-01T10:00:00.000+00:00' WHERE id=?",
            (older["id"],),
        )
    url = f"/api/agents/{agent['id']}/sessions"
    assert [s["id"] for s in client.get(url).json()] == [newer["id"], older["id"]]
    page = client.get(f"{url}?limit=1&offset=1")
    assert page.headers["X-Total-Count"] == "2"
    [listed] = page.json()
    assert listed["id"] == older["id"] and listed["input"] == "Older"
    assert listed["runs"] == 2 and listed["status"] == "queued"
    assert listed["usage"]["calls"] == 1 and listed["model"] == "gpt-test-mini"


def test_a_deleted_agents_sessions_stay_but_take_no_input(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    session = open_session(client, agent)
    assert worker.process_one(database)
    assert client.delete(f"/api/agents/{agent['id']}").status_code == 204
    assert session_of(client, session["id"])["status"] == "idle"
    refused = send(client, session, "Still there?")
    assert refused.status_code == 409 and "deleted" in refused.json()["detail"]
    assert client.get("/api/agent-sessions/gone").status_code == 404


def test_two_inputs_for_the_same_turn_conflict(
    client: TestClient, agent: dict, database: str
) -> None:
    from app.core.exceptions import Conflict
    from app.features.agents.schemas import AgentRunCreate

    session = open_session(client, agent)
    with pytest.raises(Conflict), transaction(database) as db:
        row = service._session_row(db, session["id"])
        service._queue_turn(db, {"id": "dashboard"}, row, 1, AgentRunCreate(input="Again"))
    assert len(session_of(client, session["id"])["runs"]) == 1


def test_a_deleted_session_goes_with_its_runs_and_cancels_its_turn(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("save_note", {"text": "x"})], "Saved."]
    done = open_session(client, agent)
    assert worker.process_one(database)  # it waits for an approval
    run = done["runs"][0]
    assert client.post(
        f"/api/agent-runs/{run['id']}/decision",
        json={"decision": "approved", "approval_label": "1.1"},
    )
    assert worker.process_one(database)
    assert detail(client, run)["notes"]
    going = open_session(client, agent, "Still queued")

    for session in (done, going):
        assert client.delete(f"/api/agent-sessions/{session['id']}").status_code == 204
        assert client.get(f"/api/agent-sessions/{session['id']}").status_code == 404
    assert client.get(f"/api/agent-runs/{run['id']}").status_code == 404
    assert client.get(f"/api/agents/{agent['id']}/sessions").json() == []
    assert not worker.process_one(database)  # the queued turn's job was cancelled
    with transaction(database) as db:
        left = {
            table: db.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"]
            for table in ("trans_agent_steps", "trans_agent_notes", "trans_llm_calls")
        }
    assert left == {"trans_agent_steps": 0, "trans_agent_notes": 0, "trans_llm_calls": 2}
    assert client.delete(f"/api/agent-sessions/{done['id']}").status_code == 404


def test_a_note_for_a_run_that_is_gone_is_not_saved(database: str) -> None:
    from app.services import tools

    context = tools.ToolContext(database, "gone", "tool 1.1 save_note")
    note = tools.find("save_note")
    assert note is not None
    output, _ = tools.run(note, {"text": "x"}, context)
    assert output == "The run is gone, so the note wasn't saved."
    with transaction(database) as db:
        assert db.execute("SELECT COUNT(*) AS n FROM trans_agent_notes").fetchone()["n"] == 0


def test_a_tool_step_says_whether_the_call_ran(
    client: TestClient, agent: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("save_note", {"text": "x"}), ("nope", {})], "Done."]
    run = start(client, agent)
    worker.process_one(database)
    url = f"/api/agent-runs/{run['id']}/decision"
    rejected = client.post(url, json={"decision": "rejected", "approval_label": "1.1"})
    assert rejected.status_code == 200
    worker.process_one(database)
    tools_ran = {
        s["output"]["name"]: s["output"]["ran"]
        for s in detail(client, run)["steps"]
        if s["kind"] == "tool"
    }
    assert tools_ran == {"save_note": False, "nope": False}
    fake_openai.replies = [[("current_time", {})], "Noon."]
    later = start(client, agent)
    worker.process_one(database)
    [ran] = [s["output"]["ran"] for s in detail(client, later)["steps"] if s["kind"] == "tool"]
    assert ran is True
