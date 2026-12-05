"""Workbooks for the narratives tests, built in the test with openpyxl (no binary files), and
helpers to upload them (the fixtures are in narrative_fixtures.py)."""

import copy
from collections.abc import Mapping, Sequence
from io import BytesIO
from typing import Any
from urllib.parse import quote

from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.services.narratives.workbook import XLSX

REVIEWER = "Rey Viewer"
LISTS = ("strengths", "development", "advice")

Sheets = dict[str, list[list[Any]]]


def xlsx(sheets: Mapping[str, Sequence[Sequence[Any]]]) -> bytes:
    book = Workbook()
    book.remove(book.active)
    for title, rows in sheets.items():
        sheet = book.create_sheet(title)
        for row in rows:
            sheet.append(list(row))
    out = BytesIO()
    book.save(out)
    return out.getvalue()


def _items(level: str, codes: Sequence[str], count: int = 2) -> list[list[Any]]:
    return [
        [level, code, name, number, f"{code} {name} item {number}."]
        for code in codes
        for name in LISTS
        for number in range(1, count + 1)
    ]


# Level Lead: PLAN (PLAN-1, PLAN-2 without an activity phrase) and TEAM (TEAM-1).
LIBRARY: Sheets = {
    "Competencies": [
        ["Level", "Code", "Name", "Definition"],
        ["Lead", "PLAN", "Planning", "Plans the work."],
        ["Lead", "TEAM", "Teamwork", "Works with others."],
    ],
    "Key actions": [
        ["Level", "Code", "Competency", "Name", "Activity"],
        ["Lead", "PLAN-1", "PLAN", "Sets priorities", "setting priorities"],
        ["Lead", "PLAN-2", "PLAN", "Tracks progress", None],
        ["Lead", "TEAM-1", "TEAM", "Shares information", "sharing news"],
    ],
    "Items": [["Level", "Competency", "List", "No", "Text"], *_items("Lead", ("PLAN", "TEAM"))],
    "Rating levels": [
        ["Score", "Label", "Interpretation", "Band start", "Band end"],
        [1, "Low", "Rarely shows it.", 1, 1.5],
        [2, "Middle", "Shows it at times.", 1.5, 2.5],
        [3, "High", "Shows it consistently.", 2.5, 3],
    ],
}

# Level Senior as well: the same two competencies and VISION (VISION-1).
SENIOR_ROWS = {
    "Competencies": [
        ["Senior", "PLAN", "Planning", None],
        ["Senior", "TEAM", "Teamwork", None],
        ["Senior", "VISION", "Vision", None],
    ],
    "Key actions": [
        ["Senior", "PLAN-1", "PLAN", "Sets priorities", None],
        ["Senior", "TEAM-1", "TEAM", "Shares information", None],
        ["Senior", "VISION-1", "VISION", "Explains the direction", None],
    ],
    "Items": _items("Senior", ("PLAN", "TEAM", "VISION"), 1),
}

ROSTER: Sheets = {
    "Participants": [
        ["Ref", "Email", "Name", "Level"],
        ["P-1", "Ada.One@Example.com", "Ada One", "lead"],
        ["P-2", "bo.two@example.com", "Bo Two", "Lead"],
        ["P-3", None, "Cy Three", "Lead"],
    ]
}

HEADER = ["Ref", "Email", "Name", "PLAN", "PLAN note", "TEAM", "PLAN-1", "PLAN-1 score", "PLAN-2"]
HEADER += ["TEAM-1"]


def library(senior: bool = False, ratings: bool = True) -> Sheets:
    """A fresh copy of LIBRARY, with level Senior too, or without the Rating levels sheet."""
    sheets = copy.deepcopy(LIBRARY)
    if senior:
        for title, rows in SENIOR_ROWS.items():
            sheets[title] += copy.deepcopy(rows)
    if not ratings:
        del sheets["Rating levels"]
    return sheets


def ratings_book(*rows: Sequence[Any], header: Sequence[str] = HEADER, title: bool = True) -> bytes:
    """A Ratings sheet: a title row (when `title`), the header, then `rows`."""
    return xlsx({"Ratings": [*([["Ratings export"]] if title else []), list(header), *rows]})


def who(reviewer: str = REVIEWER) -> dict[str, str]:
    """The X-Reviewer header, URL-encoded as the dashboard sends it."""
    return {"X-Reviewer": quote(reviewer)}


def upload(
    client: TestClient,
    path: str,
    content: bytes,
    filename: str = "book.xlsx",
    reviewer: str = REVIEWER,
    **params: Any,
):
    """POST a workbook with its name and the reviewer in headers (never the query, which
    the access log keeps), as the dashboard does."""
    return client.post(
        path,
        content=content,
        params=params,
        headers={"Content-Type": XLSX, "X-Filename": quote(filename), **who(reviewer)},
    )


def ok(response) -> Any:
    assert response.status_code < 300, response.text
    return response.json()


def refused(response, status: int = 422) -> str:
    assert response.status_code == status, response.text
    return response.json()["detail"]
