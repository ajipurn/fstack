import asyncio

import httpx
import pytest
from anyio.to_thread import current_default_thread_limiter
from fastapi.testclient import TestClient
from sqlalchemy import QueuePool, create_engine
from sqlalchemy.exc import ResourceClosedError

from app.db import session
from app.db.session import Connection, transaction
from app.main import create_app
from tests.conftest import ACCESS_KEY


def test_a_write_commits_before_its_response_is_sent(client: TestClient, monkeypatch) -> None:
    """A client that refetches as soon as a write answers must see the new rows."""
    events: list[str] = []
    commit = Connection.commit

    def recording_commit(self: Connection) -> None:
        commit(self)
        events.append("commit")

    monkeypatch.setattr(Connection, "commit", recording_commit)
    app = client.app

    async def recording_app(scope, receive, send):
        async def recording_send(message):
            if message["type"] == "http.response.start":
                events.append("response")
            await send(message)

        await app(scope, receive, recording_send)

    with TestClient(recording_app, headers=client.headers, cookies=client.cookies) as recorder:
        body = {"name": "OpenAI", "kind": "openai", "api_key": "sk-test-1234567890abcdef"}
        assert recorder.post("/api/providers", json=body).status_code == 201
    assert events[-2:] == ["commit", "response"]


@pytest.mark.parametrize("path", ["/api/settings", "/api/models"])
def test_more_requests_than_threads_and_connections_are_all_answered(
    database: str, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """A request that keeps a connection while it waits for a thread locks the API up: every
    thread is then waiting for a connection. /api/models has a return type, which FastAPI
    checks on one more thread."""
    engine = create_engine(
        database,
        poolclass=QueuePool,
        pool_size=1,
        max_overflow=0,
        pool_timeout=5,
        connect_args={"check_same_thread": False},
    )
    monkeypatch.setattr(session, "engine_for", lambda url: engine)
    transport = httpx.ASGITransport(create_app(database))
    headers = {"Authorization": f"Bearer {ACCESS_KEY}"}

    async def burst() -> list[httpx.Response]:
        current_default_thread_limiter().total_tokens = 1
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver", headers=headers
        ) as http:
            return await asyncio.gather(*(http.get(path) for _ in range(4)))

    try:
        assert [answer.status_code for answer in asyncio.run(burst())] == [200] * 4
    finally:
        engine.dispose()


def test_a_transaction_that_has_ended_takes_no_connection(database: str) -> None:
    with transaction(database) as db:
        pass
    with pytest.raises(ResourceClosedError):
        db.execute("SELECT 1")
