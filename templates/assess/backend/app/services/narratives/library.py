"""The competency library: per level, competencies with their key actions and the numbered
items of their strengths, development and advice lists (master_competencies,
master_key_actions, master_library_items), imported from a workbook.

The workbook (a sample: GET /api/narratives/samples/library) has these sheets, each with a
header row in its first rows:

- Competencies: Level, Code, Name, Definition. Their order is the framework's.
- Key actions: Level, Code, Competency, Name, Activity. The activity is how a paragraph
  names the key action ("checking progress against the schedule"); without one its name
  stands in, and the library view flags it.
- Items: Level, Competency, List (strengths, development or advice), No, Text. Each list
  of a competency is numbered 1 to n without gaps, and none is empty.
- Rating levels, optional: Score, Label, Interpretation, Band start, Band end (levels.py).

A level is a framework (one per job level, say). Codes are upper-cased and used once in a
level, by a competency or a key action: a ratings workbook names its columns by code.

An import replaces the levels it has and leaves the others alone. It is refused whole when
a row is wrong (a 422 naming the rows), and when it would drop a competency or key action
that participants still have ratings, marks or instrument results for. A dry run checks and
reports the same, writing nothing. The report says what was added, changed or removed, and
which key actions have no activity phrase. Each competency's `library_digest` covers its
three lists: a paragraph written from other items is stale. An import removes the
integration weight sets of the codes it drops and recomputes the level's integration.

Spec: docs/narratives.md §3; docs/integration.md §7.6.
"""

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import stamp
from app.db.session import Connection
from app.db.tables_narratives import LISTS
from app.services import audit
from app.services.narratives import levels, workbook
from app.services.narratives.workbook import Issues, Sheet

LABEL = "library workbook"
SHEETS = ("Competencies", "Key actions", "Items")
CODE = re.compile(r"[A-Z0-9][A-Z0-9._-]{0,39}")
LEVEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}")
MAX_TEXT = 4000


def digest(value: Any) -> str:
    """SHA-256 of `value` as canonical JSON."""
    text = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


def library_digest(items: Mapping[str, Sequence[str]]) -> str:
    """What a competency's paragraphs are written from: its three lists, in order."""
    return digest({name: list(items.get(name, ())) for name in LISTS})


@dataclass(frozen=True)
class KeyAction:
    code: str
    competency: str
    name: str
    activity: str | None
    sort_order: int


@dataclass(frozen=True)
class Competency:
    code: str
    name: str
    definition: str | None
    sort_order: int
    items: dict[str, tuple[str, ...]]  # list → its items' texts, item 1 first

    @property
    def digest(self) -> str:
        return library_digest(self.items)


@dataclass(frozen=True)
class Level:
    level: str
    competencies: tuple[Competency, ...]
    key_actions: tuple[KeyAction, ...]


@dataclass(frozen=True)
class Parsed:
    levels: dict[str, Level]
    rating_levels: tuple[levels.RatingLevel, ...] | None  # None: the workbook has no sheet


@dataclass(frozen=True)
class Catalog:
    """The codes each level has, in framework order: what a ratings workbook may name."""

    competencies: dict[str, tuple[str, ...]]
    key_actions: dict[str, tuple[str, ...]]

    def level_of(self, name: str) -> str | None:
        """The stored spelling of level `name`, in any case."""
        return next(
            (level for level in self.competencies if level.casefold() == name.casefold()), None
        )


# ── reading the workbook ─────────────────────────────────────────────────────


def read(content: bytes) -> Parsed:
    return parse(workbook.read(content, LABEL, (*SHEETS, levels.SHEET)))


def parse(sheets: Mapping[str, Sheet]) -> Parsed:
    """The library in a workbook's sheets. Pure: every problem is one 422 naming its rows."""
    found = {title: workbook.find(sheets, title) for title in SHEETS}
    missing = [title for title, sheet in found.items() if sheet is None]
    if missing:
        raise Unprocessable(
            f"The {LABEL} needs the sheets {', '.join(SHEETS)}; it has no {', '.join(missing)}."
        )
    issues = Issues()
    spelling: dict[str, str] = {}  # a level in any case → its first spelling
    competencies = _competencies(found["Competencies"], spelling, issues)
    key_actions = _key_actions(found["Key actions"], spelling, competencies, issues)
    items = _items(found["Items"], spelling, competencies, issues)
    for level, codes in competencies.items():
        for code in codes:
            if not any(action.competency == code for action in key_actions.get(level, {}).values()):
                issues.add(f"Key actions: {level} {code} has none")
            for name in LISTS:
                numbers = sorted(items.get((level, code, name), {}))
                if not numbers:
                    issues.add(f"Items: {level} {code} has no {name} items")
                elif numbers != list(range(1, len(numbers) + 1)):
                    issues.add(
                        f"Items: {level} {code} {name} is numbered {', '.join(map(str, numbers))}:"
                        f" number it 1 to {len(numbers)} without gaps"
                    )
    rating_sheet = workbook.find(sheets, levels.SHEET)
    rating_levels = levels.parse_sheet(rating_sheet, issues) if rating_sheet else None
    issues.raise_any()
    return Parsed(
        {
            level: Level(
                level,
                tuple(
                    Competency(
                        code,
                        name,
                        definition,
                        order,
                        {n: _texts(items[(level, code, n)]) for n in LISTS},
                    )
                    for order, (code, (name, definition)) in enumerate(codes.items(), 1)
                ),
                tuple(key_actions.get(level, {}).values()),
            )
            for level, codes in competencies.items()
        },
        rating_levels,
    )


def _texts(numbered: Mapping[int, str]) -> tuple[str, ...]:
    return tuple(numbered[number] for number in sorted(numbered))


def _rows(sheet: Sheet, names: Sequence[str], required: Sequence[str]):
    """(where, cell) for each row below the header; cell(name) reads that column."""
    at, columns = workbook.header(sheet, names, required)
    for number, values in sheet.rows:
        if number <= at:
            continue

        def cell(name: str, values: tuple[Any, ...] = values) -> str:
            return workbook.text(workbook.cell(values, columns.get(name)))

        yield f"{sheet.title} row {number}", cell


def _level(where: str, value: str, spelling: dict[str, str], issues: Issues) -> str | None:
    if not LEVEL.fullmatch(value):
        issues.add(
            f"{where}: the level must be 1 to 40 letters, digits, spaces, dots, dashes or"
            " underscores"
        )
        return None
    return spelling.setdefault(value.casefold(), value)


def _code(where: str, value: str, what: str, issues: Issues) -> str | None:
    code = value.upper()
    if not CODE.fullmatch(code):
        issues.add(
            f"{where}: the {what} code must be 1 to 40 letters, digits, dots, dashes or underscores"
        )
        return None
    return code


def _name(where: str, value: str, longest: int, issues: Issues, what: str = "name") -> str | None:
    if not 1 <= len(value) <= longest:
        issues.add(f"{where}: the {what} must be 1 to {longest} characters")
        return None
    return value


def _competencies(
    sheet: Sheet, spelling: dict[str, str], issues: Issues
) -> dict[str, dict[str, tuple[str, str | None]]]:
    found: dict[str, dict[str, tuple[str, str | None]]] = {}
    rows: dict[tuple[str, str], str] = {}
    for where, cell in _rows(
        sheet, ("Level", "Code", "Name", "Definition"), ("Level", "Code", "Name")
    ):
        level = _level(where, cell("Level"), spelling, issues)
        code = _code(where, cell("Code"), "competency", issues)
        name = _name(where, cell("Name"), 160, issues)
        definition = cell("Definition") or None
        if definition and len(definition) > MAX_TEXT:
            issues.add(f"{where}: the definition must be at most {MAX_TEXT:,} characters")
        if level is None or code is None or name is None:
            continue
        if (level, code) in rows:
            issues.add(f"{where}: {level} {code} is on {rows[level, code]} already")
            continue
        rows[level, code] = where
        found.setdefault(level, {})[code] = (name, definition)
    return found


def _key_actions(
    sheet: Sheet,
    spelling: dict[str, str],
    competencies: Mapping[str, Mapping[str, Any]],
    issues: Issues,
) -> dict[str, dict[str, KeyAction]]:
    found: dict[str, dict[str, KeyAction]] = {}
    rows: dict[tuple[str, str], str] = {}
    names = ("Level", "Code", "Competency", "Name", "Activity")
    for where, cell in _rows(sheet, names, names[:4]):
        level = _level(where, cell("Level"), spelling, issues)
        code = _code(where, cell("Code"), "key action", issues)
        competency = cell("Competency").upper()
        name = _name(where, cell("Name"), 255, issues)
        activity = cell("Activity") or None
        if activity and len(activity) > 255:
            issues.add(f"{where}: the activity must be at most 255 characters")
        if level is None or code is None or name is None:
            continue
        if level not in competencies:
            issues.add(f"{where}: level {level} has no competencies")
            continue
        if competency not in competencies[level]:
            issues.add(f"{where}: {level} has no competency {competency or '(empty)'}")
            continue
        if code in competencies[level]:
            issues.add(f"{where}: {code} is a competency's code in {level}")
            continue
        if (level, code) in rows:
            issues.add(f"{where}: {level} {code} is on {rows[level, code]} already")
            continue
        rows[level, code] = where
        actions = found.setdefault(level, {})
        actions[code] = KeyAction(code, competency, name, activity, len(actions) + 1)
    return found


def _items(
    sheet: Sheet,
    spelling: dict[str, str],
    competencies: Mapping[str, Mapping[str, Any]],
    issues: Issues,
) -> dict[tuple[str, str, str], dict[int, str]]:
    found: dict[tuple[str, str, str], dict[int, str]] = {}
    rows: dict[tuple[str, str, str, int], str] = {}
    names = ("Level", "Competency", "List", "No", "Text")
    for where, cell in _rows(sheet, names, names):
        level = _level(where, cell("Level"), spelling, issues)
        competency = cell("Competency").upper()
        name = cell("List").casefold()
        text = cell("Text")
        try:
            number = workbook.integer(cell("No"))
        except ValueError:
            number = None
        if level is None:
            continue
        if level not in competencies or competency not in competencies[level]:
            issues.add(f"{where}: {level} has no competency {competency or '(empty)'}")
            continue
        if name not in LISTS:
            issues.add(f"{where}: the list must be {', '.join(LISTS[:-1])} or {LISTS[-1]}")
            continue
        if number is None or number < 1:
            issues.add(f"{where}: No must be a whole number from 1")
            continue
        if not 1 <= len(text) <= MAX_TEXT:
            issues.add(f"{where}: the text must be 1 to {MAX_TEXT:,} characters")
            continue
        if (key := (level, competency, name, number)) in rows:
            issues.add(
                f"{where}: {level} {competency} {name} item {number} is on {rows[key]} already"
            )
            continue
        rows[level, competency, name, number] = where
        found.setdefault((level, competency, name), {})[number] = text
    return found


# ── the stored library ───────────────────────────────────────────────────────


def catalog(db: Connection) -> Catalog:
    competencies: dict[str, list[str]] = {}
    for row in db.execute(
        "SELECT level, code FROM master_competencies ORDER BY level, sort_order"
    ).fetchall():
        competencies.setdefault(row["level"], []).append(row["code"])
    key_actions: dict[str, list[str]] = {}
    for row in db.execute(
        "SELECT level, code FROM master_key_actions ORDER BY level, sort_order"
    ).fetchall():
        key_actions.setdefault(row["level"], []).append(row["code"])
    return Catalog(
        {level: tuple(codes) for level, codes in competencies.items()},
        {level: tuple(key_actions.get(level, ())) for level in competencies},
    )


def load(db: Connection, level: str) -> Level | None:
    items: dict[str, dict[str, list[str]]] = {}
    for row in db.execute(
        "SELECT competency_code, list, text FROM master_library_items WHERE level=?"
        " ORDER BY competency_code, list, item_no",
        (level,),
    ).fetchall():
        items.setdefault(row["competency_code"], {}).setdefault(row["list"], []).append(row["text"])
    competencies = tuple(
        Competency(
            row["code"],
            row["name"],
            row["definition"],
            row["sort_order"],
            {name: tuple(items.get(row["code"], {}).get(name, ())) for name in LISTS},
        )
        for row in db.execute(
            "SELECT code, name, definition, sort_order FROM master_competencies WHERE level=?"
            " ORDER BY sort_order",
            (level,),
        ).fetchall()
    )
    if not competencies:
        return None
    key_actions = tuple(
        KeyAction(
            row["code"], row["competency_code"], row["name"], row["activity"], row["sort_order"]
        )
        for row in db.execute(
            "SELECT code, competency_code, name, activity, sort_order FROM master_key_actions"
            " WHERE level=? ORDER BY sort_order",
            (level,),
        ).fetchall()
    )
    return Level(level, competencies, key_actions)


def overview(db: Connection, level: str | None = None) -> dict[str, Any]:
    """Configure → Narrative library: each level's competencies with their key actions and
    lists, where it came from, and the key actions without an activity phrase."""
    out = []
    for name in catalog(db).competencies:
        if level is not None and name.casefold() != level.casefold():
            continue
        found = load(db, name)
        if found is None:
            continue
        source = db.execute(
            "SELECT source_file, imported_by, imported_at FROM master_competencies WHERE level=?"
            " ORDER BY imported_at DESC LIMIT 1",
            (name,),
        ).fetchone()
        out.append(
            {
                "level": name,
                "source_file": source["source_file"],
                "imported_by": source["imported_by"],
                "imported_at": source["imported_at"],
                "competencies": [
                    {
                        "code": competency.code,
                        "name": competency.name,
                        "definition": competency.definition,
                        "digest": competency.digest,
                        "lists": {
                            list_name: [
                                {"item_no": number, "text": text}
                                for number, text in enumerate(competency.items[list_name], 1)
                            ]
                            for list_name in LISTS
                        },
                        "key_actions": [
                            {"code": action.code, "name": action.name, "activity": action.activity}
                            for action in found.key_actions
                            if action.competency == competency.code
                        ],
                    }
                    for competency in found.competencies
                ],
                "counts": {
                    "competencies": len(found.competencies),
                    "key_actions": len(found.key_actions),
                    "items": sum(len(c.items[n]) for c in found.competencies for n in LISTS),
                },
                "without_activity": [a.code for a in found.key_actions if not a.activity],
            }
        )
    return {"levels": out, "rating_levels": levels.stored(db)}


# ── importing ────────────────────────────────────────────────────────────────


def import_workbook(
    db: Connection,
    actor: dict[str, Any],
    content: bytes,
    *,
    filename: str,
    by: str,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Check and import a library workbook (`dry_run`: check and report only)."""
    parsed = read(content)
    return replace(
        db,
        actor,
        parsed,
        source_file=filename,
        source_sha256=hashlib.sha256(content).hexdigest(),
        by=by,
        dry_run=dry_run,
    )


def replace(
    db: Connection,
    actor: dict[str, Any],
    parsed: Parsed,
    *,
    source_file: str,
    source_sha256: str,
    by: str,
    dry_run: bool = False,
) -> dict[str, Any]:
    stored = catalog(db)
    issues = Issues()
    reports = []
    plans = []
    for spelled, wanted in parsed.levels.items():
        level = stored.level_of(spelled) or spelled  # a level keeps the spelling it has
        before = load(db, level)
        report, dropped = _compare(level, before, wanted)
        for code in _rated(
            db, level, "trans_competency_ratings", "competency_code", dropped["competencies"]
        ):
            issues.add(
                f"{level} {code}: participants have ratings for it, so the workbook can't drop it"
            )
        for code in _rated(
            db, level, "trans_key_action_marks", "key_action_code", dropped["key_actions"]
        ):
            issues.add(
                f"{level} {code}: participants have marks for it, so the workbook can't drop it"
            )
        for code in _rated(
            db,
            level,
            "trans_instrument_results",
            "target_code",
            [*dropped["competencies"], *dropped["key_actions"]],
        ):
            issues.add(
                f"{level} {code}: participants have instrument results for it, so the workbook"
                " can't drop it"
            )
        reports.append(report)
        plans.append((level, wanted, dropped))
    if parsed.rating_levels is not None:
        for problem in levels.problems(db, parsed.rating_levels):
            issues.add(problem)
    issues.raise_any()

    rating_report = None
    if parsed.rating_levels is not None:
        changed = levels.changed(db, parsed.rating_levels)
        rating_report = {"count": len(parsed.rating_levels), "changed": changed}
    result = {
        "dry_run": dry_run,
        "source_file": source_file,
        "source_sha256": source_sha256,
        "levels": reports,
        "rating_levels": rating_report,
    }
    if dry_run:
        return result
    now = stamp()
    from app.services.integration import compute  # integration builds on this module

    for (level, wanted, dropped), report in zip(plans, reports, strict=True):
        _write(db, level, wanted, (source_file, source_sha256, by, now))
        for scope, codes in (
            ("competency", dropped["competencies"]),
            ("key_action", dropped["key_actions"]),
        ):
            db.executemany(
                "DELETE FROM master_integration_weights WHERE level=? AND scope=? AND code=?",
                [(level, scope, code) for code in codes],
            )
        compute.refresh(db, level=level, by=by)
        audit.record(
            db,
            actor,
            f"narrative_library:{level}",
            "narrative.library_imported",
            {
                "source_file": source_file,
                "source_sha256": source_sha256,
                "by": by,
                "digests": {c.code: c.digest for c in wanted.competencies},
                "removed": report["removed"],
            },
        )
    if parsed.rating_levels is not None:
        levels.replace(db, actor, parsed.rating_levels, by=by, source=source_file)
    return result


def _compare(
    level: str, before: Level | None, wanted: Level
) -> tuple[dict[str, Any], dict[str, list[str]]]:
    old = {c.code: c for c in before.competencies} if before else {}
    old_actions = {a.code: a for a in before.key_actions} if before else {}
    new_actions = {a.code: a for a in wanted.key_actions}
    competencies = []
    for competency in wanted.competencies:
        previous = old.get(competency.code)
        if previous is None:
            status = "added"
        elif previous == competency:
            status = "unchanged"
        else:
            status = "changed"
        competencies.append(
            {
                "code": competency.code,
                "name": competency.name,
                "status": status,
                "items_changed": previous is None or previous.digest != competency.digest,
                "items": {name: len(competency.items[name]) for name in LISTS},
                "digest": competency.digest,
            }
        )
    dropped = {
        "competencies": [code for code in old if code not in {c.code for c in wanted.competencies}],
        "key_actions": [code for code in old_actions if code not in new_actions],
    }
    report = {
        "level": level,
        "new": before is None,
        "competencies": competencies,
        "key_actions": {
            "count": len(wanted.key_actions),
            "added": [code for code in new_actions if code not in old_actions],
            "changed": [
                code
                for code, action in new_actions.items()
                if code in old_actions and old_actions[code] != action
            ],
            "without_activity": [a.code for a in wanted.key_actions if not a.activity],
        },
        "removed": dropped,
    }
    return report, dropped


def _rated(db: Connection, level: str, table: str, column: str, codes: Sequence[str]) -> list[str]:
    """Which of `codes` participants of `level` have rows for in `table`."""
    if not codes:
        return []
    marks = ",".join("?" for _ in codes)
    rows = db.execute(
        f"SELECT DISTINCT r.{column} AS code FROM {table} r"
        " JOIN trans_participants p ON p.id = r.participant_id"
        f" WHERE p.level=? AND r.{column} IN ({marks})",
        (level, *codes),
    ).fetchall()
    return sorted(row["code"] for row in rows)


def _write(db: Connection, level: str, wanted: Level, source: tuple[str, str, str, str]) -> None:
    db.execute("DELETE FROM master_library_items WHERE level=?", (level,))
    db.execute("DELETE FROM master_key_actions WHERE level=?", (level,))
    db.execute("DELETE FROM master_competencies WHERE level=?", (level,))
    db.executemany(
        "INSERT INTO master_competencies (level, code, name, definition, sort_order,"
        " library_digest, source_file, source_sha256, imported_by, imported_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)",
        [
            (level, c.code, c.name, c.definition, c.sort_order, c.digest, *source)
            for c in wanted.competencies
        ],
    )
    db.executemany(
        "INSERT INTO master_key_actions (level, code, competency_code, name, activity,"
        " sort_order) VALUES (?,?,?,?,?,?)",
        [
            (level, a.code, a.competency, a.name, a.activity, a.sort_order)
            for a in wanted.key_actions
        ],
    )
    db.executemany(
        "INSERT INTO master_library_items (level, competency_code, list, item_no, text)"
        " VALUES (?,?,?,?,?)",
        [
            (level, c.code, name, number, text)
            for c in wanted.competencies
            for name in LISTS
            for number, text in enumerate(c.items[name], 1)
        ],
    )


def unchanged(report: dict[str, Any]) -> bool:
    """Whether importing what a dry run's `report` describes would change nothing stored."""
    rating = report["rating_levels"]
    return not (rating and rating["changed"]) and all(
        not entry["new"]
        and all(c["status"] == "unchanged" for c in entry["competencies"])
        and not entry["key_actions"]["added"]
        and not entry["key_actions"]["changed"]
        and not entry["removed"]["competencies"]
        and not entry["removed"]["key_actions"]
        for entry in report["levels"]
    )


def describe(report: dict[str, Any]) -> list[str]:
    """An import report as lines, for the CLIs."""
    lines = []
    for entry in report["levels"]:
        by_status: dict[str, list[str]] = {}
        for competency in entry["competencies"]:
            by_status.setdefault(competency["status"], []).append(competency["code"])
        actions = entry["key_actions"]
        parts = [f"{status} {', '.join(codes)}" for status, codes in by_status.items()]
        if entry["removed"]["competencies"]:
            parts.append(f"removed {', '.join(entry['removed']['competencies'])}")
        lines.append(
            f"{entry['level']}: {len(entry['competencies'])} competencies ({'; '.join(parts)})"
        )
        lines.append(
            f"{entry['level']}: {actions['count']} key actions; without an activity phrase:"
            f" {', '.join(actions['without_activity']) or 'none'}"
        )
    if report["rating_levels"]:
        changed = "changed" if report["rating_levels"]["changed"] else "unchanged"
        lines.append(f"rating levels: {report['rating_levels']['count']} ({changed})")
    if report["dry_run"]:
        lines.append("Dry run: nothing was written.")
    return lines
