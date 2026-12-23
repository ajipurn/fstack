"""Evals: does a prompt answer well, and does a new version or another model answer better?

An eval is a set of cases for one prompt, each a value for its variables and, if you like,
the answer you expect, and the checks an answer has to pass (schemas.Check): ones code makes
(checks.py) and ones a model does (judge.py). A run of it (trials.py) answers every case with
up to four candidates, a prompt version on a model each, and grades the answers.
"""

import csv
import io
from pathlib import Path
from typing import Any

from app.core.exceptions import Conflict, NotFound, Unprocessable
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection
from app.features.evals import trials
from app.features.evals.schemas import MAX_CASES, CaseWrite, EvalCreate, EvalUpdate
from app.llm.output import names
from app.services import audit, prompts

# How much of each of a case's texts its row in the list shows.
PREVIEW = 200
# A file's columns that aren't variables. No variable's name has a space.
NAME_COLUMN, EXPECTED_COLUMN = "case name", "expected answer"


def _row(db: Connection, set_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM master_eval_sets WHERE id=?", (set_id,)).fetchone()
    if not row:
        raise NotFound("Eval not found.")
    return {**row, "checks": loads(row["checks"], [])}


def list_sets(db: Connection) -> list[dict[str, Any]]:
    rows = db.execute(
        "SELECT s.id, s.prompt_key, s.name, s.description, s.updated_at, p.name AS prompt_name,"
        " (SELECT COUNT(*) FROM master_eval_cases c WHERE c.set_id=s.id) AS cases,"
        " (SELECT COUNT(*) FROM trans_eval_runs r WHERE r.set_id=s.id) AS runs,"
        " (SELECT MAX(created_at) FROM trans_eval_runs r WHERE r.set_id=s.id) AS last_run_at"
        " FROM master_eval_sets s LEFT JOIN master_prompts p ON p.`key`=s.prompt_key"
        " ORDER BY s.name"
    ).fetchall()
    return [dict(row) for row in rows]


def get(db: Connection, set_id: str) -> dict[str, Any]:
    """The eval, with its prompt's versions, newest first: what its cases can fill in and
    what a run can compare."""
    item = _row(db, set_id)
    prompt = prompts.get_prompt_row(db, item["prompt_key"])
    versions = db.execute(
        "SELECT id, version, status, note, variables FROM master_prompt_versions"
        " WHERE prompt_key=? ORDER BY version DESC",
        (item["prompt_key"],),
    ).fetchall()
    item["prompt"] = {
        "name": prompt["name"],
        "active_version_id": prompt["active_version_id"],
        "versions": [{**v, "variables": loads(v["variables"], [])} for v in versions],
    }
    return item


def create(db: Connection, actor: dict[str, Any], body: EvalCreate) -> dict[str, Any]:
    prompts.get_prompt_row(db, body.prompt_key)
    set_id, now = uid(), stamp()
    db.execute(
        "INSERT INTO master_eval_sets (id, prompt_key, name, description, checks, revision,"
        " created_by, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?)",
        (
            set_id,
            body.prompt_key,
            body.name,
            body.description,
            dumps([check.model_dump() for check in body.checks]),
            actor["id"],
            now,
            now,
        ),
    )
    audit.record(db, actor, f"eval:{set_id}", "eval.created", {"prompt": body.prompt_key})
    return get(db, set_id)


def update(db: Connection, actor: dict[str, Any], set_id: str, body: EvalUpdate) -> dict[str, Any]:
    _row(db, set_id)
    changed = db.execute(
        "UPDATE master_eval_sets SET name=?, description=?, checks=?, revision=revision+1,"
        " updated_at=? WHERE id=? AND revision=?",
        (
            body.name,
            body.description,
            dumps([check.model_dump() for check in body.checks]),
            stamp(),
            set_id,
            body.revision,
        ),
    ).rowcount
    if not changed:
        raise Conflict("This eval was changed elsewhere. Reload to continue.")
    audit.record(db, actor, f"eval:{set_id}", "eval.updated")
    return get(db, set_id)


def delete(db: Connection, actor: dict[str, Any], set_id: str) -> None:
    """The eval goes with its cases and runs, the ones still going cancelled first; their
    model calls stay in Usage."""
    row = _row(db, set_id)
    trials.stop_all(db, set_id)
    db.execute("DELETE FROM master_eval_sets WHERE id=?", (set_id,))
    audit.record(db, actor, f"eval:{set_id}", "eval.deleted", {"name": row["name"]})


# ── cases ────────────────────────────────────────────────────────────────────


def _case(row: dict[str, Any]) -> dict[str, Any]:
    return {**row, "variables": loads(row["variables"], {})}


def list_cases(db: Connection, set_id: str) -> list[dict[str, Any]]:
    """The eval's cases in their order, each text cut to its first PREVIEW characters."""
    _row(db, set_id)
    rows = db.execute(
        "SELECT id, position, name, variables, expected FROM master_eval_cases"
        " WHERE set_id=? ORDER BY position",
        (set_id,),
    ).fetchall()
    return [
        {
            **case,
            "variables": {name: text[:PREVIEW] for name, text in case["variables"].items()},
            "expected": case["expected"][:PREVIEW],
        }
        for case in map(_case, rows)
    ]


def get_case(db: Connection, set_id: str, case_id: str) -> dict[str, Any]:
    row = db.execute(
        "SELECT id, position, name, variables, expected FROM master_eval_cases"
        " WHERE id=? AND set_id=?",
        (case_id, set_id),
    ).fetchone()
    if not row:
        raise NotFound("Case not found.")
    return _case(row)


def add_cases(db: Connection, set_id: str, cases: list[CaseWrite]) -> list[str]:
    """The new cases' ids, after the ones there."""
    # The eval's row, held till commit: two people adding at once would take the same places.
    if not db.execute(
        "UPDATE master_eval_sets SET updated_at=? WHERE id=?", (stamp(), set_id)
    ).rowcount:
        raise NotFound("Eval not found.")
    there = db.execute(
        "SELECT COUNT(*) AS n, MAX(position) AS last FROM master_eval_cases WHERE set_id=?",
        (set_id,),
    ).fetchone()
    if there["n"] + len(cases) > MAX_CASES:
        raise Unprocessable(
            f"An eval holds {MAX_CASES} cases at most: it has {there['n']}, and this would add"
            f" {len(cases)}."
        )
    now, first = stamp(), (there["last"] or 0) + 1
    rows = [
        (uid(), set_id, position, case.name, dumps(case.variables), case.expected, now, now)
        for position, case in enumerate(cases, first)
    ]
    db.executemany(
        "INSERT INTO master_eval_cases (id, set_id, position, name, variables, expected,"
        " created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        rows,
    )
    return [row[0] for row in rows]


def update_case(db: Connection, set_id: str, case_id: str, body: CaseWrite) -> dict[str, Any]:
    get_case(db, set_id, case_id)
    db.execute(
        "UPDATE master_eval_cases SET name=?, variables=?, expected=?, updated_at=? WHERE id=?",
        (body.name, dumps(body.variables), body.expected, stamp(), case_id),
    )
    return get_case(db, set_id, case_id)


def delete_cases(db: Connection, set_id: str, ids: list[str]) -> None:
    """Runs keep the cases they started with."""
    marks = ",".join("?" * len(ids))
    db.execute(f"DELETE FROM master_eval_cases WHERE set_id=? AND id IN ({marks})", (set_id, *ids))


def import_cases(db: Connection, set_id: str, path: Path) -> int:
    """The cases of a CSV file: a column per variable, and `case name` and `expected answer`
    if it has them. All of them, or none when anything in the file is off."""
    item = get(db, set_id)
    known = {name for version in item["prompt"]["versions"] for name in version["variables"]}
    cases = read_cases(path, known)
    add_cases(db, set_id, cases)
    return len(cases)


def read_cases(path: Path, variables: set[str]) -> list[CaseWrite]:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        raise Unprocessable("The file isn't UTF-8. In Excel, save it as “CSV UTF-8”.") from None
    text = text.lstrip()
    first = text.partition("\n")[0]
    # Excel separates with semicolons where a comma is the decimal mark.
    delimiter = max(",;\t", key=first.count)
    # Strict: a quote that never closes would make one case of all the rows after it.
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    rows: list[list[str]] = []
    try:
        for row in reader:
            if any(cell.strip() for cell in row):
                rows.append(row)
            if len(rows) > MAX_CASES + 1:
                raise Unprocessable(f"An eval holds {MAX_CASES} cases at most: this file has more.")
    except csv.Error as invalid:
        raise Unprocessable(
            f"The file isn't CSV at line {reader.line_num}: {invalid}. A text with a quote in it"
            ' is written in quotes, with its own doubled: "She said ""yes""."'
        ) from None
    if len(rows) < 2:
        raise Unprocessable("The file has no cases: its first row names the columns.")
    columns = [cell.strip() for cell in rows[0]]
    if len(set(columns)) != len(columns):
        raise Unprocessable("Two of the file's columns have the same name.")
    special = {column: column.lower() for column in columns if column not in variables}
    unknown = [c for c, name in special.items() if name not in (NAME_COLUMN, EXPECTED_COLUMN)]
    if unknown:
        raise Unprocessable(
            f"These columns aren't variables of the prompt: {names(unknown)}. It has"
            f" {names(sorted(variables)) or 'none'}; “{NAME_COLUMN}” and “{EXPECTED_COLUMN}”"
            " are the others a file can have."
        )
    cases = []
    for number, row in enumerate(rows[1:], 1):
        if len(row) > len(columns):
            raise Unprocessable(f"Case {number} has more cells than the file has columns.")
        cells = dict(zip(columns, row + [""] * (len(columns) - len(row)), strict=True))
        other = {name: cells.pop(column) for column, name in special.items()}
        try:
            case = CaseWrite(
                name=other.get(NAME_COLUMN, ""),
                variables=cells,
                expected=other.get(EXPECTED_COLUMN, ""),
            )
        except ValueError:
            raise Unprocessable(
                f"Case {number} is too long: a text holds 100,000 characters, a name 160."
            ) from None
        cases.append(case)
    return cases
