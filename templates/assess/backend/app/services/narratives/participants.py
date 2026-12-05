"""Participants (trans_participants): the roster ratings are matched against.

Each has a ref (the assessment's own id), an email (optional, lower case, how a ratings
workbook finds them first), a name (shown in the dashboard and exports, never sent to a
model) and the library level they are assessed at. They come from a roster workbook (sheet
Participants, else the first: Ref, Email, Name, Level; a sample: GET
/api/narratives/samples/roster) or are added one at a time.

A roster import adds the refs it doesn't know and updates the others; participants it
doesn't list stay. A participant with ratings or instrument results keeps their level: move
one by deleting those imports first. The list shows each participant's coverage: how many
of their level's competencies have a rating and key actions a mark, and which import those
came from (`integration` when integration published them).

Spec: docs/narratives.md §5.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.core.exceptions import Conflict, NotFound, Unprocessable
from app.core.utils import stamp, uid
from app.db.session import Connection
from app.services import audit
from app.services.narratives import library, workbook
from app.services.narratives.workbook import Issues, Sheet

LABEL = "roster workbook"
SHEET = "Participants"
COLUMNS = ("Ref", "Email", "Name", "Level")
REF = re.compile(r"\S(?:.{0,78}\S)?")
EMAIL = re.compile(r"[^@\s]+@[^@\s]+")
ENTITY = "narrative_participants"
SELECT = (
    "SELECT id, ref, email, name, level, input_digest, revision, created_by, created_at,"
    " updated_at FROM trans_participants"
)


@dataclass(frozen=True)
class Entry:
    ref: str
    email: str | None
    name: str
    level: str


def problems(entry: Entry) -> list[str]:
    """What is wrong with one participant on its own."""
    found = []
    if not REF.fullmatch(entry.ref):
        found.append("the ref must be 1 to 80 characters")
    if entry.email is not None and (len(entry.email) > 320 or not EMAIL.fullmatch(entry.email)):
        found.append(f"{entry.email} isn't an email address")
    if not 1 <= len(entry.name) <= 255:
        found.append("the name must be 1 to 255 characters")
    if not entry.level:
        found.append("the level is empty")
    return found


def entry(ref: str, email: str | None, name: str, level: str) -> Entry:
    """An Entry as stored: trimmed, the email in lower case."""
    email = (email or "").strip().casefold() or None
    return Entry(ref.strip(), email, name.strip(), level.strip())


# ── the roster workbook ──────────────────────────────────────────────────────


def read(content: bytes) -> list[tuple[str, Entry]]:
    return parse(workbook.read(content, LABEL, (SHEET,)))


def parse(sheets: Mapping[str, Sheet]) -> list[tuple[str, Entry]]:
    """(where, entry) for each row of the roster. Problems are one 422 naming the rows."""
    sheet = workbook.find(sheets, SHEET) or next(iter(sheets.values()), None)
    if sheet is None:
        raise Unprocessable(f"The {LABEL} has no sheet.")
    at, columns = workbook.header(sheet, COLUMNS, COLUMNS)
    issues = Issues()
    found = []
    for number, values in sheet.rows:
        if number <= at:
            continue
        where = f"{sheet.title} row {number}"

        def cell(name: str, values: tuple[Any, ...] = values) -> str:
            return workbook.text(workbook.cell(values, columns[name]))

        row = entry(cell("Ref"), cell("Email"), cell("Name"), cell("Level"))
        wrong = problems(row)
        for problem in wrong:
            issues.add(f"{where}: {problem}")
        if not wrong:
            found.append((where, row))
    if not found and not issues:
        issues.add(f"{sheet.title} lists no participants")
    issues.raise_any()
    return found


def import_workbook(
    db: Connection, actor: dict[str, Any], content: bytes, *, filename: str, by: str
) -> dict[str, Any]:
    return import_roster(db, actor, read(content), source_file=filename, by=by)


def import_roster(
    db: Connection,
    actor: dict[str, Any],
    rows: Sequence[tuple[str, Entry]],
    *,
    source_file: str,
    by: str,
) -> dict[str, Any]:
    """Add the refs the roster doesn't know yet and update the others, all or nothing."""
    catalog = library.catalog(db)
    stored = {row["ref"]: row for row in _all(db)}
    by_email = {row["email"]: row["ref"] for row in stored.values() if row["email"]}
    rated = _rated(db)
    issues = Issues()
    refs: dict[str, str] = {}
    emails: dict[str, str] = {}
    wanted: list[Entry] = []
    for where, row in rows:
        level = catalog.level_of(row.level)
        if level is None:
            issues.add(f"{where}: level {row.level} has no library: import the library first")
            continue
        row = Entry(row.ref, row.email, row.name, level)
        if row.ref in refs:
            issues.add(f"{where}: {row.ref} is on {refs[row.ref]} too")
            continue
        refs[row.ref] = where
        if row.email:
            if row.email in emails:
                issues.add(f"{where}: {row.email} is on {emails[row.email]} too")
                continue
            emails[row.email] = where
        before = stored.get(row.ref)
        if before and before["level"] != level and before["id"] in rated:
            issues.add(
                f"{where}: {row.ref} has ratings or instrument results for level"
                f" {before['level']}: delete those imports before moving them to {level}"
            )
            continue
        wanted.append(row)
    listed = {row.ref for row in wanted}
    for row in wanted:
        owner = by_email.get(row.email) if row.email else None
        if owner and owner != row.ref and owner not in listed:
            issues.add(f"{refs[row.ref]}: {row.email} is {owner}'s already")
    issues.raise_any()

    now = stamp()
    added, updated = [], []
    # Emails that move between listed participants are cleared first, so none is held twice.
    moving = [
        stored[row.ref]["id"]
        for row in wanted
        if row.ref in stored and stored[row.ref]["email"] != row.email
    ]
    for participant_id in moving:
        db.execute("UPDATE trans_participants SET email=NULL WHERE id=?", (participant_id,))
    for row in wanted:
        before = stored.get(row.ref)
        if before is None:
            _insert(db, row, by, now)
            added.append(row.ref)
        elif (before["email"], before["name"], before["level"]) != (row.email, row.name, row.level):
            db.execute(
                "UPDATE trans_participants SET email=?, name=?, level=?, updated_at=? WHERE id=?",
                (row.email, row.name, row.level, now, before["id"]),
            )
            updated.append(row.ref)
    report = {
        "source_file": source_file,
        "rows": len(rows),
        "added": added,
        "updated": updated,
        "unchanged": len(wanted) - len(added) - len(updated),
    }
    if added or updated:
        audit.record(db, actor, ENTITY, "narrative.roster_imported", {**report, "by": by})
    return report


def add(db: Connection, actor: dict[str, Any], row: Entry, *, by: str) -> dict[str, Any]:
    """One participant typed in the dashboard."""
    if wrong := problems(row):
        raise Unprocessable("; ".join(wrong) + ".")
    level = library.catalog(db).level_of(row.level)
    if level is None:
        raise Unprocessable(f"Level {row.level} has no library: import the library first.")
    if db.execute("SELECT 1 FROM trans_participants WHERE ref=?", (row.ref,)).fetchone():
        raise Conflict(f"{row.ref} is a participant already.")
    if (
        row.email
        and db.execute("SELECT 1 FROM trans_participants WHERE email=?", (row.email,)).fetchone()
    ):
        raise Conflict(f"{row.email} is another participant's email.")
    participant_id = _insert(db, Entry(row.ref, row.email, row.name, level), by, stamp())
    audit.record(
        db,
        actor,
        f"narrative_participant:{participant_id}",
        "narrative.participant_added",
        {"ref": row.ref, "by": by},
    )
    return get(db, participant_id)


def _insert(db: Connection, row: Entry, by: str, now: str) -> str:
    participant_id = uid()
    db.execute(
        "INSERT INTO trans_participants (id, ref, email, name, level, input_digest, revision,"
        " created_by, created_at, updated_at) VALUES (?,?,?,?,?,NULL,1,?,?,?)",
        (participant_id, row.ref, row.email, row.name, row.level, by, now, now),
    )
    return participant_id


def _all(db: Connection) -> list[dict[str, Any]]:
    return [dict(row) for row in db.execute(f"{SELECT} ORDER BY level, ref").fetchall()]


def _rated(db: Connection) -> set[str]:
    """Participants with any rating, mark or instrument result."""
    return {
        row["participant_id"]
        for row in db.execute(
            "SELECT participant_id FROM trans_competency_ratings"
            " UNION SELECT participant_id FROM trans_key_action_marks"
            " UNION SELECT participant_id FROM trans_instrument_results"
        ).fetchall()
    }


# ── the list ─────────────────────────────────────────────────────────────────


def listing(db: Connection, level: str | None = None) -> list[dict[str, Any]]:
    """Every participant (of `level`) with their coverage."""
    rows = [row for row in _all(db) if level is None or row["level"].casefold() == level.casefold()]
    found = coverage(db, rows)
    return [{**row, **found[row["id"]]} for row in rows]


def get(db: Connection, participant_id: str) -> dict[str, Any]:
    row = db.execute(f"{SELECT} WHERE id=?", (participant_id,)).fetchone()
    if row is None:
        raise NotFound("No such participant.")
    return {**row, **coverage(db, [row])[participant_id]}


def coverage(db: Connection, rows: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    """For each participant: their level's competencies with a rating and key actions with a
    mark (and the codes still missing), and the ratings import those came from."""
    catalog = library.catalog(db)
    rated: dict[str, set[str]] = {}
    marked: dict[str, set[str]] = {}
    imported: dict[str, str] = {}
    for row in db.execute(
        "SELECT participant_id, competency_code, rating, import_id FROM trans_competency_ratings"
    ).fetchall():
        imported[row["participant_id"]] = row["import_id"]
        if row["rating"] is not None:
            rated.setdefault(row["participant_id"], set()).add(row["competency_code"])
    for row in db.execute(
        "SELECT participant_id, key_action_code, import_id FROM trans_key_action_marks"
    ).fetchall():
        imported[row["participant_id"]] = row["import_id"]
        marked.setdefault(row["participant_id"], set()).add(row["key_action_code"])
    imports = {
        row["id"]: {
            "id": row["id"],
            "source_file": row["source_file"],
            "imported_by": row["imported_by"],
            "imported_at": row["imported_at"],
        }
        for row in db.execute(
            "SELECT id, source_file, imported_by, imported_at FROM trans_rating_imports"
        ).fetchall()
    }
    out = {}
    for row in rows:
        competencies = catalog.competencies.get(row["level"], ())
        key_actions = catalog.key_actions.get(row["level"], ())
        have = rated.get(row["id"], set())
        marks = marked.get(row["id"], set())
        out[row["id"]] = {
            "coverage": {
                "competencies": {
                    "rated": sum(code in have for code in competencies),
                    "total": len(competencies),
                    "missing": [code for code in competencies if code not in have],
                },
                "key_actions": {
                    "marked": sum(code in marks for code in key_actions),
                    "total": len(key_actions),
                    "missing": [code for code in key_actions if code not in marks],
                },
            },
            "ratings_import": imports.get(imported.get(row["id"], "")),
        }
    return out
