"""A neutral example: an "Operations Lead" framework (three competencies, eight key
actions), its library, five rating levels and six fictitious participants with ratings.

It is what the sample workbooks hold (GET /api/narratives/samples/<kind>) and what
`python -m app.cli.narrative_example` loads, through the same imports as an upload. Replace
it with your own framework: nothing else reads it.

Spec: docs/narratives.md §17.
"""

from app.services.narratives import workbook

LEVEL = "Operations Lead"

# Code, name, definition.
COMPETENCIES = (
    (
        "PLAN",
        "Planning the Work",
        "Turns goals into realistic plans, sets priorities and keeps work on schedule.",
    ),
    (
        "TEAM",
        "Working with the Team",
        "Builds cooperation, shares information and helps colleagues succeed.",
    ),
    (
        "SOLVE",
        "Solving Problems",
        "Finds the causes of problems and chooses practical solutions.",
    ),
)

# Code, competency, name, activity phrase (None: the name stands in, and is flagged).
KEY_ACTIONS = (
    ("PLAN-1", "PLAN", "Sets priorities", "setting the team's priorities for the week"),
    ("PLAN-2", "PLAN", "Allocates resources", "assigning people and equipment to tasks"),
    ("PLAN-3", "PLAN", "Tracks progress", "checking progress against the schedule"),
    ("TEAM-1", "TEAM", "Shares information", "keeping colleagues informed of changes"),
    ("TEAM-2", "TEAM", "Builds agreement", "bringing colleagues to a shared decision"),
    ("TEAM-3", "TEAM", "Supports others", "offering help when a colleague is stretched"),
    ("SOLVE-1", "SOLVE", "Analyses causes", "looking for the root cause of a fault"),
    ("SOLVE-2", "SOLVE", "Chooses solutions", None),
)

ITEMS = {
    "PLAN": {
        "strengths": (
            "Sets clear priorities, so the most important work is done first.",
            "Matches people and equipment to tasks in a way that keeps work moving.",
            "Keeps a close eye on progress and adjusts plans before deadlines slip.",
        ),
        "development": (
            "Priorities are not always made clear, so effort is spread across too many tasks.",
            "Resources are sometimes assigned late, which leaves some tasks waiting.",
            "Progress is checked irregularly, so delays are noticed late.",
        ),
        "advice": (
            "Agree the three most important priorities with the team at the start of each week.",
            "Review staffing for the coming week every Friday and resolve gaps early.",
            "Hold a short progress check at fixed points in every project.",
        ),
    },
    "TEAM": {
        "strengths": (
            "Keeps colleagues informed, so nobody is surprised by a change.",
            "Brings different views together and reaches decisions people support.",
            "Notices when colleagues are stretched and offers practical help.",
        ),
        "development": (
            "Information is sometimes shared late or with only part of the team.",
            "Decisions are at times taken without hearing the people affected.",
            "Colleagues under pressure are not always offered support.",
        ),
        "advice": (
            "Send a short weekly update to everyone the work affects.",
            "Ask each person affected for their view before closing a decision.",
            "Check in with each colleague once a week about their workload.",
        ),
    },
    "SOLVE": {
        "strengths": (
            "Looks beyond the symptoms to find what really caused a problem.",
            "Weighs the options and chooses solutions that work in practice.",
            "Checks afterwards that a solution has fixed the problem for good.",
        ),
        "development": (
            "Problems are sometimes fixed at the surface while their cause remains.",
            "Solutions are at times chosen before the options have been compared.",
            "Whether a fix has worked is not always checked.",
        ),
        "advice": (
            "Ask why a problem happened several times before settling on its cause.",
            "Write down at least two options and their costs before choosing one.",
            "Set a date to review whether each fix has held.",
        ),
    },
}

# Score, label, interpretation, band start, band end (of the mean rating).
RATING_LEVELS = (
    (1, "Needs significant development", "Rarely shows the expected behaviours.", 1.0, 1.5),
    (
        2,
        "Developing",
        "Shows some of the expected behaviours, not yet consistently.",
        1.5,
        2.5,
    ),
    (3, "Proficient", "Consistently shows the expected behaviours.", 2.5, 3.5),
    (4, "Strong", "Often goes beyond the expected behaviours.", 3.5, 4.5),
    (5, "Exceptional", "Is a model of these behaviours for others.", 4.5, 5.0),
)

# Ref, email, name: fictitious people.
PARTICIPANTS = (
    ("P-001", "avery.stone@example.com", "Avery Stone"),
    ("P-002", "blake.rivers@example.com", "Blake Rivers"),
    ("P-003", "casey.moreno@example.com", "Casey Moreno"),
    ("P-004", "devon.clarke@example.com", "Devon Clarke"),
    ("P-005", "emery.lowe@example.com", "Emery Lowe"),
    ("P-006", "finley.grant@example.com", "Finley Grant"),
)

# Ref → competency ratings, notes, and key action marks with an optional score. P-006 has
# no rating for SOLVE and two unmarked key actions, so its coverage shows the gaps.
RATINGS = {
    "P-001": {
        "ratings": {"PLAN": 4, "TEAM": 3, "SOLVE": 2},
        "notes": {"SOLVE": "Fixed the first cause found in both exercises."},
        "marks": {
            "PLAN-1": ("+", 4.5),
            "PLAN-2": ("+", 4.0),
            "PLAN-3": ("/", 3.5),
            "TEAM-1": ("/", 3.0),
            "TEAM-2": ("+", 3.5),
            "TEAM-3": ("/", 3.0),
            "SOLVE-1": ("-", 2.0),
            "SOLVE-2": ("-", 1.5),
        },
    },
    "P-002": {
        "ratings": {"PLAN": 2, "TEAM": 4, "SOLVE": 3},
        "notes": {"TEAM": "Drew quieter colleagues into the group discussion."},
        "marks": {
            "PLAN-1": ("-", 2.0),
            "PLAN-2": ("/", 2.5),
            "PLAN-3": ("-", 1.5),
            "TEAM-1": ("+", 4.0),
            "TEAM-2": ("+", 4.5),
            "TEAM-3": ("+", 4.0),
            "SOLVE-1": ("/", 3.0),
            "SOLVE-2": ("+", 3.5),
        },
    },
    "P-003": {
        "ratings": {"PLAN": 3, "TEAM": 3, "SOLVE": 4},
        "notes": {},
        "marks": {
            "PLAN-1": ("/", 3.0),
            "PLAN-2": ("/", 3.0),
            "PLAN-3": ("+", 3.5),
            "TEAM-1": ("/", 3.0),
            "TEAM-2": ("-", 2.5),
            "TEAM-3": ("/", 3.0),
            "SOLVE-1": ("+", 4.0),
            "SOLVE-2": ("+", 4.5),
        },
    },
    "P-004": {
        "ratings": {"PLAN": 5, "TEAM": 2, "SOLVE": 3},
        "notes": {"PLAN": "Planned the in-tray exercise in full before starting."},
        "marks": {
            "PLAN-1": ("+", 5.0),
            "PLAN-2": ("+", 4.5),
            "PLAN-3": ("+", 4.5),
            "TEAM-1": ("-", 2.0),
            "TEAM-2": ("-", 1.5),
            "TEAM-3": ("/", 2.5),
            "SOLVE-1": ("/", 3.0),
            "SOLVE-2": ("/", 3.0),
        },
    },
    "P-005": {
        "ratings": {"PLAN": 3, "TEAM": 4, "SOLVE": 4},
        "notes": {},
        "marks": {
            "PLAN-1": ("/", None),
            "PLAN-2": ("+", None),
            "PLAN-3": ("/", None),
            "TEAM-1": ("+", None),
            "TEAM-2": ("/", None),
            "TEAM-3": ("+", None),
            "SOLVE-1": ("+", None),
            "SOLVE-2": ("/", None),
        },
    },
    "P-006": {
        "ratings": {"PLAN": 2, "TEAM": 3},
        "notes": {"PLAN": "Ran out of time on the scheduling exercise."},
        "marks": {
            "PLAN-1": ("-", 2.0),
            "PLAN-2": ("-", 2.0),
            "PLAN-3": ("/", 2.5),
            "TEAM-1": ("/", 3.0),
            "TEAM-2": ("+", 3.5),
            "TEAM-3": ("/", 3.0),
        },
    },
}

FILES = {
    "library": "narrative-library-sample.xlsx",
    "roster": "participants-sample.xlsx",
    "ratings": "ratings-sample.xlsx",
}


def library_workbook() -> bytes:
    """Competencies, Key actions, Items and Rating levels, as the library import reads them."""
    return workbook.write(
        {
            "Competencies": [
                ["Level", "Code", "Name", "Definition"],
                *([LEVEL, code, name, definition] for code, name, definition in COMPETENCIES),
            ],
            "Key actions": [
                ["Level", "Code", "Competency", "Name", "Activity"],
                *([LEVEL, *row] for row in KEY_ACTIONS),
            ],
            "Items": [
                ["Level", "Competency", "List", "No", "Text"],
                *(
                    [LEVEL, code, name, number, text]
                    for code, lists in ITEMS.items()
                    for name, texts in lists.items()
                    for number, text in enumerate(texts, 1)
                ),
            ],
            "Rating levels": [
                ["Score", "Label", "Interpretation", "Band start", "Band end"],
                *(list(row) for row in RATING_LEVELS),
            ],
        }
    )


def roster_workbook() -> bytes:
    """Participants: Ref, Email, Name and Level."""
    return workbook.write(
        {
            "Participants": [
                ["Ref", "Email", "Name", "Level"],
                *([ref, email, name, LEVEL] for ref, email, name in PARTICIPANTS),
            ]
        }
    )


def ratings_workbook() -> bytes:
    """Ratings: a title row, then the header (Ref, Email, Name, a column per competency and
    key action code, with notes and scores beside them) and a row per participant."""
    header = ["Ref", "Email", "Name"]
    for code, _, _ in COMPETENCIES:
        header += [code, f"{code} note"]
    for code, *_ in KEY_ACTIONS:
        header += [code, f"{code} score"]
    rows: list[list] = [["Ratings: one row per participant"], header]
    for ref, email, name in PARTICIPANTS:
        found = RATINGS[ref]
        row: list = [ref, email, name]
        for code, _, _ in COMPETENCIES:
            row += [found["ratings"].get(code), found["notes"].get(code)]
        for code, *_ in KEY_ACTIONS:
            mark, score = found["marks"].get(code, (None, None))
            row += [mark, score]
        rows.append(row)
    return workbook.write({"Ratings": rows}, headers={"Ratings": 1})


SAMPLES = {"library": library_workbook, "roster": roster_workbook, "ratings": ratings_workbook}
