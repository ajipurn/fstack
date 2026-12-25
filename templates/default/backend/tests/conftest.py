import base64
import json
import os
import secrets
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Literal

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field
from sqlalchemy import URL, make_url, text

from app.core.config import get_settings
from app.core.exceptions import ProviderError
from app.db.migrations import migrate
from app.db.session import engine_for, transaction
from app.llm import backends, outputs
from app.services import auth, pricing, prompts
from tests import keys

ACCESS_KEY = "test-access-key-0123456789-abcdefghij"
# The template ships no prompts; tests run against these two.
PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"


@pytest.fixture(autouse=True)
def settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    get_settings.cache_clear()
    monkeypatch.setenv("APP_ENVIRONMENT", "test")
    monkeypatch.setenv("APP_DATA_DIR", str(tmp_path / "files"))
    monkeypatch.setenv("APP_S3_BUCKET", "")
    monkeypatch.setenv("APP_ACCESS_KEY", ACCESS_KEY)
    monkeypatch.setenv(
        "APP_ENCRYPTION_KEY", base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
    )
    monkeypatch.setenv("APP_LOG_LLM_PAYLOADS", "true")
    yield
    get_settings.cache_clear()


class Summary(BaseModel):
    title: str = Field(description="Short headline, at most 8 words")
    summary: str = Field(description="Two or three sentences")
    key_points: list[str] = Field(description="3-5 bullet points", max_length=8)
    sentiment: Literal["positive", "neutral", "negative", "mixed"]


@pytest.fixture(autouse=True)
def structured_summarize(monkeypatch: pytest.MonkeyPatch) -> None:
    """tests/prompts/summarize.md answers with typed JSON, the way a project would list it."""
    monkeypatch.setitem(outputs.OUTPUTS, "summarize", Summary)


@pytest.fixture(autouse=True)
def offline_prices(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never download models.dev; saving a provider leaves prices as they are."""

    def offline(url: str | None = None) -> dict:
        raise ProviderError("models.dev is offline in tests.")

    monkeypatch.setattr(pricing, "fetch_catalog", offline)
    monkeypatch.setattr(pricing, "fetch_units", lambda catalogs, url=None: {})


@pytest.fixture()
def keyring(monkeypatch: pytest.MonkeyPatch) -> None:
    """tests/keys.py says who a key is, in place of a feature's keys.py if the project has
    one: `keys.key_for(permissions)` is then a member's key that holds exactly those."""
    monkeypatch.setattr(auth, "keyring", lambda: keys)


@pytest.fixture(scope="session")
def migrated(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """An empty SQLite database at every head. Running every revision takes longer than most
    tests, so it is done once, and `database` starts each test from a copy."""
    path = tmp_path_factory.mktemp("migrated") / "test.db"
    migrate(f"sqlite:///{path}")
    return path


@pytest.fixture()
def database(migrated: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    url = f"sqlite:///{shutil.copy(migrated, tmp_path / 'test.db')}"
    monkeypatch.setenv("APP_DATABASE_URL", url)
    get_settings.cache_clear()
    with transaction(url) as db:
        prompts.sync_files(db, PROMPTS_DIR)
    yield url
    engine_for.cache_clear()


def mysql_server() -> URL | None:
    """TEST_DATABASE_URL: a MySQL server (`mysql://` or `mysql+pymysql://`, any database
    in it is ignored). Set, the tests that take `mysql_database` or `any_database` run on
    MySQL too, each in a scratch database of its own that is dropped afterwards."""
    value = os.environ.get("TEST_DATABASE_URL", "")
    if not value:
        return None
    server = make_url(value)
    return server.set(drivername="mysql+pymysql") if server.drivername == "mysql" else server


@pytest.fixture()
def mysql_database(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    server = mysql_server()
    if server is None:
        pytest.skip("set TEST_DATABASE_URL to a MySQL server to run this on MySQL")
    name = f"fstack_test_{secrets.token_hex(6)}"
    url = server.set(database=name).render_as_string(hide_password=False)
    monkeypatch.setenv("APP_DATABASE_URL", url)
    get_settings.cache_clear()
    try:
        migrate(url)  # creates the database
        with transaction(url) as db:
            prompts.sync_files(db, PROMPTS_DIR)
        yield url
    finally:
        with engine_for(url).connect() as connection:
            connection.execute(text(f"DROP DATABASE IF EXISTS `{name}`"))
        engine_for(url).dispose()
        engine_for.cache_clear()


@pytest.fixture(params=["sqlite", "mysql"])
def any_database(request: pytest.FixtureRequest) -> str:
    """The test runs on SQLite, and on MySQL too when TEST_DATABASE_URL is set."""
    return request.getfixturevalue("database" if request.param == "sqlite" else "mysql_database")


@pytest.fixture()
def client(database: str) -> Iterator[TestClient]:
    from app.main import create_app

    with TestClient(create_app(database)) as test_client:
        response = test_client.post("/api/auth/login", json={"key": ACCESS_KEY})
        assert response.status_code == 200, response.text
        test_client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        yield test_client


class FakeOpenAI:
    """Answers Chat Completions requests through httpx.MockTransport, and plain text
    through the Responses API."""

    def __init__(self) -> None:
        self.replies: list[str | list[tuple[str, dict]]] = []
        self.finishes: list[str] = []  # finish_reason of each reply; "stop" once used up
        self.requests: list[dict] = []
        self.paths: list[str] = []  # each request's path: which API it went through
        # Answered before succeeding: an HTTP status, a whole response, or an exception the
        # transport raises (httpx.ConnectError = the endpoint can't be reached).
        self.failures: list[int | httpx.Response | Exception] = []
        self.usage = {"prompt_tokens": 1200, "completion_tokens": 300, "total_tokens": 1500}

    catalog = ("gpt-test-mini", "text-embedding-test", "gpt-test-large")

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path.endswith("/models"):
            data = [{"id": m, "object": "model", "created": 0} for m in self.catalog]
            return httpx.Response(200, json={"object": "list", "data": data})
        body = json.loads(request.content)
        self.requests.append(body)
        self.paths.append(request.url.path)
        if self.failures:
            failure = self.failures.pop(0)
            if isinstance(failure, Exception):
                raise failure
            if isinstance(failure, httpx.Response):
                return failure
            error = {"error": {"message": "simulated failure", "type": "test"}}
            return httpx.Response(failure, json=error)
        content = self.replies.pop(0) if self.replies else "OK"
        if request.url.path.endswith("/responses"):
            return self.responses_answer(body, str(content))
        if body.get("stream"):
            return self.streamed(body, content)
        # A reply that is a list asks for those tool calls: [(name, {arguments}), ...].
        calls = content if isinstance(content, list) else []
        finish = self.finishes.pop(0) if self.finishes else ("tool_calls" if calls else "stop")
        message: dict = {"role": "assistant", "content": None if calls else content}
        if calls:
            message["tool_calls"] = [
                {
                    "id": f"call_{i}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(arguments)},
                }
                for i, (name, arguments) in enumerate(calls)
            ]
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-test",
                "object": "chat.completion",
                "created": 0,
                "model": body["model"],
                "choices": [{"index": 0, "finish_reason": finish, "message": message}],
                "usage": self.usage,
            },
        )

    def streamed(self, body: dict, content: str | list[tuple[str, dict]]) -> httpx.Response:
        """A Chat Completions stream: the text in pieces of a few characters (or the tool
        calls), then the finish reason, then the usage, as server-sent events."""
        calls = content if isinstance(content, list) else []
        finish = self.finishes.pop(0) if self.finishes else ("tool_calls" if calls else "stop")

        def chunk(delta: dict, reason: str | None = None, **extra) -> str:
            choice = {"index": 0, "delta": delta, "finish_reason": reason}
            payload = {
                "id": "chatcmpl-test",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": body["model"],
                "choices": [choice] if delta is not None else [],
                **extra,
            }
            return f"data: {json.dumps(payload)}\n\n"

        events = [chunk({"role": "assistant", "content": ""})]
        if calls:
            events += [
                chunk(
                    {
                        "tool_calls": [
                            {
                                "index": i,
                                "id": f"call_{i}",
                                "type": "function",
                                "function": {"name": name, "arguments": json.dumps(arguments)},
                            }
                        ]
                    }
                )
                for i, (name, arguments) in enumerate(calls)
            ]
        else:
            text = str(content)
            events += [chunk({"content": text[i : i + 4]}) for i in range(0, len(text), 4)]
        events.append(chunk({}, finish))
        events.append(chunk(None, usage=self.usage))
        events.append("data: [DONE]\n\n")
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content="".join(events).encode()
        )

    def responses_answer(self, body: dict, content: str) -> httpx.Response:
        text = {"type": "output_text", "text": content, "annotations": []}
        message = {"type": "message", "id": "m", "role": "assistant", "status": "completed"}
        usage = {
            "input_tokens": self.usage["prompt_tokens"],
            "output_tokens": self.usage["completion_tokens"],
            "total_tokens": self.usage["total_tokens"],
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens_details": {"reasoning_tokens": 0},
        }
        answer = {
            "id": "resp-test",
            "object": "response",
            "created_at": 0,
            "model": body["model"],
            "status": "completed",
            "incomplete_details": None,
            "output": [{**message, "content": [text]}],
            "usage": usage,
            "parallel_tool_calls": False,
            "tool_choice": "auto",
            "tools": [],
        }
        return httpx.Response(200, json=answer)


@pytest.fixture()
def fake_openai(monkeypatch: pytest.MonkeyPatch) -> FakeOpenAI:
    fake = FakeOpenAI()
    original = backends._openai

    def patched(spec: backends.ModelSpec):
        client = original(spec)
        return client.with_options(
            http_client=httpx.Client(transport=httpx.MockTransport(fake.handler))
        )

    monkeypatch.setattr(backends, "_openai", patched)
    return fake


def add_provider(client: TestClient, **overrides) -> dict:
    body = {
        "name": "OpenAI",
        "kind": "openai",
        "base_url": "https://api.openai.test/v1",
        "models": ["gpt-test-mini"],
        "api_key": "sk-test-1234567890abcdef",
        "catalog_id": "openai",
        **overrides,
    }
    response = client.post("/api/providers", json=body)
    assert response.status_code == 201, response.text
    return response.json()


MODELS_DEV = {
    "openai": {
        "id": "openai",
        "models": {
            "gpt-test-mini": {
                "id": "gpt-test-mini",
                "name": "GPT Test Mini",
                "cost": {"input": 0.25, "output": 2.0, "cache_read": 0.025},
                "limit": {"context": 400000, "output": 128000},
                "reasoning": True,
            }
        },
    },
    "anthropic": {
        "id": "anthropic",
        "models": {
            "claude-test": {
                "id": "claude-test",
                "name": "Claude Test",
                "cost": {
                    "input": 1.0,
                    "output": 5.0,
                    "cache_read": 0.1,
                    "cache_write": 1.25,
                    "tiers": [
                        {"input": 2.0, "output": 10.0, "tier": {"type": "context", "size": 200000}}
                    ],
                },
                "limit": {"context": 1000000, "output": 64000},
            }
        },
    },
    "amazon-bedrock": {
        "id": "amazon-bedrock",
        "models": {
            "anthropic.claude-test-v1:0": {
                "id": "anthropic.claude-test-v1:0",
                "name": "Claude Test (Bedrock)",
                "cost": {"input": 1.1, "output": 5.5},
            }
        },
    },
}
