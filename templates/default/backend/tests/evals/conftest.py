import json
import threading
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.services import prompts, runs
from tests.conftest import FakeOpenAI, add_provider

PROMPTS = Path(__file__).resolve().parents[2] / "prompts"


class Models:
    """Answers by what is asked, since a run asks for several answers at once. `answer` and
    `verdict` can be replaced: each takes the user message, and an int is an HTTP status."""

    def __init__(self, fake: FakeOpenAI) -> None:
        self.asked: list[dict] = []  # {model, system, user} of each request, the judge's too
        self.answer: Callable[[str, str], str | int] = lambda user, model: "OK"
        self.verdict: Callable[[str], list[bool] | int] = lambda user: [True]
        self._lock = threading.Lock()
        self._fake = fake
        self._reply = fake.handler
        fake.handler = self.handle  # type: ignore[method-assign]

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return self._reply(request)
        body = json.loads(request.content)
        by_role = {message["role"]: message["content"] for message in body["messages"]}
        system = next((text for role, text in by_role.items() if role != "user"), "")
        judging = "You grade one answer" in system
        user = by_role["user"]
        reply: str | int | list[bool]
        reply = self.verdict(user) if judging else self.answer(user, body["model"])
        with self._lock:
            self.asked.append({"model": body["model"], "system": system, "user": user})
            if isinstance(reply, int):
                self._fake.failures.append(reply)
            elif isinstance(reply, list):
                items = [
                    {"number": n, "reason": f"Because {n}.", "passed": passed}
                    for n, passed in enumerate(reply, 1)
                ]
                self._fake.replies.append(json.dumps({"criteria": items}))
            else:
                self._fake.replies.append(reply)
            return self._reply(request)

    def answers(self) -> list[dict]:
        return [one for one in self.asked if "You grade one answer" not in one["system"]]


@pytest.fixture()
def models(fake_openai: FakeOpenAI, database: str, monkeypatch: pytest.MonkeyPatch) -> Models:
    for schedule in ("BACKOFF", "RATE_LIMIT_BACKOFF", "UNREACHABLE_BACKOFF"):
        monkeypatch.setattr(runs, f"{schedule}_SECONDS", (0, 0, 0, 0, 0))
    with transaction(database) as db:
        prompts.sync_files(db, PROMPTS)  # the judge's prompt
    return Models(fake_openai)


@pytest.fixture()
def provider(client: TestClient) -> dict:
    return add_provider(client)
