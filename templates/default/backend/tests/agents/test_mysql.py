"""Agents on MySQL. The other tests here run on SQLite, which takes SQL that MySQL refuses: a
column named with one of MySQL's reserved words, unquoted. These take a run through every
statement of the worker's."""

import threading
import time

import pytest
from fastapi.testclient import TestClient

from app.db.session import Connection
from app.workers import worker
from tests.agents.test_agents import (  # noqa: F401 - run here too, on this module's database
    agent,
    detail,
    start,
    test_a_change_waits_for_a_person_then_carries_on,
    test_a_deleted_session_goes_with_its_runs_and_cancels_its_turn,
    test_a_session_remembers_its_earlier_turns,
    test_an_agent_answers_with_its_tools,
    test_an_interrupted_run_resumes_from_its_journal,
)
from tests.conftest import FakeOpenAI


@pytest.fixture()
def database(mysql_database: str) -> str:
    return mysql_database


def test_a_run_is_cancelled_as_it_finishes(
    client: TestClient,
    agent: dict,  # noqa: F811
    fake_openai: FakeOpenAI,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The worker finishes the run and lets it go, or the person does, and the other one is
    told: neither waits for a row the other holds until MySQL fails one of them."""
    fake_openai.replies = ["Noon."]
    run = start(client, agent)
    answers: list[object] = []

    def ask() -> None:
        try:
            answers.append(client.post(f"/api/agent-runs/{run['id']}/cancel").status_code)
        except Exception as error:  # noqa: BLE001 - the test client raises what the API would log
            answers.append(error)

    asking = threading.Thread(target=ask)
    execute = Connection.execute

    def slowly(self: Connection, sql: str, values: tuple = ()):
        """The request starts right after the worker wrote the run's outcome, and each holds
        its locks for a while, so that the two transactions overlap."""
        result = execute(self, sql, values)
        if "UPDATE trans_agent_runs SET status=?, turns=?" in sql and asking.ident is None:
            asking.start()
            time.sleep(0.6)
        elif "SET status='cancelled', error='Cancelled.'" in sql:
            time.sleep(0.3)
        return result

    monkeypatch.setattr(Connection, "execute", slowly)
    worker.process_one(database)
    asking.join()
    assert answers == [409]
    assert detail(client, run)["status"] == "completed"
