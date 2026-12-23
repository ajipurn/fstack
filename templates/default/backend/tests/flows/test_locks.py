"""MySQL locks each row a transaction writes until it commits. Someone who cancels or deletes a
run while the worker writes it waits for the worker, or the worker for them: when each waits
for the other (a deadlock), MySQL fails one of the two."""

import threading
import time

import pytest
from fastapi.testclient import TestClient

from app.db.session import Connection
from app.workers import worker
from tests.flows.test_flows import Asked, asked, detail, provider, start  # noqa: F401


@pytest.fixture()
def database(mysql_database: str) -> str:
    return mysql_database


CHECKPOINT = "INSERT INTO trans_flow_checkpoints"
OUTCOME = "UPDATE trans_flow_runs SET status=?, output=?"


@pytest.mark.parametrize(
    ("moment", "method", "answer", "ends"),
    [
        (CHECKPOINT, "POST", 200, "cancelled"),
        (CHECKPOINT, "DELETE", 204, None),
        (OUTCOME, "POST", 409, "completed"),
        (OUTCOME, "DELETE", 204, None),
    ],
)
def test_a_run_is_cancelled_or_deleted_as_the_worker_writes_it(
    client: TestClient,
    provider: dict,  # noqa: F811
    asked: Asked,  # noqa: F811
    database: str,
    monkeypatch: pytest.MonkeyPatch,
    moment: str,
    method: str,
    answer: int,
    ends: str | None,
) -> None:
    run = start(client, provider)
    url = f"/api/flows/runs/{run['id']}"
    answers: list[object] = []

    def ask() -> None:
        try:
            path = f"{url}/cancel" if method == "POST" else url
            answers.append(client.request(method, path).status_code)
        except Exception as error:  # noqa: BLE001 - the test client raises what the API would log
            answers.append(error)

    asking = threading.Thread(target=ask)
    execute = Connection.execute

    def slowly(self: Connection, sql: str, values: tuple = ()):
        """The request starts right after the worker wrote `moment`, and each holds its locks
        for a while, so that the two transactions overlap."""
        result = execute(self, sql, values)
        if moment in sql and asking.ident is None:
            asking.start()
            time.sleep(0.6)
        elif "SET status='cancelled', error='Cancelled.'" in sql:
            time.sleep(0.3)
        return result

    monkeypatch.setattr(Connection, "execute", slowly)
    worker.process_one(database)
    asking.join()
    assert answers == [answer]
    assert detail(client, run).get("status") == ends
