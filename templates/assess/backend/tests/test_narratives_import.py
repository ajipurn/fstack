"""Report narratives, imports (app/services/narratives): the library and rating levels,
participants, their ratings, the upload guards and the samples."""

import io
import json
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from app.cli import narrative_example, narrative_library
from app.db.session import transaction
from app.services.narratives import library, workbook
from app.services.narratives.workbook import MAX_FILE_BYTES, XLSX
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
from tests.narrative_workbooks import (
    library as library_sheets,
)

pytest_plugins = ("tests.narrative_fixtures",)

LIBRARY = "/api/narratives/library"
LEVELS = "/api/narratives/rating-levels"
PARTICIPANTS = "/api/narratives/participants"
ROSTER_IMPORT = "/api/narratives/participants/import"
RATINGS = "/api/narratives/ratings"
IMPORTS = "/api/narratives/ratings/imports"


def audit(client: TestClient, action: str) -> list[dict]:
    with transaction(client.app.state.database_url) as db:
        return [
            dict(row)
            for row in db.execute(
                "SELECT actor, entity_id, detail FROM sys_audit_events WHERE action=?"
                " ORDER BY created_at",
                (action,),
            ).fetchall()
        ]


def rows(client: TestClient, sql: str, values: tuple = ()) -> list[dict]:
    with transaction(client.app.state.database_url) as db:
        return [dict(row) for row in db.execute(sql, values).fetchall()]


def by_ref(client: TestClient) -> dict[str, dict]:
    return {row["ref"]: row for row in ok(client.get(PARTICIPANTS))}


# ── library ──────────────────────────────────────────────────────────────────


def test_a_dry_run_reports_the_library_and_writes_nothing(api: TestClient) -> None:
    report = ok(upload(api, LIBRARY, xlsx(library_sheets()), "lib.xlsx", dry_run=True))
    assert report["dry_run"] is True and report["source_file"] == "lib.xlsx"
    [level] = report["levels"]
    assert level["level"] == "Lead" and level["new"] is True
    assert [(c["code"], c["status"], c["items"]) for c in level["competencies"]] == [
        ("PLAN", "added", {"strengths": 2, "development": 2, "advice": 2}),
        ("TEAM", "added", {"strengths": 2, "development": 2, "advice": 2}),
    ]
    assert level["key_actions"] == {
        "count": 3,
        "added": ["PLAN-1", "PLAN-2", "TEAM-1"],
        "changed": [],
        "without_activity": ["PLAN-2"],
    }
    assert report["rating_levels"] == {"count": 3, "changed": True}
    assert ok(api.get(LIBRARY)) == {"levels": [], "rating_levels": []}
    assert audit(api, "narrative.library_imported") == []


def test_the_library_imports_and_shows_per_level(api: TestClient) -> None:
    ok(upload(api, LIBRARY, xlsx(library_sheets()), "lib.xlsx"))
    shown = ok(api.get(LIBRARY))
    [level] = shown["levels"]
    assert (level["level"], level["source_file"], level["imported_by"]) == (
        "Lead",
        "lib.xlsx",
        REVIEWER,
    )
    assert level["counts"] == {"competencies": 2, "key_actions": 3, "items": 12}
    assert level["without_activity"] == ["PLAN-2"]
    plan = level["competencies"][0]
    assert (plan["code"], plan["name"], plan["definition"]) == (
        "PLAN",
        "Planning",
        "Plans the work.",
    )
    assert plan["lists"]["development"] == [
        {"item_no": 1, "text": "PLAN development item 1."},
        {"item_no": 2, "text": "PLAN development item 2."},
    ]
    assert plan["key_actions"] == [
        {"code": "PLAN-1", "name": "Sets priorities", "activity": "setting priorities"},
        {"code": "PLAN-2", "name": "Tracks progress", "activity": None},
    ]
    assert plan["digest"] == library.library_digest(
        {name: [f"PLAN {name} item {n}." for n in (1, 2)] for name in library.LISTS}
    )
    assert [r["label"] for r in shown["rating_levels"]] == ["Low", "Middle", "High"]
    assert ok(api.get(LIBRARY, params={"level": "senior"}))["levels"] == []
    [event] = audit(api, "narrative.library_imported")
    assert (event["actor"], event["entity_id"]) == ("dashboard", "narrative_library:Lead")
    assert REVIEWER in event["detail"] and plan["digest"] in event["detail"]
    assert len(audit(api, "narrative.rating_levels_updated")) == 1

    again = ok(upload(api, LIBRARY, xlsx(library_sheets()), "lib.xlsx"))
    assert {c["status"] for c in again["levels"][0]["competencies"]} == {"unchanged"}
    assert not any(c["items_changed"] for c in again["levels"][0]["competencies"])
    assert again["rating_levels"] == {"count": 3, "changed": False}
    assert len(audit(api, "narrative.rating_levels_updated")) == 1


def test_a_reimport_reports_changes_and_keeps_what_participants_are_rated_on(
    loaded: TestClient,
) -> None:
    ok(upload(loaded, RATINGS, ratings_book(["P-3", None, None, 2, None, None, "+"])))
    changed = library_sheets()
    changed["Items"][1][4] = "A better first strengths item."  # PLAN strengths 1
    changed["Key actions"][2][4] = "tracking progress"  # PLAN-2's activity
    report = ok(upload(loaded, LIBRARY, xlsx(changed)))["levels"][0]
    plan, team = report["competencies"]
    assert (plan["status"], plan["items_changed"]) == ("changed", True)
    assert (team["status"], team["items_changed"]) == ("unchanged", False)
    assert report["key_actions"]["changed"] == ["PLAN-2"]
    assert report["key_actions"]["without_activity"] == []

    # Dropping what P-3 has a rating or a mark for is refused; the rest may go.
    no_plan_1 = library_sheets()
    del no_plan_1["Key actions"][1]
    detail = refused(upload(loaded, LIBRARY, xlsx(no_plan_1)))
    assert "Lead PLAN-1: participants have marks for it" in detail
    no_team = library_sheets()
    no_team["Competencies"] = no_team["Competencies"][:2]
    no_team["Key actions"] = no_team["Key actions"][:3]
    no_team["Items"] = [row for row in no_team["Items"] if row[1] != "TEAM"]
    report = ok(upload(loaded, LIBRARY, xlsx(no_team)))["levels"][0]
    assert report["removed"] == {"competencies": ["TEAM"], "key_actions": ["TEAM-1"]}
    with transaction(loaded.app.state.database_url) as db:
        catalog = library.catalog(db)
    assert catalog.competencies == {"Lead": ("PLAN",)}
    assert catalog.key_actions == {"Lead": ("PLAN-1", "PLAN-2")}
    plan_only = [c["code"] for c in ok(loaded.get(LIBRARY))["levels"][0]["competencies"]]
    assert plan_only == ["PLAN"]
    no_plan = {
        title: [row for row in found if "PLAN" not in row]
        for title, found in library_sheets().items()
    }
    detail = refused(upload(loaded, LIBRARY, xlsx(no_plan)))
    assert "Lead PLAN: participants have ratings for it" in detail
    assert "Lead PLAN-1: participants have marks for it" in detail


def mutate(change):
    sheets = library_sheets()
    change(sheets)
    return sheets


@pytest.mark.parametrize(
    ("sheets", "expected"),
    [
        (
            mutate(lambda s: s["Items"][2].__setitem__(3, 3)),
            "Items: Lead PLAN strengths is numbered 1, 3: number it 1 to 2 without gaps",
        ),
        (
            mutate(lambda s: s["Competencies"].append(["lead", "plan", "Again", None])),
            "Competencies row 4: Lead PLAN is on Competencies row 2 already",
        ),
        (
            mutate(lambda s: s.__setitem__("Items", [r for r in s["Items"] if r[2] != "advice"])),
            "Items: Lead PLAN has no advice items",
        ),
        (
            mutate(lambda s: s["Key actions"].append(["Lead", "X-1", "NOPE", "Extra", None])),
            "Key actions row 5: Lead has no competency NOPE",
        ),
        (
            mutate(lambda s: s["Key actions"].append(["Lead", "PLAN", "PLAN", "Clash", None])),
            "Key actions row 5: PLAN is a competency's code in Lead",
        ),
        (
            mutate(lambda s: s["Items"].append(["Lead", "PLAN", "strength", 3, "Extra."])),
            "Items row 14: the list must be strengths, development or advice",
        ),
        (
            mutate(lambda s: s["Items"].append(["Lead", "TEAM", "advice", 3, None])),
            "Items row 14: the text must be 1 to 4,000 characters",
        ),
        (
            mutate(
                lambda s: s["Key actions"].__setitem__(
                    3, s["Key actions"][3][:1] + ["T-1", "PLAN", "N"]
                )
            ),
            "Key actions: Lead TEAM has none",
        ),
        (
            mutate(lambda s: s["Rating levels"].append([4, "Top", None, 2.9, 4])),
            "Rating levels row 5: its band overlaps the band of Rating levels row 4",
        ),
        (
            mutate(lambda s: s["Competencies"].append(["Lead", "BAD CODE", "Name", None])),
            "Competencies row 4: the competency code must be 1 to 40 letters",
        ),
        (mutate(lambda s: s.pop("Items")), "needs the sheets Competencies, Key actions, Items"),
        (
            mutate(lambda s: s["Competencies"][0].append("Code")),
            "Competencies has two Code columns (B and E): keep one.",
        ),
        (
            mutate(lambda s: s.__setitem__("Competencies", [["Code", "Name"]])),
            "Competencies needs a header row (in its first 10 rows) with Level, Code, Name.",
        ),
    ],
)
def test_a_wrong_library_is_refused_naming_the_rows(
    api: TestClient, sheets: dict, expected: str
) -> None:
    assert expected in refused(upload(api, LIBRARY, xlsx(sheets)))
    assert ok(api.get(LIBRARY))["levels"] == []


def test_the_cli_imports_the_library_or_only_checks_it(
    database: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "library.xlsx"
    path.write_bytes(xlsx(library_sheets()))
    narrative_library.main([str(path), "--dry-run"])
    out = capsys.readouterr().out
    assert "Lead: 2 competencies (added PLAN, TEAM)" in out
    assert "without an activity phrase: PLAN-2" in out and "Dry run: nothing was written." in out
    with transaction(database) as db:
        assert library.catalog(db).competencies == {}

    narrative_library.main([str(path)])
    assert "Dry run" not in capsys.readouterr().out
    with transaction(database) as db:
        assert library.catalog(db).competencies == {"Lead": ("PLAN", "TEAM")}
        [event] = db.execute(
            "SELECT actor FROM sys_audit_events WHERE action='narrative.library_imported'"
        ).fetchall()
        assert event["actor"] == "cli"

    broken = library_sheets()
    del broken["Key actions"]
    path.write_bytes(xlsx(broken))
    with pytest.raises(SystemExit, match="library.xlsx: The library workbook needs the sheets"):
        narrative_library.main([str(path)])


# ── rating levels ────────────────────────────────────────────────────────────

LEVEL_ROWS = [
    {"score": 1, "label": "Low", "interpretation": "Rarely.", "band_start": 1, "band_end": 2},
    {"score": 2, "label": "High", "interpretation": "Often.", "band_start": 2, "band_end": 3},
]


def test_rating_levels_are_edited_whole_and_checked(loaded: TestClient) -> None:
    def put(levels):
        return loaded.put(LEVELS, json={"levels": levels, "reviewer": REVIEWER})

    overlap = [LEVEL_ROWS[0], {**LEVEL_ROWS[1], "band_start": 1.5}]
    assert "level 2: its band overlaps the band of level 1" in refused(put(overlap))
    twice = [LEVEL_ROWS[0], {**LEVEL_ROWS[1], "score": 1, "label": "low"}]
    detail = refused(put(twice))
    assert "score 1 is on level 1 too" in detail and "the label low is on level 1 too" in detail
    backwards = [{**LEVEL_ROWS[0], "band_start": 3}]
    assert "level 1: the band starts after it ends" in refused(put(backwards))
    assert refused(put([])).startswith("List should have at least 1 item")

    saved = ok(put([*LEVEL_ROWS, {**LEVEL_ROWS[1], "score": 3, "label": "Top", "band_start": 3}]))
    assert saved["changed"] is True and [r["score"] for r in saved["levels"]] == [1, 2, 3]
    assert saved["levels"][0]["updated_by"] == REVIEWER
    assert ok(loaded.get(LEVELS)) == saved["levels"]

    # A score that ratings use stays.
    ok(upload(loaded, RATINGS, ratings_book(["P-3", None, None, 3])))
    detail = refused(put(LEVEL_ROWS))
    assert "Ratings still use the score 3: keep a level for it" in detail

    # A workbook with a Rating levels sheet replaces them too.
    sheets = {"Rating levels": [["Score", "Label", "Interpretation", "Band start", "Band end"]]}
    sheets["Rating levels"] += [[3, "Only", "All of it.", 1, 3]]
    report = ok(upload(loaded, LEVELS, xlsx(sheets)))
    assert report["changed"] is True and [r["label"] for r in report["levels"]] == ["Only"]
    assert "needs a sheet named Rating levels" in refused(upload(loaded, LEVELS, xlsx(ROSTER)))
    events = audit(loaded, "narrative.rating_levels_updated")
    assert len(events) == 3 and REVIEWER in events[-1]["detail"]


# ── participants ─────────────────────────────────────────────────────────────


def test_the_roster_needs_the_library_first(api: TestClient) -> None:
    detail = refused(upload(api, ROSTER_IMPORT, xlsx(ROSTER)))
    assert "Participants row 2: level lead has no library: import the library first" in detail
    assert ok(api.get(PARTICIPANTS)) == []


def test_the_roster_adds_and_updates_by_ref(api: TestClient) -> None:
    ok(upload(api, LIBRARY, xlsx(library_sheets(senior=True))))
    report = ok(upload(api, ROSTER_IMPORT, xlsx(ROSTER), "roster.xlsx"))
    assert report == {
        "source_file": "roster.xlsx",
        "rows": 3,
        "added": ["P-1", "P-2", "P-3"],
        "updated": [],
        "unchanged": 0,
    }
    found = by_ref(api)
    assert (found["P-1"]["email"], found["P-1"]["level"]) == ("ada.one@example.com", "Lead")
    assert found["P-3"]["email"] is None and found["P-1"]["created_by"] == REVIEWER
    assert found["P-1"]["revision"] == 1 and found["P-1"]["input_digest"] is None

    # P-1 and P-2 swap emails, P-3 moves to Senior: all in one go.
    swapped = {
        "Participants": [
            ["Notes above the header are fine"],
            ["Level", "Name", "Email", "Ref"],
            ["Lead", "Ada One", "bo.two@example.com", "P-1"],
            ["Lead", "Bo Two", "ada.one@example.com", "P-2"],
            ["Senior", "Cy Three", None, "P-3"],
            ["Lead", "Di Four", None, "P-4"],
        ]
    }
    report = ok(upload(api, ROSTER_IMPORT, xlsx(swapped)))
    assert (report["added"], report["updated"], report["unchanged"]) == (
        ["P-4"],
        ["P-1", "P-2", "P-3"],
        0,
    )
    found = by_ref(api)
    assert found["P-1"]["email"] == "bo.two@example.com" and found["P-3"]["level"] == "Senior"
    assert len(audit(api, "narrative.roster_imported")) == 2

    duplicated = {"Participants": [*ROSTER["Participants"], ["P-1", "x@example.com", "X", "Lead"]]}
    duplicated["Participants"].append(["P-9", "BO.TWO@example.com", "Y", "Lead"])
    detail = refused(upload(api, ROSTER_IMPORT, xlsx(duplicated)))
    assert "Participants row 5: P-1 is on Participants row 2 too" in detail
    assert "Participants row 6: bo.two@example.com is on Participants row 3 too" in detail
    taken = {
        "Participants": [
            ["Ref", "Email", "Name", "Level"],
            ["P-5", "bo.two@example.com", "Z", "Lead"],
        ]
    }
    assert "bo.two@example.com is P-1's already" in refused(upload(api, ROSTER_IMPORT, xlsx(taken)))
    wrong = {
        "Participants": [["Ref", "Email", "Name", "Level"], ["P-5", "not an email", None, "Lead"]]
    }
    detail = refused(upload(api, ROSTER_IMPORT, xlsx(wrong)))
    assert "not an email isn't an email address" in detail and "the name must be" in detail

    # A participant with ratings keeps their level.
    ok(upload(api, RATINGS, ratings_book(["P-4", None, None, 2])))
    moved = {
        "Participants": [["Ref", "Email", "Name", "Level"], ["P-4", None, "Di Four", "Senior"]]
    }
    detail = refused(upload(api, ROSTER_IMPORT, xlsx(moved)))
    assert "P-4 has ratings or instrument results for level Lead: delete those imports" in detail


def test_a_participant_is_added_by_hand(loaded: TestClient) -> None:
    body = {"ref": "P-7", "email": " Gil@Example.com ", "name": "Gil Seven", "level": "LEAD"}
    added = loaded.post(PARTICIPANTS, json={**body, "reviewer": REVIEWER})
    assert added.status_code == 201, added.text
    row = added.json()
    assert (row["ref"], row["email"], row["level"], row["created_by"]) == (
        "P-7",
        "gil@example.com",
        "Lead",
        REVIEWER,
    )
    assert row["coverage"]["competencies"] == {"rated": 0, "total": 2, "missing": ["PLAN", "TEAM"]}
    assert refused(loaded.post(PARTICIPANTS, json={**body, "reviewer": REVIEWER}), 409) == (
        "P-7 is a participant already."
    )
    other = {**body, "ref": "P-8", "email": "ada.one@example.com", "reviewer": REVIEWER}
    assert "another participant's email" in refused(loaded.post(PARTICIPANTS, json=other), 409)
    nowhere = {**body, "ref": "P-8", "email": None, "level": "Board", "reviewer": REVIEWER}
    assert "Level Board has no library" in refused(loaded.post(PARTICIPANTS, json=nowhere))
    assert refused(loaded.post(PARTICIPANTS, json=body)) == "Field required"
    [event] = audit(loaded, "narrative.participant_added")
    assert event["entity_id"] == f"narrative_participant:{row['id']}"


# ── ratings ──────────────────────────────────────────────────────────────────


def test_ratings_match_by_email_then_ref_and_replace_per_participant(loaded: TestClient) -> None:
    first = ratings_book(
        # P-1 by email in another case (the ref is wrong), P-3 by ref, one nobody has.
        ["WRONG", "ADA.ONE@example.COM", "Ada One", 3, "Planned well.", 2, "+", 4.5, "/", "-"],
        ["P-3", None, "Cy Three", 1, None, None, "−", None, None, None],
        [None, "nobody@example.com", "No One", 2, None, 2, "+", None, "+", "+"],
        ["P-2", "bo.two@example.com", "Bo Two"],  # nothing rated: skipped
    )
    report = ok(upload(loaded, RATINGS, first, "first.xlsx"))
    imported = report["import"]
    assert (imported["source_file"], imported["imported_by"]) == ("first.xlsx", REVIEWER)
    assert (report["sheet"], report["header_row"]) == ("Ratings", 2)
    assert report["columns"] == {
        "competencies": ["PLAN", "TEAM"],
        "notes": ["PLAN"],
        "key_actions": ["PLAN-1", "PLAN-2", "TEAM-1"],
        "scores": ["PLAN-1"],
    }
    assert (report["rows"], report["empty_rows"], report["matched"]) == (3, 1, 2)
    assert report["unmatched"] == [{"row": 5, "email": "nobody@example.com", "ref": None}]
    assert [
        (p["ref"], p["matched_by"], p["ratings"], p["marks"]) for p in report["participants"]
    ] == [
        ("P-1", "email", 2, 3),
        ("P-3", "ref", 1, 1),
    ]
    stored = rows(
        loaded,
        "SELECT p.ref, r.competency_code, r.rating, r.note, r.import_id"
        " FROM trans_competency_ratings r JOIN trans_participants p ON p.id = r.participant_id"
        " ORDER BY p.ref, r.competency_code",
    )
    assert [(r["ref"], r["competency_code"], r["rating"], r["note"]) for r in stored] == [
        ("P-1", "PLAN", 3, "Planned well."),
        ("P-1", "TEAM", 2, None),
        ("P-3", "PLAN", 1, None),
    ]
    assert {r["import_id"] for r in stored} == {imported["id"]}
    marks = rows(
        loaded,
        "SELECT p.ref, m.key_action_code, m.mark, m.score FROM trans_key_action_marks m"
        " JOIN trans_participants p ON p.id = m.participant_id ORDER BY p.ref, m.key_action_code",
    )
    assert [tuple(m.values()) for m in marks] == [
        ("P-1", "PLAN-1", "+", 4.5),
        ("P-1", "PLAN-2", "/", None),
        ("P-1", "TEAM-1", "-", None),
        ("P-3", "PLAN-1", "-", None),
    ]
    found = by_ref(loaded)
    assert (found["P-1"]["revision"], found["P-2"]["revision"]) == (2, 1)
    assert found["P-1"]["input_digest"] and found["P-2"]["input_digest"] is None
    assert found["P-1"]["coverage"] == {
        "competencies": {"rated": 2, "total": 2, "missing": []},
        "key_actions": {"marked": 3, "total": 3, "missing": []},
    }
    assert found["P-3"]["coverage"]["key_actions"] == {
        "marked": 1,
        "total": 3,
        "missing": ["PLAN-2", "TEAM-1"],
    }
    assert found["P-1"]["ratings_import"] == imported
    assert found["P-2"]["ratings_import"] is None

    # A second file for P-1 replaces all of P-1's rows and leaves P-3's.
    second = ratings_book(["P-1", None, None, None, "Only a note.", 3], title=False)
    report = ok(upload(loaded, RATINGS, second, "second.xlsx"))
    assert report["header_row"] == 1
    stored = rows(
        loaded,
        "SELECT p.ref, r.competency_code, r.rating, r.note FROM trans_competency_ratings r"
        " JOIN trans_participants p ON p.id = r.participant_id ORDER BY p.ref, r.competency_code",
    )
    assert [tuple(r.values()) for r in stored] == [
        ("P-1", "PLAN", None, "Only a note."),
        ("P-1", "TEAM", 3, None),
        ("P-3", "PLAN", 1, None),
    ]
    assert (
        rows(
            loaded,
            "SELECT participant_id FROM trans_key_action_marks WHERE participant_id=?",
            (found["P-1"]["id"],),
        )
        == []
    )
    found = by_ref(loaded)
    assert found["P-1"]["revision"] == 3
    assert found["P-1"]["coverage"]["competencies"] == {"rated": 1, "total": 2, "missing": ["PLAN"]}
    unchanged = ok(upload(loaded, RATINGS, second, "second-again.xlsx"))
    assert by_ref(loaded)["P-1"]["revision"] == 3  # same input, same revision
    assert unchanged["matched"] == 1

    listed = ok(loaded.get(IMPORTS))
    assert [(i["source_file"], i["participants"]) for i in listed] == [
        ("second-again.xlsx", 1),
        ("second.xlsx", 0),
        ("first.xlsx", 1),
    ]
    assert listed[2]["summary"]["unmatched_count"] == 1
    events = audit(loaded, "narrative.ratings_imported")
    assert len(events) == 3 and REVIEWER in events[0]["detail"]
    assert "nobody@example.com" not in events[0]["detail"]  # counts only

    # Deleting the first import takes P-3's rows with it, and says who did it.
    assert "X-Reviewer" in refused(loaded.delete(f"{IMPORTS}/{imported['id']}"))
    assert ok(loaded.delete(f"{IMPORTS}/{imported['id']}", headers=who())) == {
        "id": imported["id"],
        "participants": 1,
    }
    found = by_ref(loaded)
    assert found["P-3"]["coverage"]["competencies"]["rated"] == 0
    assert found["P-3"]["ratings_import"] is None and found["P-3"]["input_digest"] is None
    assert found["P-3"]["revision"] == 3 and found["P-1"]["revision"] == 3
    assert [i["source_file"] for i in ok(loaded.get(IMPORTS))] == [
        "second-again.xlsx",
        "second.xlsx",
    ]
    [event] = audit(loaded, "narrative.ratings_import_deleted")
    assert event["entity_id"] == f"narrative_ratings:{imported['id']}"
    assert json.loads(event["detail"]) == {
        "by": REVIEWER,
        "source_file": "first.xlsx",
        "participants": 1,
    }
    gone = loaded.delete(f"{IMPORTS}/{imported['id']}", headers=who())
    assert refused(gone, 404) == "No such ratings import."


def test_codes_may_sit_on_the_row_above_the_header(loaded: TestClient) -> None:
    content = xlsx(
        {
            "Export": [
                [None, None, "PLAN", "PLAN-1", "TEAM-1 score", "TEAM-1"],
                ["Email", "Name", "Planning", "Sets priorities", "Score", "Shares information"],
                ["bo.two@example.com", "Bo Two", 2, "/", 3.25, "+"],
            ]
        }
    )
    report = ok(upload(loaded, RATINGS, content))
    assert (report["sheet"], report["header_row"], report["matched"]) == ("Export", 2, 1)
    marks = rows(loaded, "SELECT key_action_code, mark, score FROM trans_key_action_marks")
    assert sorted(tuple(m.values()) for m in marks) == [
        ("PLAN-1", "/", None),
        ("TEAM-1", "+", 3.25),
    ]


def test_a_ratings_workbook_matching_nobody_writes_nothing(loaded: TestClient) -> None:
    report = ok(upload(loaded, RATINGS, ratings_book(["P-404", None, None, 2])))
    assert report["import"] is None and report["matched"] == 0
    assert report["unmatched"] == [{"row": 3, "email": None, "ref": "P-404"}]
    assert ok(loaded.get(IMPORTS)) == []


@pytest.mark.parametrize(
    ("sheet", "expected"),
    [
        ([["P-1", None, None, 7]], "Ratings row 4, PLAN: 7 isn't a rating level (1, 2, 3)"),
        ([["P-1", None, None, 2.5]], "Ratings row 4, PLAN: 2.5 isn't a rating level (1, 2, 3)"),
        (
            [["P-1", None, None, None, None, None, "x"]],
            "Ratings row 4, PLAN-1: x isn't a mark (+, / or -)",
        ),
        (
            [["P-1", None, None, None, None, None, None, 3]],
            "Ratings row 4, PLAN-1 score: a score needs a mark",
        ),
        ([["P-1", None, None, None, None, None, "+", "high"]], "PLAN-1 score: high isn't a number"),
        ([["P-1", None, None, 2], ["P-1", None, None, 3]], "Ratings row 5: P-1 is on row 4 too"),
        (
            [["P-2", None, None, 2], [None, "bo.two@example.com", None, 3]],
            "Ratings row 4: P-2 is on row 3 too",
        ),
        ([[None, None, "Ada One", 2]], "Ratings row 4: the row has ratings but no Email or Ref"),
        (
            [["P-1", None, None, None, "n" * 4001]],
            "Ratings row 4, PLAN note: at most 4,000 characters",
        ),
    ],
)
def test_wrong_cells_refuse_the_whole_import(
    loaded: TestClient, sheet: list, expected: str
) -> None:
    detail = refused(upload(loaded, RATINGS, ratings_book(["P-2", None, None, 1], *sheet)))
    assert expected in detail
    assert ok(loaded.get(IMPORTS)) == []


def test_a_code_the_participants_level_lacks_is_refused(api: TestClient) -> None:
    ok(upload(api, LIBRARY, xlsx(library_sheets(senior=True))))
    ok(upload(api, ROSTER_IMPORT, xlsx(ROSTER)))
    header = ["Ref", "VISION", "VISION-1", "PLAN"]
    detail = refused(upload(api, RATINGS, ratings_book(["P-1", 2, "+", 3], header=header)))
    assert "Ratings row 3: P-1 is assessed at level Lead, which has no VISION, VISION-1" in detail


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (
            ["Name", "PLAN"],
            "Ratings needs a header row (in its first 10 rows) with an Email or a Ref column.",
        ),
        (
            ["Ref", "Name", "Total"],
            "Ratings has no column headed by a competency or key action code",
        ),
        (["Ref", "PLAN", "plan"], "Ratings has two PLAN columns (B and C): keep one."),
        (["Ref", "Email", "email", "PLAN"], "Ratings has two Email columns (B and C): keep one."),
        (["Ref", "PLAN", "TEAM-1 score"], "has a TEAM-1 score column (C) but no TEAM-1 column"),
    ],
)
def test_a_ratings_header_must_be_clear(loaded: TestClient, header: list, expected: str) -> None:
    detail = refused(upload(loaded, RATINGS, ratings_book(["P-1", 2, 2], header=header)))
    assert expected in detail


def test_ratings_need_the_library_and_rating_levels(api: TestClient) -> None:
    content = ratings_book(["P-1", None, None, 2])
    assert "Import the library first" in refused(upload(api, RATINGS, content))
    ok(upload(api, LIBRARY, xlsx(library_sheets(ratings=False))))
    assert "Set the rating levels first" in refused(upload(api, RATINGS, content))


# ── upload guards ────────────────────────────────────────────────────────────


def test_a_body_over_5_mb_is_refused_before_it_is_read(api: TestClient) -> None:
    larger = b"x" * (MAX_FILE_BYTES + 1)
    for body in (larger, iter([larger])):
        response = upload(api, RATINGS, body)
        assert response.status_code == 413, response.text
    with transaction(api.app.state.database_url) as db, pytest.raises(workbook.TooLarge):
        library.import_workbook(db, {"id": "cli"}, larger, filename="big.xlsx", by="cli")


def test_a_workbook_that_unpacks_past_50_mb_is_refused(loaded: TestClient) -> None:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/worksheets/sheet1.xml", b"\0" * (workbook.MAX_UNPACKED_BYTES + 1))
    assert len(out.getvalue()) < MAX_FILE_BYTES
    detail = refused(upload(loaded, RATINGS, out.getvalue()))
    assert detail == "The ratings workbook is too large once unpacked."


@pytest.mark.parametrize("content", [b"not a workbook", xlsx({"Sheet": []})[:200]])
def test_a_file_that_isnt_a_workbook_is_refused(loaded: TestClient, content: bytes) -> None:
    assert (
        refused(upload(loaded, LIBRARY, content))
        == "Upload the library workbook as an .xlsx workbook."
    )


def test_more_than_10_000_rows_are_refused(loaded: TestClient) -> None:
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Participants")
    sheet.append(["Ref", "Email", "Name", "Level"])
    for number in range(workbook.MAX_ROWS):
        sheet.append([f"R-{number}", None, "Someone", "Lead"])
    out = io.BytesIO()
    book.save(out)
    detail = refused(upload(loaded, ROSTER_IMPORT, out.getvalue()))
    assert detail == "Sheet Participants of the roster workbook has more than 10,000 rows."


def roster_with_stray_cells() -> bytes:
    """A small roster whose only oddity is two formatted, empty cells: one on Excel's last
    row, one in its last column (real exports have them). The declared dimension is then
    A1:XFD1048576."""
    book = load_workbook(io.BytesIO(xlsx(ROSTER)))
    sheet = book["Participants"]
    sheet["A1048576"].font = Font(bold=True)
    sheet["XFD2"].font = Font(bold=True)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def test_stray_formatted_cells_cost_nothing(loaded: TestClient) -> None:
    content = roster_with_stray_cells()
    assert len(content) < 10_000
    started = time.monotonic()
    report = ok(upload(loaded, ROSTER_IMPORT, content))
    assert time.monotonic() - started < 5  # it padded each row to 1,000 values, ~30 s
    assert report["rows"] == 3 and report["unchanged"] == 3


def test_a_row_past_excels_last_is_refused(loaded: TestClient) -> None:
    source = zipfile.ZipFile(io.BytesIO(roster_with_stray_cells()))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for entry in source.infolist():
            data = source.read(entry)
            if entry.filename.startswith("xl/worksheets/"):
                data = data.replace(b"1048576", b"99999999999")
            archive.writestr(entry, data)
    detail = refused(upload(loaded, ROSTER_IMPORT, out.getvalue()))
    assert detail == "Sheet Participants of the roster workbook has a row past row 1,048,576."


def test_rows_formatted_far_to_the_right_are_refused(loaded: TestClient) -> None:
    book = load_workbook(io.BytesIO(xlsx(ROSTER)))
    sheet = book["Participants"]
    for number in range(5, 1300):  # openpyxl would build each row 16,384 cells wide
        sheet.cell(number, 16384).font = Font(bold=True)
    out = io.BytesIO()
    book.save(out)
    started = time.monotonic()
    detail = refused(upload(loaded, ROSTER_IMPORT, out.getvalue()))
    assert time.monotonic() - started < 5
    assert detail == (
        "Sheet Participants of the roster workbook is too large to read: delete its empty rows"
        " and columns."
    )


def test_an_import_reads_only_its_own_sheets(
    loaded: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    read: list[str] = []
    original = workbook._sheet

    def spy(sheet, what: str):
        read.append(sheet.title)
        return original(sheet, what)

    monkeypatch.setattr(workbook, "_sheet", spy)
    filler = {f"Extra {n}": [[f"row {r}"] for r in range(50)] for n in range(20)}
    sheets = library_sheets()
    ok(upload(loaded, LIBRARY, xlsx({**filler, **sheets}), dry_run=True))
    assert sorted(read) == sorted(sheets)
    read.clear()
    ratings = load_workbook(io.BytesIO(ratings_book(["P-1", None, None, 2])))
    for title, rows in filler.items():
        extra = ratings.create_sheet(title)
        for row in rows:
            extra.append(row)
    out = io.BytesIO()
    ratings.save(out)
    assert ok(upload(loaded, RATINGS, out.getvalue()))["ratings"] == 1
    assert read == ["Ratings"]
    read.clear()
    roster = {"Notes": [["Not a roster"]], "People": ROSTER["Participants"]}
    refused(upload(loaded, ROSTER_IMPORT, xlsx(roster)))  # neither is Participants: the first
    assert read == ["Notes"]


def test_formulas_read_as_their_values_never_as_formulas(loaded: TestClient) -> None:
    book = load_workbook(io.BytesIO(ratings_book(["P-1", None, None, 2])))
    book["Ratings"]["F3"] = "=1+1"  # TEAM: no cached value, so empty
    out = io.BytesIO()
    book.save(out)
    report = ok(upload(loaded, RATINGS, out.getvalue()))
    assert report["ratings"] == 1


def test_every_route_needs_the_access_key(database: str) -> None:
    from app.main import create_app

    with TestClient(create_app(database)) as anonymous:
        for method, path in [
            ("GET", LIBRARY),
            ("POST", LIBRARY),
            ("GET", LEVELS),
            ("PUT", LEVELS),
            ("POST", LEVELS),
            ("GET", PARTICIPANTS),
            ("POST", PARTICIPANTS),
            ("POST", ROSTER_IMPORT),
            ("POST", RATINGS),
            ("GET", IMPORTS),
            ("DELETE", f"{IMPORTS}/x"),
            ("GET", "/api/narratives/samples/library"),
        ]:
            response = anonymous.request(method, path, content=b"x" * 2_000_000)
            assert response.status_code == 401, (method, path, response.text)


def test_an_upload_names_its_reviewer_and_file_in_headers(loaded: TestClient) -> None:
    content = ratings_book(["P-1", None, None, 2])
    named = {"Content-Type": XLSX, "X-Filename": "a.xlsx"}
    assert "X-Reviewer" in refused(loaded.post(RATINGS, content=content, headers=named))
    unnamed = {"Content-Type": XLSX, **who()}
    assert "X-Filename" in refused(loaded.post(RATINGS, content=content, headers=unnamed))
    too_long = {**named, **who("x" * 161)}
    assert "at most 160" in refused(loaded.post(RATINGS, content=content, headers=too_long))
    report = ok(
        upload(loaded, RATINGS, content, "C:\\exports\\Évaluation b.xlsx", "  Rey   Viewer ")
    )
    assert report["import"]["source_file"] == "Évaluation b.xlsx"  # URL-encoded, any language
    assert report["import"]["imported_by"] == REVIEWER
    query = {"filename": "c.xlsx", "reviewer": REVIEWER}  # the access log keeps a query
    assert "X-Filename" in refused(
        loaded.post(RATINGS, content=content, params=query, headers={"Content-Type": XLSX})
    )


# ── samples and the example ──────────────────────────────────────────────────


def test_the_samples_import_as_they_are(api: TestClient) -> None:
    for kind, path in (("library", LIBRARY), ("roster", ROSTER_IMPORT), ("ratings", RATINGS)):
        response = api.get(f"/api/narratives/samples/{kind}")
        assert response.status_code == 200 and response.headers["content-type"] == XLSX
        assert response.headers["content-disposition"].startswith("attachment; filename=")
        ok(upload(api, path, response.content, f"{kind}.xlsx"))
    found = by_ref(api)
    assert len(found) == 6
    assert found["P-006"]["coverage"]["competencies"] == {
        "rated": 2,
        "total": 3,
        "missing": ["SOLVE"],
    }
    assert found["P-006"]["coverage"]["key_actions"]["missing"] == ["SOLVE-1", "SOLVE-2"]
    shown = ok(api.get(LIBRARY))
    assert shown["levels"][0]["without_activity"] == ["SOLVE-2"]
    assert [r["score"] for r in shown["rating_levels"]] == [1, 2, 3, 4, 5]
    cells = load_workbook(io.BytesIO(api.get("/api/narratives/samples/ratings").content))
    assert cells["Ratings"]["A2"].value == "Ref" and cells["Ratings"]["A3"].data_type == "s"


def test_the_example_loads_once(api: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    narrative_example.main()
    out = capsys.readouterr().out
    assert "Operations Lead: 3 competencies (added PLAN, TEAM, SOLVE)" in out
    assert "participants: 6 added, 0 updated, 0 unchanged" in out
    assert "ratings: 6 participants, 46 key action marks" in out
    stamps = "SELECT code, source_sha256, imported_at FROM master_competencies ORDER BY code"
    stamped = rows(api, stamps)
    narrative_example.main()
    out = capsys.readouterr().out
    assert "(unchanged PLAN, TEAM, SOLVE)" in out and "6 unchanged" in out
    assert "Dry run" not in out
    assert rows(api, stamps) == stamped
    assert len(audit(api, "narrative.library_imported")) == 1
    assert "ratings: 6 example participants have theirs already" in out
    assert len(ok(api.get(IMPORTS))) == 1
    assert {row["revision"] for row in by_ref(api).values()} == {2}
