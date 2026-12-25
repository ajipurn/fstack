"""A GET whose JSON the client has already (`If-None-Match`) answers 304 without it, and
nothing else changes on its way out (`Unchanged`, app/main.py)."""

import asyncio
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.main import Unchanged
from app.services import calls
from tests import keys
from tests.conftest import add_provider

HERE = Path(__file__)


def test_a_304_until_the_answer_changes(client: TestClient) -> None:
    add_provider(client, name="First")
    first = client.get("/api/providers")
    held = {"If-None-Match": first.headers["etag"]}
    again = client.get("/api/providers", headers=held)
    assert (again.status_code, again.content) == (304, b"")
    # Still nothing for the browser to write to its disk.
    assert again.headers["cache-control"] == "no-store"

    add_provider(client, name="Second")
    changed = client.get("/api/providers", headers=held)
    assert changed.status_code == 200 and len(changed.json()) == 2
    assert changed.headers["etag"] != first.headers["etag"]


def test_a_304_needs_the_key_and_the_permission(client: TestClient, keyring) -> None:
    held = {"If-None-Match": client.get("/api/providers").headers["etag"]}
    client.cookies.clear()
    may = {"Authorization": f"Bearer {keys.key_for(['providers.view'])}"}
    may_not = {"Authorization": f"Bearer {keys.key_for(['prompts.view'])}"}
    assert client.get("/api/providers", headers=held | may).status_code == 304
    assert client.get("/api/providers", headers=held | may_not).status_code == 403
    assert client.get("/api/providers", headers=held).status_code == 401


def test_a_304_brings_the_total_of_now(client: TestClient, database: str) -> None:
    """A page of a list can stay as it is while the list grows."""
    past = "/api/usage/calls?limit=1&offset=50"
    before = client.get(past)
    assert before.json() == [] and before.headers["x-total-count"] == "0"
    with transaction(database) as db:
        db.execute(
            "INSERT INTO trans_llm_calls (id, provider_name, provider_kind, model, prompt_key,"
            " status, source, created_at) VALUES ('c1','P','openai','m','k','ok','api',?)",
            ("2026-12-01T00:00:00.000+00:00",),
        )
        assert calls.count(db) == 1
    after = client.get(past, headers={"If-None-Match": before.headers["etag"]})
    assert after.status_code == 304 and after.headers["x-total-count"] == "1"


# ── what passes as it is ─────────────────────────────────────────────────────

app = FastAPI()
PIECE = b'{"done": 1}\n'


@app.get("/json")
def plain():
    return {"done": 1}


@app.get("/stream")
def stream():
    return StreamingResponse(iter([PIECE, PIECE]), media_type="application/json")


@app.get("/lines")
def lines():
    return StreamingResponse(iter([PIECE, PIECE]), media_type="application/x-ndjson")


@app.get("/export")
def export():
    return Response("a,b", media_type="text/csv")


@app.get("/file")
def file():
    return FileResponse(HERE, media_type="application/json")


@app.get("/cached")
def cached():
    """As a recording's waveform: the browser keeps it, and never asks while it does."""
    return JSONResponse([1], headers={"Cache-Control": "private, max-age=60"})


@app.get("/tagged")
def tagged():
    return JSONResponse([1], headers={"ETag": '"v1"'})


@app.api_route("/json", methods=["POST", "HEAD"])
def write():
    return {"done": 1}


def answer(app, method: str, path: str, headers: dict[str, str]) -> list[dict]:
    """Every message the app sends, as the server gets them."""
    sent: list[dict] = []

    async def receive() -> dict:
        return await asyncio.Future()  # the client stays, and sends nothing more

    async def send(message: dict) -> None:
        sent.append({**message, "headers": sorted(message.get("headers", []))})

    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "query_string": b"",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
    }
    asyncio.run(app(scope, receive, send))
    return sent


def tag_of(messages: list[dict]) -> str:
    return dict(messages[0]["headers"])[b"etag"].decode()


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/stream"),
        ("GET", "/lines"),
        ("GET", "/export"),
        ("GET", "/file"),
        ("GET", "/cached"),
        ("GET", "/tagged"),
        ("GET", "/missing"),
        ("POST", "/json"),
        ("HEAD", "/json"),
    ],
)
def test_the_rest_passes_as_it_is(method: str, path: str) -> None:
    held = {"If-None-Match": '"v1"'}
    assert answer(Unchanged(app), method, path, held) == answer(app, method, path, held)


def test_a_stream_that_starts_as_the_held_answer_is_sent_whole() -> None:
    """The tag is of a whole body: a first piece that matches it says nothing of the rest."""

    one = Response(PIECE, media_type="application/json")
    held = {"If-None-Match": tag_of(answer(Unchanged(one), "GET", "/", {}))}
    assert answer(Unchanged(app), "GET", "/stream", held) == answer(app, "GET", "/stream", held)


def test_a_client_that_sends_no_tag_gets_the_same_answer_and_a_tag() -> None:
    (start, body), (plain_start, plain_body) = (
        answer(served, "GET", "/json", {}) for served in (Unchanged(app), app)
    )
    assert body == plain_body and start["status"] == 200
    assert [h for h in start["headers"] if h[0] != b"etag"] == plain_start["headers"]


@pytest.mark.parametrize("form", ["{}", 'W/"other", {}'])
def test_the_tag_comes_back_strong_or_weak(form: str) -> None:
    """nginx's gzip makes a strong tag weak, so a proxy may send either."""
    weak = tag_of(answer(Unchanged(app), "GET", "/json", {}))
    for tag in (weak, weak.removeprefix("W/")):
        held = {"If-None-Match": form.format(tag)}
        assert answer(Unchanged(app), "GET", "/json", held)[0]["status"] == 304
