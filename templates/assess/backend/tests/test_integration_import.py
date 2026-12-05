"""Integration, the instrument results import (app/services/integration/results.py): a sheet
per instrument, its header, each kind's cells, matching, replacing, the refusals, the upload
guards, deleting an import, the template and the audit rows."""

import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.db.session import transaction
from app.services.integration import results
from app.services.narratives import workbook
from app.services.narratives.workbook import MAX_FILE_BYTES, XLSX
from tests.integration_workbooks import (
    IMPORTS,
    PARTICIPANTS,
    RESULTS,
    SIM,
    audit,
    configure,
    everything,
    ids,
    put_instruments,
    rows,
    send,
    sheet,
    statuses,
)
from tests.narrative_workbooks import REVIEWER, ROSTER, ok, refused, upload, who, xlsx
from tests.narrative_workbooks import library as library_sheets

pytest_plugins = ("tests.narrative_fixtures",)

STORED = (
    "SELECT p.ref, r.instrument_code, r.target_code, r.value, r.colour, r.reason, r.note,"
    " r.import_id FROM trans_instrument_results r"
    " JOIN trans_participants p ON p.id = r.participant_id"
    " ORDER BY p.ref, r.instrument_code, r.target_code"
)


@pytest.fixture()
def ready(loaded: TestClient) -> TestClient:
    """The library and roster, SIM, INT and PQ, level Lead's default weights, the lookup."""
    configure(loaded)
    return loaded


def stored(client: TestClient) -> list[tuple]:
    return [tuple(row.values())[:7] for row in rows(client, STORED)]


# ── reading the workbook ─────────────────────────────────────────────────────


def test_a_sheet_per_instrument_matches_by_email_then_ref(ready: TestClient) -> None:
    sheets = {
        "Notes": [["Anything here"], ["is not read"]],
        "sim": sheet(
            ["Ref", "Email", "Name", "PLAN-1", "PLAN-1 note", "plan-2", "TEAM-1"],
            # P-1 by email in another case (the ref is wrong), P-3 by ref, one nobody has.
            ["WRONG", "ADA.ONE@example.COM", "Ada One", 0.5, "Steady.", -0.25, "flagged"],
            ["P-3", None, "Cy Three", 1, None, -1, 0],
            [None, "nobody@example.com", "No One", 0.1, None, None, None],
            ["P-2", "bo.two@example.com", "Bo Two"],  # no result: skipped
        ),
        "Int": sheet(
            ["Email", "PLAN-1", "PLAN-2", "TEAM-1"], ["ada.one@example.com", 4, "not rated", "3"]
        ),
    }
    report = ok(send(ready, sheets, "first.xlsx"))
    imported = report["import"]
    assert (imported["source_file"], imported["imported_by"]) == ("first.xlsx", REVIEWER)
    assert report["sheets"] == [
        {
            "sheet": "sim",
            "instrument": "SIM",
            "header_row": 1,
            "columns": ["PLAN-1", "PLAN-2", "TEAM-1"],
            "notes": ["PLAN-1"],
            "rows": 3,
            "empty_rows": 1,
            "matched": 2,
            "results": 5,
            "reasons": 1,
        },
        {
            "sheet": "Int",
            "instrument": "INT",
            "header_row": 1,
            "columns": ["PLAN-1", "PLAN-2", "TEAM-1"],
            "notes": [],
            "rows": 1,
            "empty_rows": 0,
            "matched": 1,
            "results": 2,
            "reasons": 1,
        },
    ]
    assert (report["matched"], report["unmatched_count"]) == (2, 1)
    assert report["unmatched"] == [
        {"sheet": "sim", "row": 4, "email": "nobody@example.com", "ref": None}
    ]
    assert [
        (p["ref"], p["matched_by"], p["instruments"], p["status"]) for p in report["participants"]
    ] == [("P-1", "email", ["SIM", "INT"], "pending"), ("P-3", "ref", ["SIM"], "pending")]
    assert report["status"] == {"pending": 2}
    assert stored(ready) == [
        ("P-1", "INT", "PLAN-1", 4.0, None, None, None),
        ("P-1", "INT", "PLAN-2", None, None, "not_rated", None),
        ("P-1", "INT", "TEAM-1", 3.0, None, None, None),
        ("P-1", "SIM", "PLAN-1", 0.5, None, None, "Steady."),
        ("P-1", "SIM", "PLAN-2", -0.25, None, None, None),
        ("P-1", "SIM", "TEAM-1", None, None, "flagged", None),
        ("P-3", "SIM", "PLAN-1", 1.0, None, None, None),
        ("P-3", "SIM", "PLAN-2", -1.0, None, None, None),
        ("P-3", "SIM", "TEAM-1", 0.0, None, None, None),  # 0 is a result
    ]
    assert {row["import_id"] for row in rows(ready, STORED)} == {imported["id"]}
    listed = {row["ref"]: row for row in ok(ready.get(PARTICIPANTS))}
    assert listed["P-1"]["instruments"] == ["INT", "SIM"] and listed["P-2"]["status"] is None
    assert listed["P-1"]["reasons"] == [
        "Waiting for INT on PLAN-2 (not rated); SIM on TEAM-1 (flagged)."
    ]
    assert listed["P-3"]["reasons"] == ["Waiting for INT on PLAN-1, PLAN-2, TEAM-1."]

    [event] = audit(ready, "integration.results_imported")
    assert (event["actor"], event["entity_id"]) == (
        "dashboard",
        f"instrument_results:{imported['id']}",
    )
    detail = json.loads(event["detail"])
    assert (detail["by"], detail["source_file"], detail["participants"]) == (
        REVIEWER,
        "first.xlsx",
        2,
    )
    assert detail["unmatched_count"] == 1 and "nobody@example.com" not in event["detail"]


def test_codes_may_sit_on_the_row_above_the_header(ready: TestClient) -> None:
    sheets = {
        "SIM": [
            ["Simulation results"],
            [None, None, "PLAN-1", "PLAN-1 note", "TEAM-1"],
            ["Ref", "Name", "Sets priorities", "Note", "Shares information"],
            ["P-2", "Bo Two", 0.5, "Calm under pressure.", -0.5],
        ]
    }
    report = ok(send(ready, sheets))
    [found] = report["sheets"]
    assert (found["header_row"], found["columns"], found["notes"]) == (
        3,
        ["PLAN-1", "TEAM-1"],
        ["PLAN-1"],
    )
    assert stored(ready) == [
        ("P-2", "SIM", "PLAN-1", 0.5, None, None, "Calm under pressure."),
        ("P-2", "SIM", "TEAM-1", -0.5, None, None, None),
    ]


@pytest.mark.parametrize(
    ("instrument", "cell", "expected"),
    [
        ("PQ", "green", (None, "green", None)),
        ("PQ", " Yellow ", (None, "yellow", None)),
        ("PQ", "RED", (None, "red", None)),
        ("PQ", "+", (None, "green", None)),
        ("PQ", "/", (None, "yellow", None)),
        ("PQ", "-", (None, "red", None)),
        ("PQ", "−", (None, "red", None)),
        ("PQ", "–", (None, "red", None)),
        ("INT", 1, (1.0, None, None)),
        ("INT", "5", (5.0, None, None)),
        ("INT", 4.0, (4.0, None, None)),
        ("SIM", -1, (-1.0, None, None)),
        ("SIM", 0.25, (0.25, None, None)),
        ("SIM", "0.5", (0.5, None, None)),
        ("SIM", "not rated", (None, None, "not_rated")),
        ("INT", "Not Assessed", (None, None, "not_assessed")),
        ("SIM", "not_assessed", (None, None, "not_assessed")),
        ("PQ", "FLAGGED", (None, None, "flagged")),
    ],
)
def test_each_kind_reads_its_cells(
    ready: TestClient, instrument: str, cell: object, expected: tuple
) -> None:
    target = "PLAN" if instrument == "PQ" else "PLAN-1"
    ok(send(ready, {instrument: sheet(["Ref", target], ["P-1", cell])}))
    assert stored(ready) == [("P-1", instrument, target, *expected, None)]


@pytest.mark.parametrize(
    ("instrument", "cell", "expected"),
    [
        (
            "PQ",
            "blue",
            "PQ row 3, PLAN: blue isn't green, yellow or red, or not rated, not assessed or"
            " flagged",
        ),
        ("PQ", 1, "PQ row 3, PLAN: 1 isn't green, yellow or red"),
        (
            "INT",
            6,
            "INT row 3, PLAN-1: 6 isn't a whole number from 1 to 5, or not rated, not assessed"
            " or flagged",
        ),
        ("INT", 0, "INT row 3, PLAN-1: 0 isn't a whole number from 1 to 5"),
        ("INT", 2.5, "INT row 3, PLAN-1: 2.5 isn't a whole number from 1 to 5"),
        ("INT", "+", "INT row 3, PLAN-1: + isn't a whole number from 1 to 5"),
        ("SIM", 1.5, "SIM row 3, PLAN-1: 1.5 isn't a number from -1 to 1"),
        ("SIM", "high", "SIM row 3, PLAN-1: high isn't a number from -1 to 1"),
        ("SIM", "unknown", "SIM row 3, PLAN-1: unknown isn't a number from -1 to 1"),
    ],
)
def test_a_wrong_cell_refuses_the_whole_import(
    ready: TestClient, instrument: str, cell: object, expected: str
) -> None:
    target = "PLAN" if instrument == "PQ" else "PLAN-1"
    valid = "green" if instrument == "PQ" else 1
    found = {instrument: sheet(["Ref", target], ["P-2", valid], ["P-1", cell])}
    assert expected in refused(send(ready, found))
    assert stored(ready) == [] and ok(ready.get(IMPORTS)) == []


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        (
            [["Ref", "PLAN-1", "PLAN-1 note"], ["P-1", None, "Why?"]],
            "SIM row 2, PLAN-1 note: a note needs a result beside it",
        ),
        (
            [["Ref", "PLAN-1", "PLAN-1 note"], ["P-1", 0.5, "n" * 1001]],
            "SIM row 2, PLAN-1 note: at most 1,000 characters",
        ),
        (
            [["Ref", "Name", "PLAN-1"], [None, "Ada One", 0.5]],
            "SIM row 2: the row has results but no Email or Ref",
        ),
        (
            [["Ref", "Email", "PLAN-1"], ["P-2", None, 0.5], [None, "bo.two@example.com", 0.1]],
            "SIM row 3: P-2 is on row 2 too",
        ),
    ],
)
def test_a_wrong_row_refuses_the_whole_import(
    ready: TestClient, content: list, expected: str
) -> None:
    assert expected in refused(send(ready, {"SIM": content}))
    assert stored(ready) == []


def test_every_problem_is_in_one_refusal_naming_the_rows(ready: TestClient) -> None:
    sheets = {
        "SIM": sheet(["Ref", "PLAN-1"], ["P-1", 0.5], ["P-2", 2]),
        "PQ": sheet(["Ref", "PLAN"], ["P-1", "green"], ["P-1", "red"]),
    }
    detail = refused(send(ready, sheets))
    assert "SIM row 3, PLAN-1: 2 isn't a number from -1 to 1" in detail
    assert "PQ row 3: P-1 is on row 2 too" in detail
    assert stored(ready) == []


def test_a_code_the_participants_level_lacks_is_refused(api: TestClient) -> None:
    ok(upload(api, "/api/narratives/library", xlsx(library_sheets(senior=True))))
    ok(upload(api, "/api/narratives/participants/import", xlsx(ROSTER)))
    configure(api, weights=False)
    sheets = {
        "SIM": sheet(["Ref", "VISION-1", "PLAN-1"], ["P-1", 0.5, 0.5]),
        "PQ": sheet(["Ref", "VISION", "PLAN"], ["P-2", "green", "red"]),
    }
    detail = refused(send(api, sheets))
    assert "SIM row 2: P-1 is assessed at level Lead, which has no VISION-1" in detail
    assert "PQ row 2: P-2 is assessed at level Lead, which has no VISION" in detail


@pytest.mark.parametrize(
    ("title", "header", "expected"),
    [
        (
            "SIM",
            ["Name", "PLAN-1"],
            "SIM needs a header row (in its first 10 rows) with an Email or a Ref column.",
        ),
        (
            "SIM",
            ["Ref", "Total"],
            "SIM has no column headed by a key action code of the library: an instrument of"
            " key action scope names its columns by key action codes.",
        ),
        (
            "PQ",
            ["Ref", "PLAN-1"],
            "PQ has no column headed by a competency code of the library: an instrument of"
            " competency scope names its columns by competency codes.",
        ),
        ("SIM", ["Ref", "PLAN-1", "plan-1"], "SIM has two PLAN-1 columns (B and C): keep one."),
        (
            "SIM",
            ["Ref", "Email", "email", "PLAN-1"],
            "SIM has two Email columns (B and C): keep one.",
        ),
        (
            "SIM",
            ["Ref", "PLAN-1", "PLAN-2 note"],
            "SIM has a PLAN-2 note column (C) but no PLAN-2 column.",
        ),
    ],
)
def test_a_sheets_header_must_be_clear(
    ready: TestClient, title: str, header: list, expected: str
) -> None:
    assert refused(send(ready, {title: sheet(header, ["P-1", 0.5, 0.5])})) == expected


def test_an_import_needs_instruments_the_library_and_an_instrument_sheet(api: TestClient) -> None:
    content = xlsx({"SIM": sheet(["Ref", "PLAN-1"], ["P-1", 0.5])})
    assert (
        refused(upload(api, RESULTS, content))
        == "Add the instruments first (Configure → Instruments)."
    )
    ok(put_instruments(api, SIM))
    assert "Import the library first" in refused(upload(api, RESULTS, content))
    ok(upload(api, "/api/narratives/library", xlsx(library_sheets())))
    other = xlsx({"Results": sheet(["Ref", "PLAN-1"], ["P-1", 0.5])})
    assert refused(upload(api, RESULTS, other)) == (
        "No sheet is named after an instrument (SIM): title each sheet with the code of the"
        " instrument whose results it holds."
    )
    empty = xlsx({"SIM": sheet(["Ref", "PLAN-1"], ["P-1", None])})
    assert refused(upload(api, RESULTS, empty)) == "No sheet has a row with a result."


def test_a_workbook_matching_nobody_writes_nothing(ready: TestClient) -> None:
    report = ok(send(ready, {"SIM": sheet(["Ref", "PLAN-1"], ["P-404", 0.5])}))
    assert report["import"] is None and report["matched"] == 0 and report["participants"] == []
    assert report["unmatched"] == [{"sheet": "SIM", "row": 2, "email": None, "ref": "P-404"}]
    assert ok(ready.get(IMPORTS)) == [] and audit(ready, "integration.results_imported") == []


# ── replacing and deleting ───────────────────────────────────────────────────


def test_an_import_replaces_a_participants_results_of_its_instruments_only(
    ready: TestClient,
) -> None:
    first = ok(
        send(
            ready,
            {
                **everything("P-1"),
                "SIM": sheet(
                    ["Ref", "PLAN-1", "PLAN-2", "TEAM-1"],
                    ["P-1", 0.6, 0.6, 0.6],
                    ["P-3", 0.1, 0.1, 0.1],
                ),
            },
            "first.xlsx",
        )
    )
    assert statuses(ready) == {"P-1": "final", "P-2": None, "P-3": "pending"}
    second = ok(send(ready, {"SIM": sheet(["Ref", "PLAN-1"], ["P-1", -0.5])}, "second.xlsx"))
    found = stored(ready)
    assert [r for r in found if r[:2] == ("P-1", "SIM")] == [
        ("P-1", "SIM", "PLAN-1", -0.5, None, None, None)
    ]
    assert len([r for r in found if r[:2] == ("P-1", "INT")]) == 3  # another instrument's stay
    assert len([r for r in found if r[0] == "P-3"]) == 3  # another participant's stay
    assert statuses(ready)["P-1"] == "pending"
    listed = ok(ready.get(IMPORTS))
    assert [(i["source_file"], i["participants"], i["results"]) for i in listed] == [
        ("second.xlsx", 1, 1),
        ("first.xlsx", 2, 8),  # P-1's INT and PQ, P-3's SIM
    ]
    assert listed[0]["id"] == second["import"]["id"] and listed[1]["id"] == first["import"]["id"]
    assert listed[1]["summary"]["matched"] == 2


def test_deleting_an_import_takes_its_results_and_recomputes(ready: TestClient) -> None:
    first = ok(send(ready, everything("P-1"), "first.xlsx"))
    second = ok(
        send(ready, {"PQ": sheet(["Ref", "PLAN", "TEAM"], ["P-1", "red", "red"])}, "pq.xlsx")
    )
    pid = ids(ready)["P-1"]
    assert statuses(ready)["P-1"] == "final"
    path = f"{IMPORTS}/{second['import']['id']}"
    assert "X-Reviewer" in refused(ready.delete(path))
    assert ok(ready.delete(path, headers=who())) == {
        "id": second["import"]["id"],
        "participants": 1,
    }
    # P-1's PQ results were the second file's (it had replaced the first's): PQ is optional.
    assert statuses(ready)["P-1"] == "provisional"
    assert {r[1] for r in stored(ready)} == {"SIM", "INT"}
    [event] = audit(ready, "integration.results_import_deleted")
    assert event["entity_id"] == f"instrument_results:{second['import']['id']}"
    assert json.loads(event["detail"]) == {
        "by": REVIEWER,
        "source_file": "pq.xlsx",
        "participants": 1,
    }
    assert refused(ready.delete(path, headers=who()), 404) == "No such results import."

    ok(ready.delete(f"{IMPORTS}/{first['import']['id']}", headers=who()))
    assert statuses(ready)["P-1"] is None  # no results, nothing computed
    for table in ("trans_integration_participants", "trans_integration_key_actions"):
        assert rows(ready, f"SELECT 1 FROM {table} WHERE participant_id=?", (pid,)) == []
    assert ok(ready.get(IMPORTS)) == []


# ── upload guards ────────────────────────────────────────────────────────────


def test_a_body_over_5_mb_is_refused_before_it_is_read(ready: TestClient) -> None:
    larger = b"x" * (MAX_FILE_BYTES + 1)
    for body in (larger, iter([larger])):
        response = upload(ready, RESULTS, body)
        assert response.status_code == 413, response.text
    with transaction(ready.app.state.database_url) as db, pytest.raises(workbook.TooLarge):
        results.import_workbook(db, {"id": "cli"}, larger, filename="big.xlsx", by="cli")


def test_a_workbook_that_unpacks_past_50_mb_is_refused(ready: TestClient) -> None:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/worksheets/sheet1.xml", b"\0" * (workbook.MAX_UNPACKED_BYTES + 1))
    assert len(out.getvalue()) < MAX_FILE_BYTES
    detail = refused(upload(ready, RESULTS, out.getvalue()))
    assert detail == "The instrument results workbook is too large once unpacked."


def test_an_upload_names_its_reviewer_and_file_in_headers(ready: TestClient) -> None:
    content = xlsx({"SIM": sheet(["Ref", "PLAN-1"], ["P-1", 0.5])})
    named = {"Content-Type": XLSX, "X-Filename": "a.xlsx"}
    assert "X-Reviewer" in refused(ready.post(RESULTS, content=content, headers=named))
    unnamed = {"Content-Type": XLSX, **who()}
    assert "X-Filename" in refused(ready.post(RESULTS, content=content, headers=unnamed))
    assert ok(ready.get(IMPORTS)) == []


def test_every_route_needs_the_access_key(database: str) -> None:
    from app.main import create_app

    with TestClient(create_app(database)) as anonymous:
        for method, path in [
            ("GET", "/api/integration/source"),
            ("PUT", "/api/integration/source"),
            ("GET", "/api/integration/instruments"),
            ("PUT", "/api/integration/instruments"),
            ("GET", "/api/integration/levels/Lead"),
            ("PUT", "/api/integration/levels/Lead"),
            ("GET", "/api/integration/lookup"),
            ("PUT", "/api/integration/lookup"),
            ("POST", "/api/integration/lookup/fill"),
            ("POST", RESULTS),
            ("GET", IMPORTS),
            ("DELETE", f"{IMPORTS}/x"),
            ("GET", "/api/integration/results/template"),
            ("GET", PARTICIPANTS),
            ("GET", f"{PARTICIPANTS}/x"),
            ("POST", "/api/integration/export"),
        ]:
            response = anonymous.request(method, path, content=b"x" * 2_000_000)
            assert response.status_code == 401, (method, path, response.text)


# ── the template ─────────────────────────────────────────────────────────────


def test_the_template_has_a_sheet_per_instrument_and_imports_once_filled(
    ready: TestClient,
) -> None:
    response = ready.get("/api/integration/results/template")
    assert response.status_code == 200 and response.headers["content-type"] == XLSX
    assert (
        response.headers["content-disposition"] == 'attachment; filename="instrument-results.xlsx"'
    )
    book = load_workbook(io.BytesIO(response.content))
    assert book.sheetnames == ["SIM", "INT", "PQ"]
    values = [[cell.value for cell in row] for row in book["SIM"].iter_rows()]
    assert values[0] == ["Ref", "Email", "Name", "PLAN-1", "PLAN-2", "TEAM-1"]
    assert [row[0] for row in values[1:]] == ["P-1", "P-2", "P-3"]
    assert values[1][1] == "ada.one@example.com"
    assert [cell.value for cell in book["PQ"][1]] == ["Ref", "Email", "Name", "PLAN", "TEAM"]
    book["SIM"]["D2"] = 0.5
    book["PQ"]["D3"] = "green"
    out = io.BytesIO()
    book.save(out)
    report = ok(upload(ready, RESULTS, out.getvalue(), "filled.xlsx"))
    assert [(p["ref"], p["instruments"]) for p in report["participants"]] == [
        ("P-1", ["SIM"]),
        ("P-2", ["PQ"]),
    ]
    assert [s["empty_rows"] for s in report["sheets"]] == [2, 3, 2]


def test_the_template_needs_instruments(loaded: TestClient) -> None:
    response = loaded.get("/api/integration/results/template")
    assert refused(response) == "Add the instruments first (Configure → Instruments)."
