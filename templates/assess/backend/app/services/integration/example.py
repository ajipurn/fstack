"""A neutral example for integration, on the narratives example's "Operations Lead" level
(narratives/example.py): three instruments, the level's colour value, neutral band and
weights, the rating lookup filled from the rule, and instrument results for the six
fictitious participants that show each status.

It is what `python -m app.cli.integration_example` loads, the results as a workbook through
the same import as an upload. Replace it with your own instruments and weights: nothing
else reads it.

Spec: docs/integration.md §11.
"""

from typing import Any

from app.services.integration.rules import Instrument
from app.services.narratives import example as narratives
from app.services.narratives import workbook

LEVEL = narratives.LEVEL

INSTRUMENTS = (
    Instrument(
        "SIM", "Simulation", "key_action", "score", True, 1,
        description="An exercise scored per key action from -1 to 1.",
    ),
    Instrument(
        "INT", "Interview", "key_action", "level", True, 2, 1, 5, 2, 4,
        description="A structured interview rated per key action from 1 to 5.",
    ),
    Instrument(
        "PQ", "Personality questionnaire", "competency", "colour", False, 3,
        description="A questionnaire whose profile gives each competency a colour.",
    ),
)  # fmt: skip

COLOUR_VALUE = 0.75
NEUTRAL_BAND = 0.20
# Per mille: each set sums to 1000. TEAM leans on the questionnaire; the interview and the
# questionnaire alone assess SOLVE-2 (SIM at 0).
DEFAULT = {"SIM": 400, "INT": 350, "PQ": 250}
COMPETENCY_SETS = {"TEAM": {"SIM": 300, "INT": 300, "PQ": 400}}
KEY_ACTION_SETS = {"SOLVE-2": {"SIM": 0, "INT": 600, "PQ": 400}}
LOOKUP_COUNTS = tuple(range(1, 9))

# Ref → instrument → key action (competency, for PQ) → its cell. P-001 to P-003 are final.
# P-004 has no PQ result for SOLVE (optional: provisional). P-005's interview didn't rate
# TEAM-2, and P-006's simulation of SOLVE-1 is flagged (required: both pending).
RESULTS: dict[str, dict[str, dict[str, Any]]] = {
    "P-001": {
        "SIM": {"PLAN-1": 0.8, "PLAN-2": 0.6, "PLAN-3": 0.3, "TEAM-1": 0.1, "TEAM-2": 0.4,
                "TEAM-3": 0.0, "SOLVE-1": -0.5},
        "INT": {"PLAN-1": 5, "PLAN-2": 4, "PLAN-3": 4, "TEAM-1": 3, "TEAM-2": 4, "TEAM-3": 3,
                "SOLVE-1": 2, "SOLVE-2": 2},
        "PQ": {"PLAN": "green", "TEAM": "yellow", "SOLVE": "red"},
    },
    "P-002": {
        "SIM": {"PLAN-1": -0.4, "PLAN-2": 0.1, "PLAN-3": -0.6, "TEAM-1": 0.7, "TEAM-2": 0.9,
                "TEAM-3": 0.5, "SOLVE-1": 0.2},
        "INT": {"PLAN-1": 2, "PLAN-2": 3, "PLAN-3": 2, "TEAM-1": 4, "TEAM-2": 5, "TEAM-3": 4,
                "SOLVE-1": 3, "SOLVE-2": 4},
        "PQ": {"PLAN": "yellow", "TEAM": "green", "SOLVE": "yellow"},
    },
    "P-003": {
        "SIM": {"PLAN-1": 0.1, "PLAN-2": 0.2, "PLAN-3": 0.5, "TEAM-1": 0.0, "TEAM-2": -0.3,
                "TEAM-3": 0.1, "SOLVE-1": 0.7},
        "INT": {"PLAN-1": 3, "PLAN-2": 3, "PLAN-3": 4, "TEAM-1": 3, "TEAM-2": 2, "TEAM-3": 3,
                "SOLVE-1": 4, "SOLVE-2": 5},
        "PQ": {"PLAN": "yellow", "TEAM": "yellow", "SOLVE": "green"},
    },
    "P-004": {
        "SIM": {"PLAN-1": 0.9, "PLAN-2": 0.7, "PLAN-3": 0.8, "TEAM-1": -0.5, "TEAM-2": -0.7,
                "TEAM-3": -0.1, "SOLVE-1": 0.1},
        "INT": {"PLAN-1": 5, "PLAN-2": 5, "PLAN-3": 4, "TEAM-1": 2, "TEAM-2": 1, "TEAM-3": 3,
                "SOLVE-1": 3, "SOLVE-2": 3},
        "PQ": {"PLAN": "green", "TEAM": "red"},
    },
    "P-005": {
        "SIM": {"PLAN-1": 0.0, "PLAN-2": 0.5, "PLAN-3": 0.1, "TEAM-1": 0.6, "TEAM-2": 0.2,
                "TEAM-3": 0.6, "SOLVE-1": 0.5},
        "INT": {"PLAN-1": 3, "PLAN-2": 4, "PLAN-3": 3, "TEAM-1": 4, "TEAM-2": "not rated",
                "TEAM-3": 4, "SOLVE-1": 4, "SOLVE-2": 3},
        "PQ": {"PLAN": "yellow", "TEAM": "green", "SOLVE": "green"},
    },
    "P-006": {
        "SIM": {"PLAN-1": -0.5, "PLAN-2": -0.4, "PLAN-3": 0.0, "TEAM-1": 0.1, "TEAM-2": 0.4,
                "TEAM-3": 0.0, "SOLVE-1": "flagged"},
        "INT": {"PLAN-1": 2, "PLAN-2": 2, "PLAN-3": 3, "TEAM-1": 3, "TEAM-2": 4, "TEAM-3": 3,
                "SOLVE-1": 3, "SOLVE-2": 2},
        "PQ": {"PLAN": "red", "TEAM": "yellow", "SOLVE": "yellow"},
    },
}  # fmt: skip

# Ref → instrument → code → the note beside its cell.
NOTES = {"P-006": {"SIM": {"SOLVE-1": "The recording stopped partway through the exercise."}}}

FILES = {"results": "instrument-results-sample.xlsx"}


def _targets(instrument: Instrument) -> list[str]:
    if instrument.scope == "competency":
        return [code for code, _, _ in narratives.COMPETENCIES]
    return [code for code, *_ in narratives.KEY_ACTIONS]


def results_workbook() -> bytes:
    """A sheet per instrument, titled with its code: Ref, Email, Name, a column per key action
    (per competency, for PQ) it has results for, a note column beside a code with a note,
    and a row per participant."""
    sheets = {}
    for instrument in INSTRUMENTS:
        found = {ref: RESULTS[ref].get(instrument.code, {}) for ref in RESULTS}
        codes = [c for c in _targets(instrument) if any(c in cells for cells in found.values())]
        noted = {c for notes in NOTES.values() for c in notes.get(instrument.code, {})}
        header = ["Ref", "Email", "Name"]
        for code in codes:
            header += [code, *([f"{code} note"] if code in noted else [])]
        rows: list[list[Any]] = [header]
        for ref, email, name in narratives.PARTICIPANTS:
            notes = NOTES.get(ref, {}).get(instrument.code, {})
            row: list[Any] = [ref, email, name]
            for code in codes:
                row += [found[ref].get(code), *([notes.get(code)] if code in noted else [])]
            rows.append(row)
        sheets[instrument.code] = rows
    return workbook.write(sheets)
