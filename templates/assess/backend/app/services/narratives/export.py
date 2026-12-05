"""Export narratives for the report: an XLSX workbook or JSON.

`version` picks each participant's approved narrative (the default), or their latest one.
A latest narrative whose inputs changed since it was generated is left out (its row says
so): generate it again first. An approved one is exported as approved, with a note when its
inputs changed since. A reviewer's text is exported in place of the generated one.

- XLSX. `Summary`: one row per participant, a column per section and slot (strengths,
  development and advice 1–2 with their competency, a column per competency for its
  summary, the executive summary). `Detail`: one row per paragraph with the library items
  and key actions it was written from, its prompt and model. `Parameters`: the rules. Every
  cell is a string, never a formula or a link; the header row is frozen and filtered.
- JSON: a list, one entry per participant, with their sections and each paragraph's
  points.

Spec: docs/narratives.md §14.
"""

from collections.abc import Sequence
from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import dumps, stamp
from app.db.session import Connection
from app.services.narratives import inputs, library, preview, ranking, review, selection, settings
from app.services.narratives import workbook as workbooks
from app.services.narratives.selection import SECTIONS

VERSIONS = ("approved", "latest")
FORMATS = ("xlsx", "json")
SLOTS = (1, 2)
NOT_ONE = {"approved": "No approved narrative", "latest": "Not generated"}
STALE_LATEST = "Inputs changed since it was generated: generate it again"
STALE_APPROVED = "Inputs changed since it was approved"


def _chosen(
    db: Connection, level: str, ids: Sequence[str] | None, version: str
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """The level's participants (or those of `ids`) in ref order, and each one's narrative
    for `version`, marked stale or not."""
    if version not in VERSIONS:
        raise Unprocessable(f"The version is one of {', '.join(VERSIONS)}.")
    people = [
        dict(row)
        for row in db.execute(
            "SELECT id, ref, name, level FROM trans_participants WHERE level=? ORDER BY ref",
            (level,),
        ).fetchall()
    ]
    if ids is not None:
        wanted = set(ids)
        people = [person for person in people if person["id"] in wanted]
    today = preview.now(
        inputs.read(db, level, [person["id"] for person in people]), settings.language(db)
    )
    found: dict[str, dict[str, Any]] = {}
    for person in people:
        stored = review.latest(db, person["id"])
        entry = stored["approved" if version == "approved" else "latest"]
        if entry is not None:
            source, digests, _ = today[person["id"]]
            preview.staleness(entry, source, digests)
            found[person["id"]] = entry
    return people, found


def export(
    db: Connection,
    level: str,
    participant_ids: Sequence[str] | None,
    version: str,
    fmt: str,
) -> bytes:
    if fmt not in FORMATS:
        raise Unprocessable(f"The format is one of {', '.join(FORMATS)}.")
    stored = library.catalog(db).level_of(level)
    if stored is None:
        raise Unprocessable(f"No library has the level {level}.")
    people, chosen = _chosen(db, stored, participant_ids, version)
    if fmt == "json":
        entries = [_json(person, chosen.get(person["id"]), version) for person in people]
        return dumps(entries).encode()
    return _xlsx(db, stored, people, chosen, version)


def _withheld(entry: dict[str, Any] | None, version: str) -> bool:
    """A latest narrative whose inputs changed isn't exported."""
    return entry is not None and version == "latest" and entry["stale"]


def _note(entry: dict[str, Any] | None, version: str) -> str:
    if entry is None:
        return NOT_ONE[version]
    if entry["stale"]:
        return STALE_LATEST if version == "latest" else STALE_APPROVED
    return ""


def _points(paragraph: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "mark": point["mark"],
            "list": point["list"],
            "item_no": point["item_no"],
            "text": point["text"],
            "key_actions": point["key_actions"],
        }
        for point in paragraph["points"]
    ]


def _json(person: dict[str, Any], entry: dict[str, Any] | None, version: str) -> dict[str, Any]:
    out: dict[str, Any] = {
        "ref": person["ref"],
        "name": person["name"],
        "level": person["level"],
        "narrative": None,
        "note": _note(entry, version),
    }
    if entry is None or _withheld(entry, version):
        return out
    out["narrative"] = {
        "id": entry["id"],
        "status": entry["status"],
        "stale": entry["stale"],
        "language": entry["language"],
        "created_at": entry["created_at"],
        "approved_at": entry["approved_at"],
        "approved_by": entry["approved_by"],
        "model": entry["model"],
        "sections": {
            section: [
                {
                    "title": p["title"],
                    "slot": p["slot"],
                    "competency_code": p["competency_code"],
                    "competency_name": p["competency_name"],
                    "paragraph": p["text"],
                    "edited": p["edited"] is not None,
                    "points": _points(p),
                }
                for p in entry["paragraphs"]
                if p["section"] == section
            ]
            for section in SECTIONS
        },
    }
    return out


def _cells(values: Sequence[Any]) -> list[str | None]:
    """Every cell a string, numbers too, so a sheet never turns one into a date or a sum;
    an empty one is left blank."""
    return [None if value is None or value == "" else str(value) for value in values]


def _xlsx(
    db: Connection,
    level: str,
    people: list[dict[str, Any]],
    chosen: dict[str, dict[str, Any]],
    version: str,
) -> bytes:
    lib = library.load(db, level)
    competencies = [(c.code, c.name) for c in lib.competencies] if lib else []
    header = ["Ref", "Name", "Status", "Generated at", "Approved by"]
    for key in ("strengths", "development", "advice"):
        for slot in SLOTS:
            header += [f"{SECTIONS[key].title} {slot}", f"{SECTIONS[key].title} {slot} paragraph"]
    header += [f"{name} summary" for _, name in competencies]
    header += [SECTIONS["executive_summary"].title, "Notes"]
    summary: list[list[str | None]] = [header]
    detail: list[list[str | None]] = [
        [
            "Ref",
            "Name",
            "Section",
            "Slot",
            "Competency",
            "Paragraph",
            "Edited",
            "Library items",
            "Key actions",
            "Prompt",
            "Model",
            "Stale",
        ]
    ]
    for person in people:
        entry = chosen.get(person["id"])
        row: list[Any] = [person["ref"], person["name"]]
        if entry is None or _withheld(entry, version):
            summary.append(_cells([*row, *[""] * (len(header) - 3), _note(entry, version)]))
            continue
        row += [entry["status"], entry["created_at"], entry["approved_by"]]
        place = {(p["section"], p["slot"]): p for p in entry["paragraphs"]}
        for key in ("strengths", "development", "advice"):
            for slot in SLOTS:
                found = place.get((key, slot))
                row += [found["competency_name"], found["text"]] if found else ["", ""]
        by_code = {
            p["competency_code"]: p["text"]
            for p in entry["paragraphs"]
            if p["section"] == "competency_summary"
        }
        row += [by_code.get(code, "") for code, _ in competencies]
        executive = place.get(("executive_summary", 1))
        row += [executive["text"] if executive else "", _note(entry, version)]
        summary.append(_cells(row))
        for p in entry["paragraphs"]:
            detail.append(
                _cells(
                    [
                        person["ref"],
                        person["name"],
                        p["title"],
                        p["slot"],
                        p["competency_name"],
                        p["text"],
                        "Yes" if p["edited"] is not None else "",
                        "; ".join(f"{t['mark']} {t['list']} {t['item_no']}" for t in p["points"]),
                        ", ".join(
                            dict.fromkeys(a["code"] for t in p["points"] for a in t["key_actions"])
                        ),
                        f"{p['prompt_key']} v{p['prompt_version']}",
                        f"{entry['provider']} · {entry['model']}",
                        "Yes" if p["stale"] else "",
                    ]
                )
            )
    parameters = [
        ["Parameter", "Value"],
        ["Level", level],
        ["Version", version],
        ["Ranking rule", ranking.RULE],
        ["Strengths per participant", ranking.STRENGTHS],
        ["Development areas, at most", ranking.DEVELOPMENTS],
        ["Development: rated at most", ranking.DEVELOPMENT_AT_MOST],
        ["Selection rule", selection.RULE],
        ["Output language", settings.LANGUAGES[settings.language(db)]],
        ["Participants", len(people)],
        ["Exported", sum(1 for e in chosen.values() if not _withheld(e, version))],
        ["Exported at", stamp()],
    ]
    return workbooks.write(
        {
            "Summary": summary,
            "Detail": detail,
            "Parameters": [_cells(row) for row in parameters],
        }
    )


def filename(level: str, version: str, fmt: str) -> str:
    safe = "".join(c if c.isascii() and (c.isalnum() or c in "._-") else "-" for c in level)
    safe = safe.strip("-") or "level"
    return f"narratives-{safe}-{version}.{fmt}"
