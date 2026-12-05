"""Ratings import: each participant's competency ratings and key action marks
(trans_competency_ratings, trans_key_action_marks), from a workbook with a row per
participant and a column per code (a sample: GET /api/narratives/samples/ratings).

- The sheet is the one named Ratings, else the first. Its header row is the first of its
  first rows with an Email or a Ref column.
- A column headed by a competency code holds that competency's rating, one of the rating
  levels' scores; a column headed by a key action code its mark: `+`, `/` or `-`. When the
  header row has no code, the codes may be on the row just above it (a row of codes over a
  row of names).
- `<competency code> note` holds the assessor's note, `<key action code> score` a number
  that orders the points of one mark.
- Other columns, such as a name, are not read. A row without any rating, mark or note is
  skipped; one with them names its participant by Email or Ref.

A row is matched to a participant by its email, in any case, else by its ref. Every rating
and mark of a matched participant is replaced by the row's, and records which import it
came from (file, reviewer, time). Rows that match nobody are reported, never added. A wrong
cell, a participant on two rows, or a code their level doesn't have refuses the whole
import with a 422 naming the rows. Deleting an import deletes the rows it still holds.
Each participant's `input_digest` covers their level, ratings, notes, marks and scores;
their `revision` grows when it changes.

While the rating source is integration, integration writes the ratings and marks under its
own trans_rating_imports row (`kind` integration): a ratings workbook is refused (409), and
that row is neither listed nor deleted here.

Spec: docs/narratives.md §6; docs/integration.md §8.
"""

import hashlib
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from app.core.exceptions import Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection
from app.services import audit
from app.services.narratives import levels, library, workbook
from app.services.narratives.library import Catalog
from app.services.narratives.workbook import HEADER_ROWS, Issues, Sheet

LABEL = "ratings workbook"
SHEET = "Ratings"
# What a mark cell may hold: the minus sign and en dash read as `-`.
MARKS = {"+": "+", "/": "/", "-": "-", "−": "-", "–": "-"}
MAX_NOTE = 4000
MAX_UNMATCHED = 200  # listed in a report; the count is always whole
COMPANION = re.compile(r"(.+?)\s+(note|score)", re.IGNORECASE)
KINDS = ("competencies", "notes", "key_actions", "scores")  # the columns a header may have
BATCH = 500


@dataclass(frozen=True)
class Layout:
    sheet: str
    header_row: int
    email: int | None
    ref: int | None
    competencies: dict[str, int]  # code → column
    notes: dict[str, int]
    key_actions: dict[str, int]
    scores: dict[str, int]


@dataclass(frozen=True)
class Row:
    where: str
    number: int
    email: str | None
    ref: str | None
    ratings: dict[str, int | None] = field(default_factory=dict)  # None: a note, no rating
    notes: dict[str, str] = field(default_factory=dict)
    marks: dict[str, tuple[str, float | None]] = field(default_factory=dict)


def input_digest(
    level: str,
    ratings: Mapping[str, tuple[int | None, str | None]],
    marks: Mapping[str, tuple[str, float | None]],
) -> str | None:
    """What a participant's narrative is written from; None without ratings or marks."""
    if not ratings and not marks:
        return None
    return library.digest(
        {
            "level": level,
            "ratings": {code: list(value) for code, value in ratings.items()},
            "marks": {code: list(value) for code, value in marks.items()},
        }
    )


# ── reading the workbook ─────────────────────────────────────────────────────


def layout(sheet: Sheet, catalog: Catalog) -> Layout:
    """Where the header is and which columns hold what."""
    previous: tuple[int, tuple[Any, ...]] | None = None
    for number, values in sheet.rows:
        if number > HEADER_ROWS:
            break
        labels = [workbook.label(value) for value in values]
        if "email" not in labels and "ref" not in labels:
            previous = (number, values)
            continue
        email, ref = (_once(sheet, labels, name) for name in ("email", "ref"))
        columns = _codes(sheet, values, catalog)
        if not any(columns.values()) and previous and previous[0] == number - 1:
            columns = _codes(sheet, previous[1], catalog)
        if not columns["competencies"] and not columns["key_actions"]:
            raise Unprocessable(
                f"{sheet.title} has no column headed by a competency or key action code of the"
                " library: check the header row, or import the library first."
            )
        return Layout(sheet.title, number, email, ref, **columns)
    raise Unprocessable(
        f"{sheet.title} needs a header row (in its first {HEADER_ROWS} rows) with an Email or"
        " a Ref column."
    )


def _once(sheet: Sheet, labels: Sequence[str], name: str) -> int | None:
    found = [index for index, label in enumerate(labels) if label == name]
    if len(found) > 1:
        raise Unprocessable(
            f"{sheet.title} has two {name.title()} columns"
            f" ({workbook.column(found[0])} and {workbook.column(found[1])}): keep one."
        )
    return found[0] if found else None


def _codes(sheet: Sheet, values: Sequence[Any], catalog: Catalog) -> dict[str, dict[str, int]]:
    """{kind: {code: column}} of a header's competency, note, key action and score columns."""
    competencies = {code for codes in catalog.competencies.values() for code in codes}
    key_actions = {code for codes in catalog.key_actions.values() for code in codes}
    found: dict[str, dict[str, int]] = {kind: {} for kind in KINDS}
    for index, value in enumerate(values):
        text = " ".join(workbook.text(value).split())
        companion = COMPANION.fullmatch(text)
        word = companion[2].casefold() if companion else ""
        if text.upper() in competencies:
            kind, code, heading = "competencies", text.upper(), text.upper()
        elif text.upper() in key_actions:
            kind, code, heading = "key_actions", text.upper(), text.upper()
        elif word == "note" and companion[1].upper() in competencies:
            kind, code = "notes", companion[1].upper()
            heading = f"{code} note"
        elif word == "score" and companion[1].upper() in key_actions:
            kind, code = "scores", companion[1].upper()
            heading = f"{code} score"
        else:
            continue
        if code in found[kind]:
            raise Unprocessable(
                f"{sheet.title} has two {heading} columns ({workbook.column(found[kind][code])}"
                f" and {workbook.column(index)}): keep one."
            )
        found[kind][code] = index
    for code, index in found["scores"].items():
        if code not in found["key_actions"]:
            raise Unprocessable(
                f"{sheet.title} has a {code} score column ({workbook.column(index)}) but no {code}"
                " column for its marks."
            )
    return found


def parse(
    sheets: Mapping[str, Sheet], catalog: Catalog, scores: set[int]
) -> tuple[Layout, list[Row], int, Issues]:
    """The layout, the rows that hold something, how many rows were empty, and the problems
    found in the cells."""
    sheet = workbook.find(sheets, SHEET) or next(iter(sheets.values()), None)
    if sheet is None:
        raise Unprocessable(f"The {LABEL} has no sheet.")
    found = layout(sheet, catalog)
    allowed = ", ".join(map(str, sorted(scores)))
    issues = Issues()
    rows, empty = [], 0
    for number, values in sheet.rows:
        if number <= found.header_row:
            continue
        where = f"{sheet.title} row {number}"

        def cell(index: int | None, values: tuple[Any, ...] = values) -> Any:
            return workbook.cell(values, index)

        row = Row(
            where,
            number,
            workbook.text(cell(found.email)).casefold() or None,
            workbook.text(cell(found.ref)) or None,
        )
        for code, index in found.competencies.items():
            try:
                rating = workbook.integer(cell(index))
                valid = rating is None or rating in scores
            except ValueError:
                rating, valid = None, False
            if not valid:
                shown = workbook.text(cell(index))
                issues.add(f"{where}, {code}: {shown} isn't a rating level ({allowed})")
            elif rating is not None:
                row.ratings[code] = rating
        for code, index in found.notes.items():
            note = workbook.text(cell(index))
            if len(note) > MAX_NOTE:
                issues.add(f"{where}, {code} note: at most {MAX_NOTE:,} characters")
            elif note:
                row.notes[code] = note
                row.ratings.setdefault(code, None)
        for code, index in found.key_actions.items():
            value = workbook.text(cell(index))
            if not value:
                continue
            if value not in MARKS:
                issues.add(f"{where}, {code}: {value} isn't a mark (+, / or -)")
                continue
            row.marks[code] = (MARKS[value], None)
        for code, index in found.scores.items():
            try:
                score = workbook.number(cell(index))
            except ValueError:
                issues.add(f"{where}, {code} score: {workbook.text(cell(index))} isn't a number")
                continue
            if score is None:
                continue
            if code not in row.marks:
                issues.add(f"{where}, {code} score: a score needs a mark beside it")
                continue
            row.marks[code] = (row.marks[code][0], score)
        if not row.ratings and not row.marks:
            empty += 1
            continue
        if not row.email and not row.ref:
            issues.add(f"{where}: the row has ratings but no Email or Ref")
            continue
        rows.append(row)
    return found, rows, empty, issues


# ── importing ────────────────────────────────────────────────────────────────


def import_workbook(
    db: Connection, actor: dict[str, Any], content: bytes, *, filename: str, by: str
) -> dict[str, Any]:
    """Import a ratings workbook (see the module's docstring). Returns its report."""
    from app.services.integration import config  # integration builds on this module

    if config.rating_source(db) == "integration":
        raise Conflict(
            "Ratings come from integrating instrument results (Configure → Instruments): import"
            " instrument results instead, or switch the rating source back to imported ratings."
        )
    sheets = workbook.read(content, LABEL, (SHEET,))
    catalog = library.catalog(db)
    if not catalog.competencies:
        raise Unprocessable("Import the library first: ratings are matched to its codes.")
    scores = levels.scores(db)
    if not scores:
        raise Unprocessable(
            "Set the rating levels first (Configure → Rating levels, or the library workbook's"
            " Rating levels sheet)."
        )
    found, rows, empty, issues = parse(sheets, catalog, scores)
    if not rows and not issues:
        raise Unprocessable(f"{found.sheet} has no row with a rating, a mark or a note.")

    roster = db.execute("SELECT id, ref, email, level FROM trans_participants").fetchall()
    by_email = {row["email"]: row for row in roster if row["email"]}
    by_ref = {row["ref"]: row for row in roster}
    matched: dict[str, tuple[Row, dict[str, Any], str]] = {}
    unmatched = []
    for row in rows:
        participant, how = (by_email.get(row.email), "email") if row.email else (None, "")
        if participant is None and row.ref:
            participant, how = by_ref.get(row.ref), "ref"
        if participant is None:
            unmatched.append({"row": row.number, "email": row.email, "ref": row.ref})
            continue
        if participant["id"] in matched:
            first = matched[participant["id"]][0]
            issues.add(f"{row.where}: {participant['ref']} is on row {first.number} too")
            continue
        level = participant["level"]
        foreign = [code for code in row.ratings if code not in catalog.competencies.get(level, ())]
        foreign += [code for code in row.marks if code not in catalog.key_actions.get(level, ())]
        if foreign:
            issues.add(
                f"{row.where}: {participant['ref']} is assessed at level {level}, which has no"
                f" {', '.join(foreign)}"
            )
            continue
        matched[participant["id"]] = (row, participant, how)
    issues.raise_any()

    summary = {
        "sheet": found.sheet,
        "header_row": found.header_row,
        "columns": {
            "competencies": list(found.competencies),
            "notes": list(found.notes),
            "key_actions": list(found.key_actions),
            "scores": list(found.scores),
        },
        "rows": len(rows),
        "empty_rows": empty,
        "matched": len(matched),
        "unmatched": unmatched[:MAX_UNMATCHED],
        "unmatched_count": len(unmatched),
        "ratings": sum(
            1 for row, _, _ in matched.values() for v in row.ratings.values() if v is not None
        ),
        "marks": sum(len(row.marks) for row, _, _ in matched.values()),
        "notes": sum(len(row.notes) for row, _, _ in matched.values()),
    }
    participants = [
        {
            "row": row.number,
            "participant_id": participant["id"],
            "ref": participant["ref"],
            "matched_by": how,
            "ratings": sum(value is not None for value in row.ratings.values()),
            "marks": len(row.marks),
        }
        for row, participant, how in matched.values()
    ]
    if not matched:
        return {"import": None, **summary, "participants": []}

    import_id, now = uid(), stamp()
    name = workbook.text(filename)[:255] or "ratings.xlsx"
    sha = hashlib.sha256(content).hexdigest()
    db.execute(
        "INSERT INTO trans_rating_imports (id, source_file, source_sha256, imported_by,"
        " imported_at, summary) VALUES (?,?,?,?,?,?)",
        (import_id, name, sha, by, now, dumps(summary)),
    )
    ids = list(matched)
    for start in range(0, len(ids), BATCH):
        batch = ids[start : start + BATCH]
        marks = ",".join("?" for _ in batch)
        db.execute(f"DELETE FROM trans_competency_ratings WHERE participant_id IN ({marks})", batch)
        db.execute(f"DELETE FROM trans_key_action_marks WHERE participant_id IN ({marks})", batch)
    db.executemany(
        "INSERT INTO trans_competency_ratings (participant_id, competency_code, rating, note,"
        " import_id) VALUES (?,?,?,?,?)",
        [
            (pid, code, rating, row.notes.get(code), import_id)
            for pid, (row, _, _) in matched.items()
            for code, rating in row.ratings.items()
        ],
    )
    db.executemany(
        "INSERT INTO trans_key_action_marks (participant_id, key_action_code, mark, score,"
        " import_id) VALUES (?,?,?,?,?)",
        [
            (pid, code, mark, score, import_id)
            for pid, (row, _, _) in matched.items()
            for code, (mark, score) in row.marks.items()
        ],
    )
    refresh(db, ids, now)
    counts = {key: value for key, value in summary.items() if key != "unmatched"}
    audit.record(
        db,
        actor,
        f"narrative_ratings:{import_id}",
        "narrative.ratings_imported",
        {"source_file": name, "source_sha256": sha, "by": by, **counts},
    )
    record = {"id": import_id, "source_file": name, "imported_by": by, "imported_at": now}
    return {"import": record, **summary, "participants": participants}


def refresh(db: Connection, participant_ids: Sequence[str], now: str | None = None) -> list[str]:
    """Recompute the participants' input digests; those that changed get the next revision.
    Returns their ids."""
    now = now or stamp()
    changed = []
    for start in range(0, len(participant_ids), BATCH):
        batch = list(participant_ids[start : start + BATCH])
        marks = ",".join("?" for _ in batch)
        ratings: dict[str, dict[str, tuple[int | None, str | None]]] = {}
        for row in db.execute(
            "SELECT participant_id, competency_code, rating, note FROM trans_competency_ratings"
            f" WHERE participant_id IN ({marks}) ORDER BY participant_id, competency_code",
            batch,
        ).fetchall():
            ratings.setdefault(row["participant_id"], {})[row["competency_code"]] = (
                row["rating"],
                row["note"],
            )
        found: dict[str, dict[str, tuple[str, float | None]]] = {}
        for row in db.execute(
            "SELECT participant_id, key_action_code, mark, score FROM trans_key_action_marks"
            f" WHERE participant_id IN ({marks}) ORDER BY participant_id, key_action_code",
            batch,
        ).fetchall():
            score = None if row["score"] is None else float(row["score"])
            found.setdefault(row["participant_id"], {})[row["key_action_code"]] = (
                row["mark"],
                score,
            )
        for row in db.execute(
            f"SELECT id, level, input_digest FROM trans_participants WHERE id IN ({marks})", batch
        ).fetchall():
            digest = input_digest(
                row["level"], ratings.get(row["id"], {}), found.get(row["id"], {})
            )
            if digest != row["input_digest"]:
                db.execute(
                    "UPDATE trans_participants SET input_digest=?, revision=revision+1,"
                    " updated_at=? WHERE id=?",
                    (digest, now, row["id"]),
                )
                changed.append(row["id"])
    return changed


# ── imports ──────────────────────────────────────────────────────────────────


def imports(db: Connection) -> list[dict[str, Any]]:
    """Every ratings workbook import, newest first, with how many participants still have
    its rows (integration's row isn't one)."""
    holding = {
        row["import_id"]: row["participants"]
        for row in db.execute(
            "SELECT import_id, COUNT(DISTINCT participant_id) AS participants FROM ("
            " SELECT import_id, participant_id FROM trans_competency_ratings"
            " UNION SELECT import_id, participant_id FROM trans_key_action_marks"
            ") held GROUP BY import_id"
        ).fetchall()
    }
    return [
        {
            "id": row["id"],
            "source_file": row["source_file"],
            "source_sha256": row["source_sha256"],
            "imported_by": row["imported_by"],
            "imported_at": row["imported_at"],
            "participants": int(holding.get(row["id"], 0)),
            "summary": loads(row["summary"], {}),
        }
        for row in db.execute(
            "SELECT id, source_file, source_sha256, imported_by, imported_at, summary"
            " FROM trans_rating_imports WHERE kind='ratings' ORDER BY imported_at DESC, id"
        ).fetchall()
    ]


def delete_import(
    db: Connection, actor: dict[str, Any], import_id: str, *, by: str
) -> dict[str, Any]:
    """Delete an import and the ratings and marks it still holds. `by` is who did it."""
    found = db.execute(
        "SELECT id, source_file, kind FROM trans_rating_imports WHERE id=?", (import_id,)
    ).fetchone()
    if found is None:
        raise NotFound("No such ratings import.")
    if found["kind"] != "ratings":
        raise Conflict(
            "Integration holds these ratings: they change with the instrument results, or go"
            " when the rating source is switched back to imported ratings."
        )
    affected = [
        row["participant_id"]
        for row in db.execute(
            "SELECT participant_id FROM trans_competency_ratings WHERE import_id=?"
            " UNION SELECT participant_id FROM trans_key_action_marks WHERE import_id=?",
            (import_id, import_id),
        ).fetchall()
    ]
    db.execute("DELETE FROM trans_competency_ratings WHERE import_id=?", (import_id,))
    db.execute("DELETE FROM trans_key_action_marks WHERE import_id=?", (import_id,))
    db.execute("DELETE FROM trans_rating_imports WHERE id=?", (import_id,))
    refresh(db, affected)
    audit.record(
        db,
        actor,
        f"narrative_ratings:{import_id}",
        "narrative.ratings_import_deleted",
        {"by": by, "source_file": found["source_file"], "participants": len(affected)},
    )
    return {"id": import_id, "participants": len(affected)}
