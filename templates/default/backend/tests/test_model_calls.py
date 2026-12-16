"""Model calls made while a request waits (app/api/routes/_model_calls.py): on threads of
their own, and only a few at once per member."""

import asyncio
import builtins
import io
import os
import socket
import threading
from collections.abc import Coroutine, Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.routes import _model_calls
from app.api.routes._model_calls import MEMBER_CALLS, THREADS, start_call
from app.core.config import BACKEND_ROOT
from app.core.exceptions import TooManyRequests
from app.core.permissions import Permission
from tests import keys
from tests.conftest import ACCESS_KEY

ONE = {"id": "api", "member": {"id": "m:one", "name": "One"}, "role": None}
TWO = {"id": "dashboard", "member": {"id": "m:two", "name": "Two"}, "role": None}
OWNER = {"id": "api", "member": None, "role": None}


@contextmanager
def offline() -> Iterator[list[str]]:
    """Inside, a name lookup, a connection, or opening a file outside the project fails and
    is listed, for the test to assert there was none."""
    tried: list[str] = []
    real_open = builtins.open

    def no_network(*args: object, **kwargs: object) -> None:
        tried.append("network")
        raise OSError("Tests stay offline.")

    def project_open(file, *args, **kwargs):
        if not isinstance(file, int):
            name = os.fsdecode(file)
            path = Path(name)
            outside = not path.resolve().is_relative_to(BACKEND_ROOT)
            if name.startswith("file:") or ".." in path.parts or outside:
                tried.append(f"open {name}")
                raise PermissionError(name)
        return real_open(file, *args, **kwargs)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(socket.socket, "connect", no_network)
        patch.setattr(socket.socket, "connect_ex", no_network)
        patch.setattr(socket, "getaddrinfo", no_network)
        patch.setattr(socket, "create_connection", no_network)
        patch.setattr(builtins, "open", project_open)
        patch.setattr(io, "open", project_open)
        yield tried


def run_offline(main: Coroutine[object, object, None]) -> list[str]:
    """`main` run offline(), on an event loop made before it goes offline: on Windows a
    loop's wake-up pipe is a loopback connection (socket.socketpair), which offline()
    refuses. What offline() listed."""
    with asyncio.Runner() as runner:
        runner.get_loop()
        with offline() as tried:
            runner.run(main)
    return tried


def thread_name() -> str:
    return threading.current_thread().name


def test_a_member_has_only_a_few_calls_going_and_no_one_else_waits_for_them() -> None:
    release = threading.Event()

    async def scenario() -> None:
        # Nobody awaits these yet, as when their requests have closed: they count anyway.
        going = [start_call(ONE, release.wait, 5) for _ in range(MEMBER_CALLS)]
        try:
            with pytest.raises(TooManyRequests) as refused:
                start_call(ONE, release.wait, 5)
            assert refused.value.status_code == 429
            assert str(MEMBER_CALLS) in refused.value.detail
            # Another member, and the owner, still get theirs, on the model calls' threads.
            assert (await start_call(TWO, thread_name)).startswith("model-call")
            assert (await start_call(OWNER, thread_name)).startswith("model-call")
        finally:
            release.set()
        assert await asyncio.gather(*going) == [True] * MEMBER_CALLS
        # Once they are done, so is their count.
        assert "m:one" not in _model_calls._going
        assert await start_call(ONE, lambda: "again") == "again"

    assert run_offline(scenario()) == []
    assert _model_calls._going == {}


def test_a_call_that_fails_gives_its_place_back() -> None:
    def fails() -> None:
        raise RuntimeError("no")

    async def scenario() -> None:
        for _ in range(MEMBER_CALLS + 1):
            with pytest.raises(RuntimeError):
                await start_call(ONE, fails)

    assert run_offline(scenario()) == []
    assert _model_calls._going == {}


def test_model_calls_on_every_thread_leave_the_default_pool_free() -> None:
    release = threading.Event()

    async def scenario() -> None:
        busy = [start_call(OWNER, release.wait, 5) for _ in range(THREADS + 2)]
        try:
            # Uploads and other short work use asyncio's default pool: it is not held up.
            assert await asyncio.wait_for(asyncio.to_thread(lambda: "free"), 2) == "free"
        finally:
            release.set()
        assert await asyncio.gather(*busy) == [True] * (THREADS + 2)

    assert run_offline(scenario()) == []


@pytest.mark.parametrize(
    ("path", "permission", "body"),
    [
        (
            "/api/runs",
            Permission.PROMPTS_RUN,
            {"prompt_key": "summarize", "provider_id": "nope", "model": "gpt-test-mini"},
        ),
        *(
            (
                path,
                Permission.PLAYGROUND_USE,
                {
                    "provider_id": "nope",
                    "model": "gpt-test-mini",
                    "messages": [{"role": "user", "content": "Hi"}],
                },
            )
            for path in ("/api/playground/chat", "/api/playground/chat/stream")
        ),
    ],
)
def test_a_member_past_the_limit_gets_429_and_the_owner_does_not(
    database: str,
    keyring: None,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    permission: str,
    body: dict,
) -> None:
    from app.main import create_app

    key = keys.key_for([permission])
    monkeypatch.setitem(_model_calls._going, keys.holder(None, key)["member_id"], MEMBER_CALLS)
    # The client's event loop is made first: see run_offline.
    with TestClient(create_app(database)) as api, offline() as tried:
        refused = api.post(path, json=body, headers={"Authorization": f"Bearer {key}"})
        assert refused.status_code == 429
        assert refused.json() == {
            "detail": f"You have {MEMBER_CALLS} model calls going. Try again once one has finished."
        }
        owner = api.post(path, json=body, headers={"Authorization": f"Bearer {ACCESS_KEY}"})
        assert owner.status_code != 429
    assert tried == []
