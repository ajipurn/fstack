import base64
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.services import calls, pricing, tools
from tests.conftest import MODELS_DEV, FakeOpenAI, add_provider

PNG = b"\x89PNG\r\n\x1a\n" + b"\x01" * 64


def turn(client: TestClient, provider: dict, *messages: dict, **extra):
    body = {"provider_id": provider["id"], "model": "gpt-test-mini", "messages": list(messages)}
    return client.post("/api/playground/chat", json={**body, **extra})


def user(text: str, **extra) -> dict:
    return {"role": "user", "content": text, **extra}


@pytest.fixture()
def provider(client: TestClient, database: str) -> dict:
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)
    return add_provider(client)


def recorded(database: str) -> list[dict]:
    with transaction(database) as db:
        return [calls.detail(db, c["id"]) for c in reversed(calls.recent(db))]


def test_the_whole_conversation_goes_to_the_model(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = ["Paris it is."]
    response = turn(
        client,
        provider,
        user("Capital of France?"),
        {"role": "assistant", "content": "Paris."},
        user("Say it again."),
        system="Answer briefly.",
    )
    assert response.status_code == 200, response.text
    reply = response.json()
    assert reply["message"] == {"role": "assistant", "content": "Paris it is."}
    assert reply["tool_calls"] == [] and reply["prompt"] is None
    assert reply["usage"]["total_tokens"] == 1500 and reply["cost_usd"] > 0
    sent = fake_openai.requests[0]["messages"]
    assert [(m["role"], m["content"]) for m in sent] == [
        ("system", "Answer briefly."),
        ("user", "Capital of France?"),
        ("assistant", "Paris."),
        ("user", "Say it again."),
    ]
    [call] = recorded(database)
    assert call["prompt_key"] == ":playground" and call["prompt_version"] is None
    assert call["source"] == "dashboard" and call["capability"] == "text"
    assert call["request"]["messages"][-1] == {"role": "user", "content": "Say it again."}


def test_images_go_by_id_and_reach_the_model_as_data(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    image = client.post("/api/uploads/attachments?name=a.png", content=PNG).json()
    response = turn(client, provider, user("What is this?", attachments=[image["id"]]))
    assert response.status_code == 200, response.text
    [message] = fake_openai.requests[0]["messages"]
    parts = message["content"]
    assert parts[0] == {"type": "text", "text": "What is this?"}
    url = parts[1]["image_url"]["url"]
    assert url == "data:image/png;base64," + base64.b64encode(PNG).decode()
    [call] = recorded(database)
    assert call["request"]["messages"][0]["attachments"] == [image["id"]]
    assert "base64" not in json.dumps(call["request"])  # never the bytes

    assert turn(client, provider, user("?", attachments=["missing"])).status_code == 404
    only_text = turn(
        client,
        provider,
        {"role": "assistant", "content": "x", "attachments": [image["id"]]},
        user("y"),
    )
    assert only_text.status_code == 422


def test_read_only_tools_run_and_the_model_reads_their_answers(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("current_time", {}), ("usage_summary", {"days": 2})], "It's noon."]
    response = turn(
        client, provider, user("What time is it?"), tools=["current_time", "usage_summary"]
    )
    assert response.status_code == 200, response.text
    reply = response.json()
    assert reply["message"]["content"] == "It's noon."
    assert [(c["name"], c["ok"]) for c in reply["tool_calls"]] == [
        ("current_time", True),
        ("usage_summary", True),
    ]
    assert json.loads(reply["tool_calls"][1]["output"])["days"] == 2
    offered = [t["function"]["name"] for t in fake_openai.requests[0]["tools"]]
    assert offered == ["current_time", "usage_summary"]
    second = fake_openai.requests[1]["messages"]
    assert second[1]["role"] == "assistant" and len(second[1]["tool_calls"]) == 2
    assert [m["tool_call_id"] for m in second[2:]] == ["call_0", "call_1"]
    assert len(recorded(database)) == 2 and len(reply["call_ids"]) == 2


def test_a_model_that_takes_tools_only_through_the_responses_api_gets_them_there(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    message = (
        "Function tools with reasoning_effort are not supported for gpt-test-mini in"
        " /v1/chat/completions. To use function tools, use /v1/responses or set"
        " reasoning_effort to 'none'."
    )
    error = {"message": message, "type": "invalid_request_error", "param": "reasoning_effort"}
    fake_openai.failures = [httpx.Response(400, json={"error": error})]
    response = turn(client, provider, user("What time is it?"), tools=["current_time"])
    assert response.status_code == 200, response.text
    assert response.json()["message"]["content"] == "OK"
    assert fake_openai.paths == ["/v1/chat/completions", "/v1/responses"]
    sent = fake_openai.requests[1]["tools"]
    assert [t["name"] for t in sent] == ["current_time"]  # the Responses API's tool shape


def test_a_reply_says_the_rates_it_was_billed_at(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    reply = turn(client, provider, user("Hi")).json()
    assert reply["rates"] == {"input": 0.25, "output": 2.0, "cache_read": 0.025}
    assert reply["cost_usd"] is not None


def test_a_reasoning_effort_reaches_the_model_only_when_chosen(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    assert turn(client, provider, user("Hi"), reasoning_effort="low").status_code == 200
    assert turn(client, provider, user("Hi")).status_code == 200
    assert fake_openai.requests[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in fake_openai.requests[1]


def stream(client: TestClient, provider: dict, *messages: dict, **extra) -> list[dict]:
    body = {"provider_id": provider["id"], "model": "gpt-test-mini", "messages": list(messages)}
    response = client.post("/api/playground/chat/stream", json={**body, **extra})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/x-ndjson")
    return [json.loads(line) for line in response.text.splitlines() if line]


def test_a_turn_streams_its_answer_then_its_reply(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = ["Hello there, Ana."]
    events = stream(client, provider, user("Hi"))
    pieces = [e["delta"] for e in events if e["type"] == "text"]
    assert len(pieces) > 1 and "".join(pieces) == "Hello there, Ana."
    done = events[-1]
    assert done["type"] == "done" and done["reply"]["message"]["content"] == "Hello there, Ana."
    assert done["reply"]["usage"]["total_tokens"] == 1500  # the stream's last chunk
    assert fake_openai.requests[0]["stream"] is True
    assert [c["status"] for c in recorded(database)] == ["ok"]


def test_a_streamed_turn_reports_its_tool_calls_as_they_run(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    fake_openai.replies = [[("current_time", {})], "It's noon."]
    events = stream(client, provider, user("What time is it?"), tools=["current_time"])
    tools_seen = [(e["tool"]["name"], e["tool"]["status"]) for e in events if e["type"] == "tool"]
    assert tools_seen == [("current_time", "running"), ("current_time", "done")]
    assert "".join(e["delta"] for e in events if e["type"] == "text") == "It's noon."
    assert events[-1]["type"] == "done" and len(events[-1]["reply"]["tool_calls"]) == 1


def test_a_streamed_turn_that_fails_says_why(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    fake_openai.failures = [401]
    events = stream(client, provider, user("Hi"), retries=0)
    assert events[-1]["type"] == "error" and "credentials" in events[-1]["message"]


def test_a_reasoning_model_is_asked_for_its_reasoning(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    with transaction(database) as db:
        assert pricing.reasons(db, "openai", "gpt-test-mini")  # the catalog says it reasons
        assert not pricing.reasons(db, "openai", "made-up")
    responses = add_provider(client, name="Responses", protocol="responses")
    assert turn(client, responses, user("Hi")).status_code == 200
    assert fake_openai.requests[-1]["reasoning"] == {"summary": "auto"}


def test_a_tools_bad_arguments_go_back_to_the_model(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    fake_openai.replies = [[("usage_summary", {"days": 0})], "Sorry."]
    reply = turn(client, provider, user("Usage?"), tools=["usage_summary"]).json()
    assert reply["tool_calls"][0]["ok"] is False
    assert "days" in reply["tool_calls"][0]["output"]
    assert "days" in fake_openai.requests[1]["messages"][-1]["content"]


def test_tools_that_change_something_are_not_offered(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, monkeypatch: pytest.MonkeyPatch
) -> None:
    writer = tools.AppTool(
        "save_thing", "Saves.", tools.NoArgs, lambda ctx, a: "saved", read_only=False
    )
    monkeypatch.setitem(tools.TOOLS, "save_thing", writer)
    refused = turn(client, provider, user("Save it"), tools=["save_thing"])
    assert refused.status_code == 422 and "read-only" in refused.json()["detail"]
    assert turn(client, provider, user("x"), tools=["nope"]).status_code == 422
    listed = client.get("/api/playground/tools").json()
    assert {"name": "save_thing", "description": "Saves.", "read_only": False} in listed
    assert {"current_time", "usage_summary"} <= {t["name"] for t in listed if t["read_only"]}
    read_only = [t["read_only"] for t in listed]
    assert read_only == sorted(read_only, reverse=True)  # every tool, read-only ones first
    assert fake_openai.requests == []


def test_a_model_that_keeps_calling_tools_is_stopped(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    fake_openai.replies = [[("current_time", {})]] * 10
    response = turn(client, provider, user("Loop"), tools=["current_time"])
    assert response.status_code == 422 and "5 rounds" in response.json()["detail"]
    assert len(fake_openai.requests) == 6


def test_a_call_to_a_tool_not_offered_is_an_error(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    fake_openai.replies = [[("usage_summary", {})]]
    response = turn(client, provider, user("x"), tools=["current_time"])
    assert response.status_code == 502
    assert recorded(database)[0]["status"] == "error"


def test_variables_fill_the_system_and_user_messages(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI
) -> None:
    ok = turn(
        client,
        provider,
        user("Rewrite: {{text}}"),
        system="Tone: {{ tone }}",
        variables={"text": "hello", "tone": "calm"},
    )
    assert ok.status_code == 200, ok.text
    sent = fake_openai.requests[0]["messages"]
    assert sent[0]["content"] == "Tone: calm" and sent[1]["content"] == "Rewrite: hello"
    absent = turn(client, provider, user("{{text}}"), system="{{tone}}")
    assert absent.status_code == 422 and "tone, text" in absent.json()["detail"]


def test_a_loaded_prompt_version_owns_its_calls(
    client: TestClient, provider: dict, fake_openai: FakeOpenAI, database: str
) -> None:
    version = client.get("/api/prompts/summarize").json()["versions"][0]
    ok = turn(client, provider, user("x"), system="s", prompt_version_id=version["id"])
    assert ok.json()["prompt"] == {"key": "summarize", "version": version["version"]}
    [call] = recorded(database)
    assert (call["prompt_key"], call["prompt_version"]) == ("summarize", version["version"])
    assert turn(client, provider, user("x"), prompt_version_id="gone").status_code == 404


def test_the_last_message_must_be_the_users(client: TestClient, provider: dict) -> None:
    assert turn(client, provider, {"role": "assistant", "content": "hi"}).status_code == 422
    assert turn(client, provider, user("")).status_code == 422
