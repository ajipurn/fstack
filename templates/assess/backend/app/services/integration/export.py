"""The integration export: an .xlsx with a row per participant and key action (each
instrument's result, points and share, the score, colour, mark and status), a row per
participant and competency (colours, rating, status) and the parameters of each level.
Every cell is a string (workbook.write), so nothing in it runs as a formula.

Spec: docs/integration.md §10.
"""

from collections.abc import Sequence
from typing import Any

from app.db.session import Connection
from app.services.integration import config, overview
from app.services.integration.rules import MARKS
from app.services.narratives import workbook


def _number(value: float | None, places: int = 4) -> str:
    return "" if value is None else f"{value:.{places}f}"


def _result(entry: dict[str, Any]) -> str:
    if entry.get("reason"):
        return entry["reason"].replace("_", " ")
    if entry.get("kind") == "colour":
        return entry.get("colour") or ""
    value = entry.get("value")
    if value is None:
        return ""
    return f"{value:g}" if entry.get("kind") == "level" else f"{value:.4f}"


def build(db: Connection, level: str | None = None, ids: Sequence[str] | None = None) -> bytes:
    people = [
        row
        for row in overview.listing(db, level)
        if row["status"] is not None and (ids is None or row["participant_id"] in ids)
    ]
    known = config.instruments(db)
    header = ["Ref", "Name", "Level", "Competency", "Key action", "Status", "Score", "Colour"]
    header += ["Mark", "Weights from"]
    for instrument in known:
        header += [f"{instrument.code} result", f"{instrument.code} points",
                   f"{instrument.code} share"]  # fmt: skip
    header.append("Waiting for")
    key_actions = [header]
    competencies = [["Ref", "Name", "Level", "Competency", "Status", "Red", "Yellow", "Green",
                     "Rating", "Rating label", "Reason"]]  # fmt: skip
    levels_seen: dict[str, None] = {}
    for person in people:
        found = overview.detail(db, person["participant_id"])
        levels_seen[person["level"]] = None
        who = [person["ref"], person["name"], person["level"]]
        for competency in found["competencies"]:
            competencies.append(
                [*who, competency["code"], competency["status"] or "",
                 str(competency["red"]), str(competency["yellow"]), str(competency["green"]),
                 "" if competency["rating"] is None else str(competency["rating"]),
                 competency["rating_label"] or "", competency["reason"] or ""]
            )  # fmt: skip
            for ka in competency["key_actions"]:
                by_code = {c["instrument"]: c for c in ka["contributions"]}
                row = [*who, competency["code"], ka["code"], ka["status"] or "",
                       _number(ka["score"]), ka["colour"] or "",
                       MARKS.get(ka["colour"] or "", ""), ka["weights_from"] or ""]  # fmt: skip
                for instrument in known:
                    entry = by_code.get(instrument.code)
                    if entry is None:
                        row += ["", "", ""]
                        continue
                    share = entry.get("used")
                    row += [_result(entry), _number(entry.get("points")),
                            "" if share is None else f"{share * 100:.1f}%"]  # fmt: skip
                row.append(", ".join(ka["waiting"]))
                key_actions.append(row)
    parameters = [["Level", "Rule", "Colour value", "Neutral band", "Revision", "Default set"]]
    for name in levels_seen:
        settings = config.level_settings(db, name)
        default = config.weights(db, name).get(("default", ""), {})
        parameters.append(
            [name, settings["rule"], f"{settings['colour_value']:g}",
             f"{settings['neutral_band']:g}", str(settings["revision"]),
             ", ".join(f"{k} {w / 10:g}%" for k, w in default.items())]
        )  # fmt: skip
    return workbook.write(
        {"Key actions": key_actions, "Competencies": competencies, "Parameters": parameters}
    )
