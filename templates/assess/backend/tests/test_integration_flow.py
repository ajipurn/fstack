"""Integration, end to end (app/services/integration): the instruments, a level's weights, the
rating lookup, each status, the rating source and what the narratives make of it, the
library and roster guards, the export and the example."""

import io
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.cli import integration_example, narrative_example
from app.db.session import transaction
from app.services import prompts
from tests.conftest import FakeOpenAI, add_provider
from tests.integration_workbooks import (
    DEFAULT,
    IMPORTS,
    INSTRUMENTS,
    INT,
    LEVELS,
    LOOKUP,
    PARTICIPANTS,
    PQ,
    SIM,
    SOURCE,
    audit,
    configure,
    everything,
    ids,
    put_instruments,
    put_level,
    rows,
    send,
    sheet,
    statuses,
)
from tests.narrative_workbooks import (
    REVIEWER,
    ROSTER,
    ok,
    ratings_book,
    refused,
    upload,
    who,
    xlsx,
)
from tests.narrative_workbooks import library as library_sheets
from tests.test_narratives_generate import Writer, plan, queue, run_job

pytest_plugins = ("tests.narrative_fixtures",)

BACKEND = Path(__file__).resolve().parents[1]
LIBRARY = "/api/narratives/library"
ROSTER_IMPORT = "/api/narratives/participants/import"
RATINGS = "/api/narratives/ratings"
RATING_IMPORTS = "/api/narratives/ratings/imports"
FILL = f"{LOOKUP}/fill"
OBS = {
    "code": "OBS",
    "name": "Observation",
    "scope": "key_action",
    "kind": "colour",
    "required": False,
}

# P-1 has everything (final). P-2 has no PQ result for TEAM (optional: provisional). P-3's
# interview didn't assess PLAN-2 (required: pending).
THREE = {
    "SIM": sheet(
        ["Ref", "PLAN-1", "PLAN-2", "TEAM-1"],
        ["P-1", 0.6, 0.6, 0.6],
        ["P-2", 0.6, -0.2, 0.1],
        ["P-3", 0.6, 0.6, 0.6],
    ),
    "INT": sheet(
        ["Ref", "PLAN-1", "PLAN-2", "TEAM-1"],
        ["P-1", 5, 4, 5],
        ["P-2", 3, 2, 3],
        ["P-3", 5, "not assessed", 5],
    ),
    "PQ": sheet(
        ["Ref", "PLAN", "TEAM"],
        ["P-1", "green", "green"],
        ["P-2", "yellow", None],
        ["P-3", "green", "green"],
    ),
}


@pytest.fixture()
def ready(loaded: TestClient) -> TestClient:
    """The library and roster, SIM, INT and PQ, level Lead's default weights, the lookup."""
    configure(loaded)
    return loaded


def breakdown(client: TestClient, ref: str) -> dict[str, Any]:
    """GET /participants/<id>: the participant's key actions and competencies."""
    return ok(client.get(f"{PARTICIPANTS}/{ids(client)[ref]}"))


def key_actions(found: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {ka["code"]: ka for c in found["competencies"] for ka in c["key_actions"]}


def switch(client: TestClient, to: str) -> dict[str, Any]:
    return ok(client.put(SOURCE, json={"rating_source": to, "reviewer": REVIEWER}))


def published(client: TestClient) -> list[tuple]:
    found = rows(
        client,
        "SELECT p.ref, r.competency_code, r.rating, r.import_id FROM trans_competency_ratings r"
        " JOIN trans_participants p ON p.id = r.participant_id ORDER BY p.ref, r.competency_code",
    )
    return [tuple(row.values()) for row in found]


# ── instruments ──────────────────────────────────────────────────────────────


def test_instruments_are_saved_whole_and_checked(loaded: TestClient) -> None:
    assert ok(loaded.get(INSTRUMENTS)) == []
    saved = ok(put_instruments(loaded, {**SIM, "code": " sim "}, INT, PQ))
    assert [(i["code"], i["sort_order"], i["required"], i["results"]) for i in saved] == [
        ("SIM", 1, True, 0),
        ("INT", 2, True, 0),
        ("PQ", 3, False, 0),
    ]
    assert (saved[1]["level_min"], saved[1]["red_to"], saved[1]["green_from"]) == (1, 2, 4)
    assert saved[0]["updated_by"] == REVIEWER
    ok(put_instruments(loaded, SIM, INT, PQ))  # the same list: nothing to record
    [event] = audit(loaded, "integration.instruments_saved")
    assert event["entity_id"] == "instruments"
    assert json.loads(event["detail"]) == {
        "by": REVIEWER,
        "added": ["INT", "PQ", "SIM"],
        "removed": [],
        "changed": [],
    }

    level = {"code": "LVL", "name": "L", "scope": "key_action", "kind": "level", "required": True}
    detail = refused(
        put_instruments(
            loaded,
            {**SIM, "code": "S IM"},
            SIM,
            {**INT, "name": "Again"},
            INT,
            level,
            {**INT, "code": "BAD", "red_to": 4},
            {**SIM, "code": "SC", "level_min": 1},
        )
    )
    for expected in (
        "Instrument 1 (S IM): a code is letters, digits, dots, dashes or underscores, at most 40",
        "Instrument 4 (INT): the code is used twice",
        "Instrument 5 (LVL): a level instrument needs its range and colour levels",
        "Instrument 6 (BAD): the levels must run lowest ≤ red up to < green from ≤ highest",
        "Instrument 7 (SC): only a level instrument has a range",
    ):
        assert expected in detail
    assert refused(put_instruments(loaded, {**SIM, "scope": "team"}))
    assert refused(put_instruments(loaded, {**SIM, "name": "  "})) == (
        "String should have at least 1 character"
    )
    assert [i["code"] for i in ok(loaded.get(INSTRUMENTS))] == ["SIM", "INT", "PQ"]


def test_an_instrument_with_results_or_a_weight_stays(loaded: TestClient) -> None:
    ok(put_instruments(loaded, SIM, INT, PQ, OBS))
    team = {"SIM": 300, "INT": 300, "PQ": 200, "OBS": 200}
    ok(put_level(loaded, competencies={"TEAM": team}))
    ok(send(loaded, everything("P-1", level=4)))
    detail = refused(put_instruments(loaded, INT, PQ))
    assert "SIM has results: delete their imports before removing it" in detail
    assert "SIM has a weight in the default set of level Lead: set it to 0% first" in detail
    assert "OBS has a weight in TEAM's set of level Lead: set it to 0% first" in detail
    ok(put_level(loaded, competencies={"TEAM": {**team, "PQ": 400, "OBS": 0}}))
    ok(put_instruments(loaded, SIM, INT, PQ))  # OBS goes, with its 0 weight
    assert (
        rows(loaded, "SELECT 1 FROM master_integration_weights WHERE instrument_code='OBS'") == []
    )

    scored = {**INT, "kind": "score", **dict.fromkeys(("level_min", "level_max", "red_to"))}
    scored["green_from"] = None
    detail = refused(put_instruments(loaded, SIM, scored, {**PQ, "scope": "key_action"}))
    assert "INT has results: its scope and kind stay as they are while it does" in detail
    assert "PQ has results: its scope and kind stay as they are while it does" in detail
    narrower = {**INT, "level_max": 3, "green_from": 3}
    assert refused(put_instruments(loaded, SIM, narrower, PQ)) == (
        "INT has results from 4 to 4: its range must hold them."
    )

    # Where its colours change may move: every participant with results is recomputed.
    before = key_actions(breakdown(loaded, "P-1"))["PLAN-1"]
    assert (before["score"], before["colour"]) == (0.69, "green")
    ok(put_instruments(loaded, SIM, {**INT, "green_from": 5}, PQ))
    after = key_actions(breakdown(loaded, "P-1"))["PLAN-1"]
    assert (after["score"], after["colour"]) == (0.4275, "green")
    assert [c["colour"] for c in after["contributions"]] == [None, "yellow", "green"]
    last = audit(loaded, "integration.instruments_saved")[-1]
    assert json.loads(last["detail"])["changed"] == ["INT"]


def test_an_instrument_whose_results_have_no_value_can_change(ready: TestClient) -> None:
    ok(send(ready, {"INT": sheet(["Ref", "PLAN-1"], ["P-1", "not rated"])}))
    saved = ok(put_instruments(ready, SIM, {**INT, "name": "Structured interview"}, PQ))
    assert saved[1]["name"] == "Structured interview" and saved[1]["results"] == 1


# ── a level's weights ────────────────────────────────────────────────────────


def test_a_levels_weights_are_saved_whole_and_checked(loaded: TestClient) -> None:
    configure(loaded, weights=False)
    shown = ok(loaded.get(f"{LEVELS}/lead"))
    assert (shown["level"], shown["rule"], shown["revision"]) == ("Lead", "integration@1", 0)
    assert (shown["colour_value"], shown["neutral_band"], shown["default"]) == (0.75, 0.2, None)
    assert shown["competencies"] == {} and shown["key_actions"] == {}
    assert [(c["code"], [a["code"] for a in c["key_actions"]]) for c in shown["framework"]] == [
        ("PLAN", ["PLAN-1", "PLAN-2"]),
        ("TEAM", ["TEAM-1"]),
    ]
    assert [i["code"] for i in shown["instruments"]] == ["SIM", "INT", "PQ"]
    assert refused(loaded.get(f"{LEVELS}/Nobody"), 404) == "Level Nobody has no library."

    detail = refused(
        put_level(
            loaded,
            revision=0,
            colour_value=0.5,
            neutral_band=0.5,
            default={"SIM": 400, "INT": 350, "PQ": 240},
            competencies={"VISION": DEFAULT, "TEAM": {"SIM": 1200, "INT": -200}},
            key_actions={"PLAN-1": {"XYZ": 1000}, "VISION-1": DEFAULT},
        )
    )
    for expected in (
        "The default set: the weights add up to 99%, not 100%",
        "Level Lead has no competency VISION",
        "TEAM's set: a weight is from 0 to 100%",
        "PLAN-1's set: no instrument XYZ",
        "Level Lead has no key action VISION-1",
        "The neutral band is from 0 up to the colour value",
    ):
        assert expected in detail
    assert refused(put_level(loaded, revision=0, colour_value=1.5))

    custom = {
        "competencies": {"TEAM": {"SIM": 300, "INT": 300, "PQ": 400}},
        "key_actions": {"PLAN-2": {"SIM": 0, "INT": 600, "PQ": 400}},
    }
    saved = ok(put_level(loaded, revision=0, **custom))
    assert (saved["revision"], saved["updated_by"], saved["default"]) == (1, REVIEWER, DEFAULT)
    assert (saved["competencies"], saved["key_actions"]) == (
        custom["competencies"],
        custom["key_actions"],
    )
    stale = refused(put_level(loaded, revision=0), 409)
    assert stale == (
        "Someone saved level Lead's weights since you loaded them (by Rey Viewer): reload to"
        " see their change."
    )
    [event] = audit(loaded, "integration.weights_saved")
    assert event["entity_id"] == "integration_level:Lead"
    found = json.loads(event["detail"])
    assert (found["by"], found["revision"]) == (REVIEWER, 1)
    assert found["default"] == {"from": None, "to": DEFAULT} and "colour_value" not in found

    # A key action uses its own set, else its competency's, else the default; SIM at 0
    # doesn't assess PLAN-2, so its missing result keeps nobody waiting.
    sheets = everything("P-1")
    sheets["SIM"] = sheet(["Ref", "PLAN-1", "TEAM-1"], ["P-1", 0.6, 0.6])
    ok(send(loaded, sheets))
    found = key_actions(breakdown(loaded, "P-1"))
    assert {code: ka["weights_from"] for code, ka in found.items()} == {
        "PLAN-1": "default",
        "PLAN-2": "key_action",
        "TEAM-1": "competency",
    }
    assert [c["instrument"] for c in found["PLAN-2"]["contributions"]] == ["INT", "PQ"]
    assert found["PLAN-2"]["status"] == "final" and found["PLAN-2"]["score"] == 0.75
    # A save without the custom sets removes them.
    ok(put_level(loaded))
    assert key_actions(breakdown(loaded, "P-1"))["PLAN-2"]["status"] == "pending"


# ── the rating lookup ────────────────────────────────────────────────────────


def test_the_lookup_is_filled_saved_and_holds_its_rating_levels(api: TestClient) -> None:
    ok(upload(api, LIBRARY, xlsx(library_sheets(ratings=False))))
    assert refused(api.post(FILL, json={"reviewer": REVIEWER})) == (
        "Set the rating levels first: the lookup holds their scores."
    )
    ok(upload(api, LIBRARY, xlsx(library_sheets())))
    assert ok(api.get(LOOKUP)) == {"rows": [], "counts": [1, 2], "scores": [1, 2, 3]}
    filled = ok(api.post(FILL, json={"reviewer": REVIEWER}))

    def table(found: dict) -> dict[tuple, int]:
        return {
            (r["key_action_count"], r["red"], r["yellow"], r["green"]): r["rating"]
            for r in found["rows"]
        }

    assert table(filled) == {
        (1, 1, 0, 0): 1,
        (1, 0, 1, 0): 2,
        (1, 0, 0, 1): 3,
        (2, 2, 0, 0): 1,
        (2, 1, 1, 0): 2,
        (2, 1, 0, 1): 2,
        (2, 0, 2, 0): 2,
        (2, 0, 1, 1): 3,
        (2, 0, 0, 2): 3,
    }
    assert filled["rows"][0]["updated_by"] == REVIEWER
    ok(api.post(FILL, json={"reviewer": REVIEWER}))  # nothing to add
    [event] = audit(api, "integration.lookup_saved")
    assert json.loads(event["detail"]) == {"by": REVIEWER, "rows": 9, "changed": 9}

    edited = [{**row, "rating": 2} if row["green"] == 2 else row for row in filled["rows"]]
    body = {
        "rows": [
            {k: r[k] for k in ("key_action_count", "red", "yellow", "green", "rating")}
            for r in edited
        ],
        "reviewer": REVIEWER,
    }
    assert table(ok(api.put(LOOKUP, json=body)))[(2, 0, 0, 2)] == 2
    assert table(ok(api.post(FILL, json={"reviewer": REVIEWER})))[(2, 0, 0, 2)] == 2
    found = ok(api.post(FILL, json={"overwrite": True, "reviewer": REVIEWER}))
    assert table(found)[(2, 0, 0, 2)] == 3
    found = ok(api.post(FILL, json={"counts": [3], "reviewer": REVIEWER}))
    assert len(found["rows"]) == 19 and table(found)[(3, 1, 1, 1)] == 2
    assert refused(api.post(FILL, json={"counts": [21], "reviewer": REVIEWER})) == (
        "From 1 to 20 key actions, not 21."
    )

    wrong = [
        {"key_action_count": 2, "red": 1, "yellow": 0, "green": 0, "rating": 1},
        {"key_action_count": 1, "red": 1, "yellow": 0, "green": 0, "rating": 7},
        {"key_action_count": 1, "red": 1, "yellow": 0, "green": 0, "rating": 1},
    ]
    detail = refused(api.put(LOOKUP, json={"rows": wrong, "reviewer": REVIEWER}))
    for expected in (
        "2 key actions, 1 red, 0 yellow, 0 green: the colours add up to the key actions",
        "1 key actions, 1 red, 0 yellow, 0 green: 7 isn't a rating level (1, 2, 3)",
        "1 key actions, 1 red, 0 yellow, 0 green: twice",
    ):
        assert expected in detail

    # The rating levels keep every score the lookup holds.
    kept = [
        {k: level[k] for k in ("score", "label", "interpretation", "band_start", "band_end")}
        for level in ok(api.get("/api/narratives/rating-levels"))
        if level["score"] != 3
    ]
    detail = refused(
        api.put("/api/narratives/rating-levels", json={"levels": kept, "reviewer": REVIEWER})
    )
    assert "The rating lookup uses the score 3: keep a level for it, or change the lookup" in detail


# ── statuses ─────────────────────────────────────────────────────────────────


def test_each_status_from_final_to_no_lookup(loaded: TestClient) -> None:
    configure(loaded, weights=False)
    ok(send(loaded, everything("P-1")))
    found = breakdown(loaded, "P-1")
    assert (found["status"], found["reasons"]) == ("pending", ["The level has no default weights."])
    ok(put_level(loaded))  # the level's weights: recomputed

    report = ok(send(loaded, THREE))
    assert report["status"] == {"final": 1, "provisional": 1, "pending": 1}
    listed = {row["ref"]: row for row in ok(loaded.get(PARTICIPANTS, params={"level": "lead"}))}
    assert {ref: (row["status"], row["key_actions"]) for ref, row in listed.items()} == {
        "P-1": ("final", {"final": 3}),
        "P-2": ("provisional", {"final": 2, "provisional": 1}),
        "P-3": ("pending", {"final": 2, "pending": 1}),
    }
    assert listed["P-3"]["reasons"] == ["Waiting for INT on PLAN-2 (not assessed)."]
    assert listed["P-2"]["instruments"] == ["INT", "PQ", "SIM"]

    found = breakdown(loaded, "P-2")
    assert (found["status"], found["rating_source"], found["rule"]) == (
        "provisional",
        "import",
        "integration@1",
    )
    planning, team = found["competencies"]
    assert (planning["status"], planning["red"], planning["green"], planning["rating"]) == (
        "final",
        1,
        1,
        2,
    )
    assert (team["status"], team["yellow"], team["rating"], team["rating_label"]) == (
        "provisional",
        1,
        2,
        "Middle",
    )
    [team_1] = team["key_actions"]
    assert (team_1["status"], team_1["score"], team_1["colour"], team_1["left_out"]) == (
        "provisional",
        0.053333333333,
        "yellow",
        ["PQ"],
    )
    assert [
        (c["instrument"], c["value"], c["colour"], c["points"], c["used"], c["reason"])
        for c in team_1["contributions"]
    ] == [
        ("SIM", 0.1, None, 0.1, 0.533333333333, None),
        ("INT", 3.0, "yellow", 0.0, 0.466666666667, None),
        ("PQ", None, None, None, None, "missing"),
    ]
    pending = breakdown(loaded, "P-3")["competencies"][0]
    assert (pending["status"], pending["rating"], pending["reason"]) == (
        "pending",
        None,
        "Waiting for PLAN-2.",
    )
    assert key_actions(breakdown(loaded, "P-3"))["PLAN-2"]["waiting"] == ["INT"]

    # A combination the lookup lacks leaves the competency without a rating.
    held = ok(loaded.get(LOOKUP))["rows"]
    body = [
        {k: r[k] for k in ("key_action_count", "red", "yellow", "green", "rating")}
        for r in held
        if (r["key_action_count"], r["green"]) != (2, 2)
    ]
    ok(loaded.put(LOOKUP, json={"rows": body, "reviewer": REVIEWER}))
    found = breakdown(loaded, "P-1")
    message = "The rating lookup has no rating for 2 key actions with 0 red, 0 yellow and 2 green."
    assert (found["status"], found["reasons"]) == ("pending", [message])
    assert (found["competencies"][0]["status"], found["competencies"][0]["reason"]) == (
        "no_lookup",
        message,
    )
    ok(loaded.post(FILL, json={"reviewer": REVIEWER}))
    assert statuses(loaded)["P-1"] == "final"


# ── the rating source ────────────────────────────────────────────────────────


def test_the_rating_source_switches_both_ways(ready: TestClient) -> None:
    imported = ok(
        upload(
            ready,
            RATINGS,
            ratings_book(
                ["P-1", None, None, 3, None, 2, "+", None, "/", "-"], ["P-2", None, None, 2]
            ),
        )
    )["import"]
    sheets = everything("P-1")
    sheets["SIM"] = sheet(
        ["Ref", "PLAN-1", "PLAN-2", "TEAM-1"], ["P-1", 0.6, 0.6, 0.6], ["P-3", 0.6, 0.6, None]
    )
    sheets["INT"] = sheet(["Ref", "PLAN-1", "PLAN-2", "TEAM-1"], ["P-1", 5, 5, 5], ["P-3", 5, 5, 5])
    ok(send(ready, sheets))
    assert ok(ready.get(SOURCE)) == {
        "rating_source": "import",
        "sources": ["import", "integration"],
        "imported_participants": 2,
        "published_participants": 0,
        "computed": {"final": 1, "pending": 1},
    }
    assert {row[3] for row in published(ready)} == {imported["id"]}  # computed, not published
    revisions = {
        row["ref"]: row["revision"] for row in ok(ready.get("/api/narratives/participants"))
    }

    found = switch(ready, "integration")
    assert (found["rating_source"], found["imported_participants"]) == ("integration", 0)
    assert found["published_participants"] == 2
    # P-2 had no instrument results: their imported ratings went, and none came.
    assert published(ready) == [
        ("P-1", "PLAN", 3, "integration"),
        ("P-1", "TEAM", 3, "integration"),
        ("P-3", "PLAN", 3, "integration"),
    ]
    marks = rows(
        ready,
        "SELECT p.ref, m.key_action_code, m.mark, m.score FROM trans_key_action_marks m"
        " JOIN trans_participants p ON p.id = m.participant_id ORDER BY p.ref, m.key_action_code",
    )
    assert [tuple(m.values()) for m in marks] == [
        ("P-1", "PLAN-1", "+", 0.69),
        ("P-1", "PLAN-2", "+", 0.69),
        ("P-1", "TEAM-1", "+", 0.69),
        ("P-3", "PLAN-1", "+", 0.67),
        ("P-3", "PLAN-2", "+", 0.67),
    ]
    people = {row["ref"]: row for row in ok(ready.get("/api/narratives/participants"))}
    assert people["P-1"]["ratings_import"]["id"] == "integration"
    assert people["P-1"]["ratings_import"]["source_file"] == "Integration"
    assert people["P-2"]["ratings_import"] is None and people["P-2"]["input_digest"] is None
    assert all(people[ref]["revision"] == revisions[ref] + 1 for ref in ("P-1", "P-2", "P-3"))
    assert [(i["id"], i["participants"]) for i in ok(ready.get(RATING_IMPORTS))] == [
        (imported["id"], 0)  # still listed, holding no one; integration's row isn't listed
    ]
    detail = refused(upload(ready, RATINGS, ratings_book(["P-2", None, None, 2])), 409)
    assert detail.startswith("Ratings come from integrating instrument results")
    gone = ready.delete(f"{RATING_IMPORTS}/integration", headers=who())
    assert refused(gone, 409).startswith("Integration holds these ratings")
    assert switch(ready, "integration")["published_participants"] == 2  # unchanged

    # New results are published as they are computed.
    ok(send(ready, {"SIM": sheet(["Ref", "PLAN-1", "PLAN-2", "TEAM-1"], ["P-3", 0.6, 0.6, 0.6])}))
    assert ("P-3", "TEAM", 3, "integration") in published(ready)

    found = switch(ready, "import")
    assert (found["rating_source"], found["published_participants"]) == ("import", 0)
    assert published(ready) == [] and rows(ready, "SELECT 1 FROM trans_key_action_marks") == []
    assert rows(ready, "SELECT id FROM trans_rating_imports WHERE id='integration'") == []
    assert statuses(ready) == {"P-1": "final", "P-2": None, "P-3": "provisional"}  # still computed
    ok(upload(ready, RATINGS, ratings_book(["P-2", None, None, 2])))
    events = audit(ready, "integration.source_switched")
    assert [e["entity_id"] for e in events] == ["setting:rating_source"] * 2
    assert [json.loads(e["detail"]) for e in events] == [
        {
            "by": REVIEWER,
            "rating_source": {"from": "import", "to": "integration"},
            "participants": 2,
        },
        {
            "by": REVIEWER,
            "rating_source": {"from": "integration", "to": "import"},
            "participants": 2,
        },
    ]


def test_the_narratives_wait_for_integration_and_flag_provisional(ready: TestClient) -> None:
    ok(send(ready, THREE))
    added = ok(
        ready.post(
            "/api/narratives/participants",
            json={"ref": "P-4", "name": "Di Four", "level": "Lead", "reviewer": REVIEWER},
        )
    )
    switch(ready, "integration")
    people = ids(ready)

    def view(pid: str) -> dict[str, Any]:
        return ok(ready.get(f"/api/narratives/participants/{pid}/narrative"))

    waiting = view(people["P-3"])
    assert waiting["skip"] == (
        "Waiting for instrument results: Waiting for INT on PLAN-2 (not assessed)."
    )
    assert waiting["calls"] == 0
    assert view(added["id"])["skip"] == "They have no instrument results yet."
    assert "provisional" in view(people["P-2"])["issues"]
    final = view(people["P-1"])
    assert final["skip"] is None and "provisional" not in final["issues"]
    board = ok(ready.get("/api/narratives/summaries", params={"level": "Lead"}))
    assert board[people["P-3"]]["skip"] == waiting["skip"]

    switch(ready, "import")  # ratings workbooks again: integration no longer decides
    assert view(people["P-3"])["skip"] == "None of their competencies is rated yet."


@pytest.fixture()
def written(api: TestClient, fake_openai: FakeOpenAI) -> dict[str, Any]:
    """The integration example loaded and P-001's and P-004's narratives written."""
    integration_example.main()
    url = api.app.state.database_url
    with transaction(url) as db:
        prompts.sync_files(db, BACKEND / "prompts")
    people = {row["ref"]: row["id"] for row in ok(api.get("/api/narratives/participants"))}
    found = {
        "api": api,
        "url": url,
        "ids": people,
        "provider": add_provider(api),
        "writer": Writer(fake_openai),
        "fake": fake_openai,
    }
    ok(queue(found, "P-001", "P-004"))
    run_job(found)
    return found


def test_a_weight_that_changes_a_score_makes_a_narrative_stale(written: dict[str, Any]) -> None:
    api = written["api"]
    first, provisional = plan(written, "P-001"), plan(written, "P-004")
    assert not first["narratives"]["latest"]["stale"]
    assert "provisional" in provisional["narratives"]["latest"]["inputs"]["issues"]
    assert "provisional" not in first["narratives"]["latest"]["inputs"]["issues"]
    level = "Operations Lead"
    current = ok(api.get(f"{LEVELS}/{level}"))
    digests = rows(api, "SELECT params_digest FROM trans_integration_participants")

    # SOLVE-2's set changes no score these two have: the parameters' digest changes, the
    # narratives' inputs don't.
    sets = {
        "competencies": current["competencies"],
        "key_actions": {"SOLVE-2": {"SIM": 0, "INT": 500, "PQ": 500}},
    }
    ok(put_level(api, level, default=current["default"], **sets))
    assert rows(api, "SELECT params_digest FROM trans_integration_participants") != digests
    assert not plan(written, "P-001")["narratives"]["latest"]["stale"]
    assert not plan(written, "P-004")["narratives"]["latest"]["stale"]

    ok(put_level(api, level, default={"SIM": 500, "INT": 250, "PQ": 250}, **sets))
    latest = plan(written, "P-001")["narratives"]["latest"]
    assert latest["stale"] and latest["inputs_changed"]


# ── what the library and the roster keep ─────────────────────────────────────


def test_the_library_keeps_codes_with_results_and_drops_their_weights(ready: TestClient) -> None:
    ok(put_level(ready, key_actions={"PLAN-2": {"SIM": 0, "INT": 600, "PQ": 400}}))
    first = ok(send(ready, everything("P-1")))
    dropped = library_sheets()
    dropped["Key actions"] = [row for row in dropped["Key actions"] if row[1] != "PLAN-2"]
    detail = refused(upload(ready, LIBRARY, xlsx(dropped)))
    assert (
        "Lead PLAN-2: participants have instrument results for it, so the workbook can't drop it"
        in detail
    )

    ok(ready.delete(f"{IMPORTS}/{first['import']['id']}", headers=who()))
    without = {
        "SIM": sheet(["Ref", "PLAN-1", "TEAM-1"], ["P-1", 0.6, 0.6]),
        "INT": sheet(["Ref", "PLAN-1", "TEAM-1"], ["P-1", 5, 5]),
        "PQ": sheet(["Ref", "PLAN", "TEAM"], ["P-1", "green", "green"]),
    }
    ok(send(ready, without))
    assert statuses(ready)["P-1"] == "pending"  # PLAN-2 has no INT result yet
    ok(upload(ready, LIBRARY, xlsx(dropped)))
    assert ok(ready.get(f"{LEVELS}/Lead"))["key_actions"] == {}  # its set went with it
    found = breakdown(ready, "P-1")
    assert found["status"] == "final"  # recomputed: PLAN has one key action now
    assert [ka["code"] for ka in found["competencies"][0]["key_actions"]] == ["PLAN-1"]


def test_a_participant_with_results_keeps_their_level(api: TestClient) -> None:
    ok(upload(api, LIBRARY, xlsx(library_sheets(senior=True))))
    ok(upload(api, ROSTER_IMPORT, xlsx(ROSTER)))
    configure(api, weights=False)
    ok(send(api, {"SIM": sheet(["Ref", "PLAN-1"], ["P-1", 0.5])}))
    moved = {
        "Participants": [["Ref", "Email", "Name", "Level"], ["P-1", None, "Ada One", "Senior"]]
    }
    assert (
        "P-1 has ratings or instrument results for level Lead: delete those imports before"
        " moving them to Senior" in refused(upload(api, ROSTER_IMPORT, xlsx(moved)))
    )


# ── export ───────────────────────────────────────────────────────────────────


def test_the_export_round_trips_as_strings(ready: TestClient) -> None:
    formula = '=HYPERLINK("http://example.com","x")'
    ok(
        ready.post(
            "/api/narratives/participants",
            json={
                "ref": formula,
                "email": "formula@example.com",
                "name": "=1+1",
                "level": "Lead",
                "reviewer": REVIEWER,
            },
        )
    )
    ok(send(ready, THREE))
    ok(send(ready, {"PQ": sheet(["Email", "PLAN"], ["formula@example.com", "red"])}))
    response = ready.post("/api/integration/export", json={})
    assert response.status_code == 200 and response.headers["content-type"].startswith(
        "application/vnd.openxmlformats"
    )
    assert response.headers["content-disposition"] == 'attachment; filename="integration.xlsx"'
    book = load_workbook(io.BytesIO(response.content))
    assert book.sheetnames == ["Key actions", "Competencies", "Parameters"]
    for title in book.sheetnames:
        for row in book[title].iter_rows():
            for cell in row:
                assert cell.data_type == "s", (title, cell.coordinate)
    values = {
        title: [[cell.value for cell in row] for row in book[title].iter_rows()]
        for title in book.sheetnames
    }
    header, *found = values["Key actions"]
    assert header == [
        "Ref", "Name", "Level", "Competency", "Key action", "Status", "Score", "Colour", "Mark",
        "Weights from", "SIM result", "SIM points", "SIM share", "INT result", "INT points",
        "INT share", "PQ result", "PQ points", "PQ share", "Waiting for",
    ]  # fmt: skip
    by_key = {(row[0], row[4]): row for row in found}
    assert by_key[("P-1", "PLAN-1")] == [
        "P-1", "Ada One", "Lead", "PLAN", "PLAN-1", "final", "0.6900", "green", "+", "default",
        "0.6000", "0.6000", "40.0%", "5", "0.7500", "35.0%", "green", "0.7500", "25.0%", "",
    ]  # fmt: skip
    assert by_key[("P-3", "PLAN-2")][5:11] == ["pending", "", "", "", "default", "0.6000"]
    assert by_key[("P-3", "PLAN-2")][13:] == ["not assessed", "", "", "green", "0.7500", "", "INT"]
    assert by_key[(formula, "PLAN-1")][:2] == [formula, "=1+1"]  # text, never a formula
    assert ("P-2", "PLAN-1") in by_key
    competencies = {(row[0], row[3]): row for row in values["Competencies"][1:]}
    assert competencies[("P-1", "PLAN")] == [
        "P-1", "Ada One", "Lead", "PLAN", "final", "0", "0", "2", "3", "High", "",
    ]  # fmt: skip
    assert competencies[("P-3", "PLAN")][4:] == [
        "pending", "0", "0", "1", "", "", "Waiting for PLAN-2.",
    ]  # fmt: skip
    assert values["Parameters"] == [
        ["Level", "Rule", "Colour value", "Neutral band", "Revision", "Default set"],
        ["Lead", "integration@1", "0.75", "0.2", "1", "INT 35%, PQ 25%, SIM 40%"],
    ]
    one = ready.post(
        "/api/integration/export", json={"level": "lead", "participant_ids": [ids(ready)["P-1"]]}
    )
    sheet_ = load_workbook(io.BytesIO(one.content))["Key actions"]
    assert {row[0] for row in sheet_.iter_rows(min_row=2, values_only=True)} == {"P-1"}


# ── the example ──────────────────────────────────────────────────────────────

ACTIONS = (
    "integration.instruments_saved",
    "integration.weights_saved",
    "integration.lookup_saved",
    "integration.results_imported",
    "integration.source_switched",
)


def test_the_example_loads_once(api: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    integration_example.main()
    out = capsys.readouterr().out
    assert "narrative example" in out and "ratings: 6 participants, 46 key action marks" in out
    for line in (
        "instruments: added SIM, INT, PQ",
        "weights: Operations Lead, 3 sets saved (revision 1)",
        "rating lookup: 164 combinations of 1 to 8 key actions added",
        "instrument results: 6 participants, 105 results and 2 without a value",
        "rating source: switched to integration, which now holds 6 participants' ratings and marks",
        "P-001: final",
        "P-003: final",
        "P-004: provisional",
        "P-005: pending — Waiting for INT on TEAM-2 (not rated).",
        "P-006: pending — Waiting for SIM on SOLVE-1 (flagged).",
    ):
        assert line in out
    ratings = {}
    for ref, code, rating, _ in published(api):
        ratings.setdefault(ref, {})[code] = rating
    assert ratings == {
        "P-001": {"PLAN": 5, "TEAM": 4, "SOLVE": 1},
        "P-002": {"PLAN": 2, "TEAM": 5, "SOLVE": 4},
        "P-003": {"PLAN": 4, "TEAM": 2, "SOLVE": 5},
        "P-004": {"PLAN": 5, "TEAM": 1, "SOLVE": 3},
        "P-005": {"PLAN": 4, "SOLVE": 5},
        "P-006": {"PLAN": 2, "TEAM": 4},
    }
    assert rows(api, "SELECT note FROM trans_instrument_results WHERE reason='flagged'") == [
        {"note": "The recording stopped partway through the exercise."}
    ]
    counts = {action: len(audit(api, action)) for action in ACTIONS}
    assert set(counts.values()) == {1}
    computed = (
        "SELECT participant_id, inputs_digest, computed_at FROM trans_integration_participants"
    )
    stamped = rows(api, f"{computed} ORDER BY participant_id")
    people = ok(api.get("/api/narratives/participants"))

    integration_example.main()
    out = capsys.readouterr().out
    assert "narrative example" not in out
    for line in (
        "instruments: SIM, INT, PQ unchanged",
        "weights: Operations Lead unchanged (revision 1)",
        "rating lookup: unchanged (164 combinations)",
        "instrument results: 6 example participants have theirs already",
        "rating source: integration already",
        "P-002: final",
    ):
        assert line in out
    assert {action: len(audit(api, action)) for action in ACTIONS} == counts
    assert rows(api, f"{computed} ORDER BY participant_id") == stamped
    assert ok(api.get("/api/narratives/participants")) == people

    narrative_example.main()  # the ratings workbook would be refused now: it says so instead
    out = capsys.readouterr().out
    assert "ratings: integration computes them (the rating source), so none are imported" in out
    assert len(ok(api.get(RATING_IMPORTS))) == 1
