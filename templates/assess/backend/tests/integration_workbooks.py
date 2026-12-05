"""Setup and workbooks for the integration tests, on the narratives tests' library and roster
(narrative_workbooks.py: level Lead with PLAN-1, PLAN-2 and TEAM-1; P-1 to P-3). Workbooks
are built in the test with openpyxl, as there (no binary files)."""

from collections.abc import Sequence
from typing import Any

from fastapi.testclient import TestClient

from app.db.session import transaction
from tests.narrative_workbooks import REVIEWER, ok, upload, xlsx

INSTRUMENTS = "/api/integration/instruments"
LEVELS = "/api/integration/levels"
LOOKUP = "/api/integration/lookup"
RESULTS = "/api/integration/results"
IMPORTS = "/api/integration/results/imports"
SOURCE = "/api/integration/source"
PARTICIPANTS = "/api/integration/participants"

SIM = {
    "code": "SIM",
    "name": "Simulation",
    "scope": "key_action",
    "kind": "score",
    "required": True,
}
INT = {
    "code": "INT",
    "name": "Interview",
    "scope": "key_action",
    "kind": "level",
    "required": True,
    "level_min": 1,
    "level_max": 5,
    "red_to": 2,
    "green_from": 4,
}
PQ = {
    "code": "PQ",
    "name": "Personality questionnaire",
    "scope": "competency",
    "kind": "colour",
    "required": False,
}
DEFAULT = {"SIM": 400, "INT": 350, "PQ": 250}


def put_instruments(client: TestClient, *items: dict[str, Any]):
    return client.put(INSTRUMENTS, json={"instruments": list(items), "reviewer": REVIEWER})


def put_level(client: TestClient, level: str = "Lead", **body: Any):
    """Save a level's weights from the revision it has now, unless `revision` is given."""
    revision = body.pop("revision", None)
    if revision is None:
        revision = ok(client.get(f"{LEVELS}/{level}"))["revision"]
    wanted = {"colour_value": 0.75, "neutral_band": 0.2, "default": DEFAULT, **body}
    return client.put(
        f"{LEVELS}/{level}", json={"revision": revision, "reviewer": REVIEWER, **wanted}
    )


def configure(client: TestClient, *, weights: bool = True) -> None:
    """SIM, INT and PQ; level Lead's default set; the lookup filled for the library."""
    ok(put_instruments(client, SIM, INT, PQ))
    if weights:
        ok(put_level(client))
    ok(client.post(f"{LOOKUP}/fill", json={"reviewer": REVIEWER}))


def sheet(header: Sequence[Any], *rows: Sequence[Any]) -> list[list[Any]]:
    return [list(header), *(list(row) for row in rows)]


# Everything for one participant, by ref: SIM, INT and PQ.
def everything(ref: str, sim: float = 0.6, level: int = 5, colour: str = "green") -> dict:
    return {
        "SIM": sheet(["Ref", "PLAN-1", "PLAN-2", "TEAM-1"], [ref, sim, sim, sim]),
        "INT": sheet(["Ref", "PLAN-1", "PLAN-2", "TEAM-1"], [ref, level, level, level]),
        "PQ": sheet(["Ref", "PLAN", "TEAM"], [ref, colour, colour]),
    }


def send(client: TestClient, sheets: dict[str, list[list[Any]]], filename: str = "results.xlsx"):
    """POST an instrument results workbook of `sheets`."""
    return upload(client, RESULTS, xlsx(sheets), filename)


def statuses(client: TestClient) -> dict[str, str | None]:
    return {row["ref"]: row["status"] for row in ok(client.get(PARTICIPANTS))}


def ids(client: TestClient) -> dict[str, str]:
    return {row["ref"]: row["participant_id"] for row in ok(client.get(PARTICIPANTS))}


def rows(client: TestClient, sql: str, values: tuple = ()) -> list[dict]:
    with transaction(client.app.state.database_url) as db:
        return [dict(row) for row in db.execute(sql, values).fetchall()]


def audit(client: TestClient, action: str) -> list[dict]:
    return rows(
        client,
        "SELECT actor, entity_id, detail FROM sys_audit_events WHERE action=? ORDER BY created_at",
        (action,),
    )
