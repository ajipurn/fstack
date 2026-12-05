"""Instrument results: what each instrument gave each participant, per key action (or per
competency, for an instrument of competency scope), from a workbook or from code (`write`,
the way an automated assessor adds its results).

The workbook has a sheet per instrument, titled with its code (in any case); other sheets
are not read. A sheet's header row is the first of its first rows with an Email or a Ref
column; a column headed by a key action code (a competency code, for an instrument of
competency scope) holds that result, and `<code> note` a note beside it. When the header
row has no code, the codes may be on the row just above it. A cell holds:

- a colour instrument's colour: green, yellow or red (`+`, `/` and `-` read as those);
- a level instrument's level, a whole number in its range;
- a score instrument's score, from −1 to 1;
- or the reason there is none: `not rated`, `not assessed` or `flagged`.

An empty cell is no result. A row without any result is skipped; one with them names its
participant by Email (in any case) else Ref. Each participant matched on a sheet has all
their results of that instrument replaced by the row's. Rows that match nobody are
reported, never added. A wrong cell, a participant on two rows of a sheet, or a code their
level doesn't have refuses the whole import with one 422 naming the rows. The import keeps
its file, reviewer and time; deleting it deletes the results it still holds. Integration
is recomputed for every participant whose results changed.

Spec: docs/integration.md §5.
"""

import hashlib
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from app.core.exceptions import NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection
from app.services import audit
from app.services.integration import compute, config
from app.services.integration.rules import Instrument, Result
from app.services.narratives import library, workbook
from app.services.narratives.library import Catalog
from app.services.narratives.workbook import HEADER_ROWS, Issues, Sheet

LABEL = "instrument results workbook"
REASONS = {"not rated": "not_rated", "not assessed": "not_assessed", "flagged": "flagged"}
COLOURS = {
    "green": "green", "yellow": "yellow", "red": "red",
    "+": "green", "/": "yellow", "-": "red", "−": "red", "–": "red",
}  # fmt: skip
MAX_NOTE = 1000
MAX_UNMATCHED = 200  # listed in a report; the count is always whole
NOTE = re.compile(r"(.+?)\s+note", re.IGNORECASE)
BATCH = 500


@dataclass(frozen=True)
class Layout:
    sheet: str
    instrument: str
    header_row: int
    email: int | None
    ref: int | None
    targets: dict[str, int]  # code → column
    notes: dict[str, int]


@dataclass
class Row:
    where: str
    number: int
    email: str | None
    ref: str | None
    results: dict[str, Result] = field(default_factory=dict)


@dataclass(frozen=True)
class Entry:
    """One result to write: what `write` takes."""

    participant_id: str
    instrument: str
    target: str
    result: Result


def targets(instrument: Instrument, catalog: Catalog, level: str | None = None) -> tuple[str, ...]:
    """The codes an instrument's results name: key actions, or competencies for one of
    competency scope (of `level`, else of every level)."""
    source = catalog.competencies if instrument.scope == "competency" else catalog.key_actions
    if level is not None:
        return source.get(level, ())
    return tuple(dict.fromkeys(code for codes in source.values() for code in codes))


def describe(instrument: Instrument) -> str:
    if instrument.kind == "colour":
        return "green, yellow or red"
    if instrument.kind == "level":
        return f"a whole number from {instrument.level_min} to {instrument.level_max}"
    return "a number from -1 to 1"


def cell(instrument: Instrument, value: Any) -> Result | str | None:
    """A cell's result, None when empty, or what is wrong with it."""
    text = workbook.text(value)
    if not text:
        return None
    if (reason := REASONS.get(workbook.label(value))) is not None:
        return Result(reason=reason)
    wanted = f"{describe(instrument)}, or not rated, not assessed or flagged"
    if instrument.kind == "colour":
        colour = COLOURS.get(text.casefold())
        return Result(colour=colour) if colour else f"{text} isn't {wanted}"
    try:
        number = workbook.number(value)
    except ValueError:
        return f"{text} isn't {wanted}"
    assert number is not None
    if instrument.kind == "level":
        assert instrument.level_min is not None and instrument.level_max is not None
        if not number.is_integer() or not instrument.level_min <= number <= instrument.level_max:
            return f"{text} isn't {wanted}"
        return Result(value=float(int(number)))
    if not -1 <= number <= 1:
        return f"{text} isn't {wanted}"
    return Result(value=number)


# ── reading the workbook ─────────────────────────────────────────────────────


def layout(sheet: Sheet, instrument: Instrument, codes: Sequence[str]) -> Layout:
    known = set(codes)
    previous: tuple[int, tuple[Any, ...]] | None = None
    for number, values in sheet.rows:
        if number > HEADER_ROWS:
            break
        labels = [workbook.label(value) for value in values]
        if "email" not in labels and "ref" not in labels:
            previous = (number, values)
            continue
        email, ref = (_once(sheet, labels, name) for name in ("email", "ref"))
        found = _codes(sheet, values, known)
        if not found[0] and previous and previous[0] == number - 1:
            found = _codes(sheet, previous[1], known)
        if not found[0]:
            what = "competency" if instrument.scope == "competency" else "key action"
            raise Unprocessable(
                f"{sheet.title} has no column headed by a {what} code of the library: an"
                f" instrument of {instrument.scope.replace('_', ' ')} scope names its columns"
                f" by {what} codes."
            )
        return Layout(sheet.title, instrument.code, number, email, ref, *found)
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


def _codes(
    sheet: Sheet, values: Sequence[Any], known: set[str]
) -> tuple[dict[str, int], dict[str, int]]:
    columns: dict[str, int] = {}
    notes: dict[str, int] = {}
    for index, value in enumerate(values):
        text = " ".join(workbook.text(value).split())
        note = NOTE.fullmatch(text)
        if text.upper() in known:
            kind, code, heading = columns, text.upper(), text.upper()
        elif note and note[1].upper() in known:
            kind, code, heading = notes, note[1].upper(), f"{note[1].upper()} note"
        else:
            continue
        if code in kind:
            raise Unprocessable(
                f"{sheet.title} has two {heading} columns ({workbook.column(kind[code])} and"
                f" {workbook.column(index)}): keep one."
            )
        kind[code] = index
    for code, index in notes.items():
        if code not in columns:
            raise Unprocessable(
                f"{sheet.title} has a {code} note column ({workbook.column(index)}) but no"
                f" {code} column."
            )
    return columns, notes


def parse(
    sheet: Sheet, instrument: Instrument, codes: Sequence[str]
) -> tuple[Layout, list[Row], int, Issues]:
    """The layout, the rows that hold a result, how many rows were empty, and the problems
    found in the cells."""
    found = layout(sheet, instrument, codes)
    issues = Issues()
    rows, empty = [], 0
    for number, values in sheet.rows:
        if number <= found.header_row:
            continue
        where = f"{sheet.title} row {number}"
        row = Row(
            where,
            number,
            workbook.text(workbook.cell(values, found.email)).casefold() or None,
            workbook.text(workbook.cell(values, found.ref)) or None,
        )
        for code, index in found.targets.items():
            result = cell(instrument, workbook.cell(values, index))
            note = workbook.text(workbook.cell(values, found.notes.get(code)))
            if isinstance(result, str):
                issues.add(f"{where}, {code}: {result}")
                continue
            if len(note) > MAX_NOTE:
                issues.add(f"{where}, {code} note: at most {MAX_NOTE:,} characters")
                continue
            if result is None:
                if note:
                    issues.add(f"{where}, {code} note: a note needs a result beside it")
                continue
            row.results[code] = Result(result.value, result.colour, result.reason, note or None)
        if not row.results:
            empty += 1
            continue
        if not row.email and not row.ref:
            issues.add(f"{where}: the row has results but no Email or Ref")
            continue
        rows.append(row)
    return found, rows, empty, issues


# ── importing ────────────────────────────────────────────────────────────────


def import_workbook(
    db: Connection, actor: dict[str, Any], content: bytes, *, filename: str, by: str
) -> dict[str, Any]:
    """Import an instrument results workbook (see the module's docstring). Returns its report."""
    known = {instrument.code: instrument for instrument in config.instruments(db)}
    if not known:
        raise Unprocessable("Add the instruments first (Configure → Instruments).")
    catalog = library.catalog(db)
    if not catalog.competencies:
        raise Unprocessable("Import the library first: results are matched to its codes.")
    sheets = workbook.read(content, LABEL, tuple(known))
    chosen = []
    for title, sheet in sheets.items():
        code = next((c for c in known if workbook.label(c) == workbook.label(title)), None)
        if code is not None:
            chosen.append((known[code], sheet))
    if not chosen:
        raise Unprocessable(
            f"No sheet is named after an instrument ({', '.join(known)}): title each sheet"
            " with the code of the instrument whose results it holds."
        )
    issues = Issues()
    parsed = []
    for instrument, sheet in chosen:
        found, rows, empty, problems = parse(sheet, instrument, targets(instrument, catalog))
        issues.found += problems.found
        parsed.append((instrument, found, rows, empty))
    if not any(rows for _, _, rows, _ in parsed) and not issues:
        raise Unprocessable("No sheet has a row with a result.")

    roster = db.execute("SELECT id, ref, email, level FROM trans_participants").fetchall()
    by_email = {row["email"]: row for row in roster if row["email"]}
    by_ref = {row["ref"]: row for row in roster}
    entries: list[Entry] = []
    unmatched: list[dict[str, Any]] = []
    sheets_report = []
    people: dict[str, dict[str, Any]] = {}
    for instrument, found, rows, empty in parsed:
        matched: dict[str, Row] = {}
        for row in rows:
            participant, how = (by_email.get(row.email), "email") if row.email else (None, "")
            if participant is None and row.ref:
                participant, how = by_ref.get(row.ref), "ref"
            if participant is None:
                unmatched.append(
                    {"sheet": found.sheet, "row": row.number, "email": row.email, "ref": row.ref}
                )
                continue
            if participant["id"] in matched:
                first = matched[participant["id"]]
                issues.add(f"{row.where}: {participant['ref']} is on row {first.number} too")
                continue
            own = set(targets(instrument, catalog, participant["level"]))
            if foreign := [code for code in row.results if code not in own]:
                issues.add(
                    f"{row.where}: {participant['ref']} is assessed at level"
                    f" {participant['level']}, which has no {', '.join(foreign)}"
                )
                continue
            matched[participant["id"]] = row
            person = people.setdefault(
                participant["id"],
                {"participant_id": participant["id"], "ref": participant["ref"],
                 "matched_by": how, "instruments": []},
            )  # fmt: skip
            person["instruments"].append(instrument.code)
            entries += [
                Entry(participant["id"], instrument.code, code, result)
                for code, result in row.results.items()
            ]
        values = [r for row in matched.values() for r in row.results.values()]
        sheets_report.append(
            {
                "sheet": found.sheet,
                "instrument": instrument.code,
                "header_row": found.header_row,
                "columns": list(found.targets),
                "notes": list(found.notes),
                "rows": len(rows),
                "empty_rows": empty,
                "matched": len(matched),
                "results": sum(r.reason is None for r in values),
                "reasons": sum(r.reason is not None for r in values),
            }
        )
    issues.raise_any()
    summary = {
        "sheets": sheets_report,
        "matched": len(people),
        "unmatched": unmatched[:MAX_UNMATCHED],
        "unmatched_count": len(unmatched),
    }
    if not people:
        return {"import": None, **summary, "participants": [], "status": {}}
    replaced = [(pid, code) for pid, person in people.items() for code in person["instruments"]]
    record = write(
        db,
        actor,
        entries,
        replace=replaced,
        source_file=workbook.text(filename)[:255] or "results.xlsx",
        source_sha256=hashlib.sha256(content).hexdigest(),
        by=by,
        summary=summary,
    )
    status = compute.state(db, list(people))
    counts: dict[str, int] = {}
    for found in status.values():
        counts[found["status"]] = counts.get(found["status"], 0) + 1
    return {
        "import": record,
        **summary,
        "participants": [
            {**person, "status": status.get(pid, {}).get("status")}
            for pid, person in people.items()
        ],
        "status": counts,
    }


def write(
    db: Connection,
    actor: dict[str, Any],
    entries: Sequence[Entry],
    *,
    replace: Sequence[tuple[str, str]],
    source_file: str,
    by: str,
    source_sha256: str = "",
    summary: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Store results as one import: every result of each (participant, instrument) in
    `replace` is replaced by `entries`' (which must be among them). Recomputes integration
    for those participants. Returns the import's record. An automated assessor calls this
    with its run as `source_file`."""
    pairs = set(replace)
    if stray := [e for e in entries if (e.participant_id, e.instrument) not in pairs]:
        raise ValueError(f"{len(stray)} results are outside `replace`")
    import_id, now = uid(), stamp()
    found = dict(summary or {"results": len(entries)})
    db.execute(
        "INSERT INTO trans_instrument_imports (id, source_file, source_sha256, imported_by,"
        " imported_at, summary) VALUES (?,?,?,?,?,?)",
        (import_id, source_file, source_sha256, by, now, dumps(found)),
    )
    db.executemany(
        "DELETE FROM trans_instrument_results WHERE participant_id=? AND instrument_code=?",
        sorted(pairs),
    )
    db.executemany(
        "INSERT INTO trans_instrument_results (participant_id, instrument_code, target_code,"
        " value, colour, reason, note, import_id) VALUES (?,?,?,?,?,?,?,?)",
        [
            (e.participant_id, e.instrument, e.target, e.result.value, e.result.colour,
             e.result.reason, e.result.note, import_id)
            for e in entries
        ],
    )  # fmt: skip
    ids = list(dict.fromkeys(pid for pid, _ in sorted(pairs)))
    compute.refresh(db, participant_ids=ids, by=by)
    counts = {key: value for key, value in found.items() if key != "unmatched"}
    audit.record(
        db,
        actor,
        f"instrument_results:{import_id}",
        "integration.results_imported",
        {"source_file": source_file, "source_sha256": source_sha256, "by": by,
         "participants": len(ids), **counts},
    )  # fmt: skip
    return {"id": import_id, "source_file": source_file, "imported_by": by, "imported_at": now}


# ── imports ──────────────────────────────────────────────────────────────────


def imports(db: Connection) -> list[dict[str, Any]]:
    """Every results import, newest first, with how many participants still hold its rows."""
    holding = {
        row["import_id"]: (row["participants"], row["results"])
        for row in db.execute(
            "SELECT import_id, COUNT(DISTINCT participant_id) AS participants,"
            " COUNT(*) AS results FROM trans_instrument_results GROUP BY import_id"
        ).fetchall()
    }
    return [
        {
            "id": row["id"],
            "source_file": row["source_file"],
            "source_sha256": row["source_sha256"],
            "imported_by": row["imported_by"],
            "imported_at": row["imported_at"],
            "participants": int(holding.get(row["id"], (0, 0))[0]),
            "results": int(holding.get(row["id"], (0, 0))[1]),
            "summary": loads(row["summary"], {}),
        }
        for row in db.execute(
            "SELECT id, source_file, source_sha256, imported_by, imported_at, summary"
            " FROM trans_instrument_imports ORDER BY imported_at DESC, id"
        ).fetchall()
    ]


def delete_import(
    db: Connection, actor: dict[str, Any], import_id: str, *, by: str
) -> dict[str, Any]:
    """Delete an import and the results it still holds, and recompute their participants."""
    found = db.execute(
        "SELECT id, source_file FROM trans_instrument_imports WHERE id=?", (import_id,)
    ).fetchone()
    if found is None:
        raise NotFound("No such results import.")
    affected = [
        row["participant_id"]
        for row in db.execute(
            "SELECT DISTINCT participant_id FROM trans_instrument_results WHERE import_id=?",
            (import_id,),
        ).fetchall()
    ]
    db.execute("DELETE FROM trans_instrument_results WHERE import_id=?", (import_id,))
    db.execute("DELETE FROM trans_instrument_imports WHERE id=?", (import_id,))
    compute.refresh(db, participant_ids=affected, by=by)
    audit.record(
        db,
        actor,
        f"instrument_results:{import_id}",
        "integration.results_import_deleted",
        {"by": by, "source_file": found["source_file"], "participants": len(affected)},
    )
    return {"id": import_id, "participants": len(affected)}


def template(db: Connection) -> bytes:
    """A workbook to fill in: a sheet per instrument with its codes as columns (a
    `<code> note` column may be added beside any), and a row per participant."""
    catalog = library.catalog(db)
    people = db.execute(
        "SELECT ref, email, name FROM trans_participants ORDER BY level, ref"
    ).fetchall()
    sheets = {}
    for instrument in config.instruments(db):
        codes = targets(instrument, catalog)
        header = ["Ref", "Email", "Name", *codes]
        sheets[instrument.code] = [
            header,
            *[[p["ref"], p["email"] or "", p["name"]] for p in people],
        ]
    if not sheets:
        raise Unprocessable("Add the instruments first (Configure → Instruments).")
    return workbook.write(sheets)
