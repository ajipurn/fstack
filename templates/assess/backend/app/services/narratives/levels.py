"""Rating levels (master_rating_levels): what each rating on the scale means.

Each level has a score (the rating itself), a label and an interpretation, which payloads
carry instead of the number, and a band of mean ratings: a participant's overall category
is the level whose band holds the mean of their ratings, the lower bound deciding where two
bands meet. Bands may leave gaps but never overlap.

They come from the library workbook's optional Rating levels sheet, a workbook of their own
with that sheet, or Configure → Rating levels. A score that ratings or the integration
rating lookup still use can't be taken away.

Spec: docs/narratives.md §4; docs/integration.md §4.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import stamp
from app.db.session import Connection
from app.services import audit
from app.services.narratives import workbook
from app.services.narratives.workbook import Issues, Sheet

LABEL = "rating levels workbook"
SHEET = "Rating levels"
COLUMNS = ("Score", "Label", "Interpretation", "Band start", "Band end")
MIN_SCORE, MAX_SCORE = 0, 100
MAX_LEVELS = 20
ENTITY = "narrative_rating_levels"


@dataclass(frozen=True)
class RatingLevel:
    score: int
    label: str
    interpretation: str
    band_start: float
    band_end: float


def parse_sheet(sheet: Sheet, issues: Issues) -> tuple[RatingLevel, ...]:
    """The levels on a Rating levels sheet, in score order; problems go to `issues`."""
    at, columns = workbook.header(sheet, COLUMNS, ("Score", "Label", "Band start", "Band end"))
    found = []
    for number, values in sheet.rows:
        if number <= at:
            continue
        where = f"{sheet.title} row {number}"

        def cell(name: str, values: tuple[Any, ...] = values) -> Any:
            return workbook.cell(values, columns.get(name))

        try:
            score = workbook.integer(cell("Score"))
        except ValueError:
            issues.add(f"{where}: the score must be a whole number")
            continue
        try:
            start, end = workbook.number(cell("Band start")), workbook.number(cell("Band end"))
        except ValueError:
            issues.add(f"{where}: the band start and end must be numbers")
            continue
        if score is None or start is None or end is None:
            issues.add(f"{where}: a level needs a score, a band start and a band end")
            continue
        found.append(
            (
                where,
                RatingLevel(
                    score,
                    workbook.text(cell("Label")),
                    workbook.text(cell("Interpretation")),
                    start,
                    end,
                ),
            )
        )
    for problem in check([level for _, level in found], [where for where, _ in found]):
        issues.add(problem)
    return tuple(sorted((level for _, level in found), key=lambda level: level.score))


def check(levels: Sequence[RatingLevel], places: Sequence[str] | None = None) -> list[str]:
    """What is wrong with a set of levels: every label, score and band once, in range."""
    places = places or [f"level {index}" for index in range(1, len(levels) + 1)]
    problems = []
    if not levels:
        problems.append("Rating levels: add at least one level")
    if len(levels) > MAX_LEVELS:
        problems.append(f"Rating levels: at most {MAX_LEVELS} levels")
    scores: dict[int, str] = {}
    labels: dict[str, str] = {}
    for where, level in zip(places, levels, strict=True):
        if not MIN_SCORE <= level.score <= MAX_SCORE:
            problems.append(f"{where}: the score must be {MIN_SCORE} to {MAX_SCORE}")
        if level.score in scores:
            problems.append(f"{where}: score {level.score} is on {scores[level.score]} too")
        scores.setdefault(level.score, where)
        if not 1 <= len(level.label) <= 80:
            problems.append(f"{where}: the label must be 1 to 80 characters")
        elif level.label.casefold() in labels:
            problems.append(
                f"{where}: the label {level.label} is on {labels[level.label.casefold()]} too"
            )
        labels.setdefault(level.label.casefold(), where)
        if len(level.interpretation) > 1000:
            problems.append(f"{where}: the interpretation must be at most 1,000 characters")
        if level.band_start > level.band_end:
            problems.append(f"{where}: the band starts after it ends")
    ordered = sorted(zip(places, levels, strict=True), key=lambda pair: pair[1].band_start)
    for (where, level), (later, after) in zip(ordered, ordered[1:], strict=False):
        if level.band_end > after.band_start:
            problems.append(f"{later}: its band overlaps the band of {where}")
    return problems


def stored(db: Connection) -> list[dict[str, Any]]:
    return [
        dict(row)
        for row in db.execute(
            "SELECT score, label, interpretation, band_start, band_end, updated_by, updated_at"
            " FROM master_rating_levels ORDER BY score"
        ).fetchall()
    ]


def load(db: Connection) -> tuple[RatingLevel, ...]:
    """The stored levels, in score order."""
    return tuple(
        RatingLevel(
            row["score"],
            row["label"],
            row["interpretation"],
            float(row["band_start"]),
            float(row["band_end"]),
        )
        for row in stored(db)
    )


def category(levels: Sequence[RatingLevel], mean: float) -> RatingLevel | None:
    """The overall category: the level whose band holds `mean`. Where two bands meet, the
    one that starts there (the lower bound decides); None in a gap or out of every band."""
    found = [level for level in levels if level.band_start <= mean <= level.band_end]
    return max(found, key=lambda level: level.band_start, default=None)


def scores(db: Connection) -> set[int]:
    return {row["score"] for row in db.execute("SELECT score FROM master_rating_levels").fetchall()}


def in_use(db: Connection, kept: set[int]) -> list[int]:
    """The scores ratings use that `kept` lacks."""
    rows = db.execute(
        "SELECT DISTINCT rating FROM trans_competency_ratings WHERE rating IS NOT NULL"
    ).fetchall()
    return sorted(row["rating"] for row in rows if row["rating"] not in kept)


def problems(db: Connection, levels: Sequence[RatingLevel]) -> list[str]:
    """Everything that stops `levels` from replacing the stored ones."""
    found = check(levels)
    if used := in_use(db, {level.score for level in levels}):
        found.append(
            f"Ratings still use the score {', '.join(map(str, used))}: keep a level for it,"
            " or delete those ratings imports first"
        )
    lookup = db.execute("SELECT DISTINCT rating FROM master_rating_lookup").fetchall()
    kept = {level.score for level in levels}
    if dropped := sorted(row["rating"] for row in lookup if row["rating"] not in kept):
        found.append(
            f"The rating lookup uses the score {', '.join(map(str, dropped))}: keep a level for"
            " it, or change the lookup first (Configure → Rating lookup)"
        )
    return found


def replace(
    db: Connection, actor: dict[str, Any], levels: Sequence[RatingLevel], *, by: str, source: str
) -> dict[str, Any]:
    """Make `levels` the rating levels (checked with `problems` first). Returns what changed."""
    differs = changed(db, levels)
    if differs:
        now = stamp()
        db.execute("DELETE FROM master_rating_levels")
        db.executemany(
            "INSERT INTO master_rating_levels (score, label, interpretation, band_start,"
            " band_end, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)",
            [
                (
                    level.score,
                    level.label,
                    level.interpretation,
                    level.band_start,
                    level.band_end,
                    by,
                    now,
                )
                for level in sorted(levels, key=lambda level: level.score)
            ],
        )
        audit.record(
            db,
            actor,
            ENTITY,
            "narrative.rating_levels_updated",
            {"source": source, "by": by, "levels": [vars(level) for level in levels]},
        )
    return {"count": len(levels), "changed": differs}


def changed(db: Connection, levels: Sequence[RatingLevel]) -> bool:
    """Whether `levels` differ from the stored ones."""
    before = {row["score"]: _key(row) for row in stored(db)}
    return before != {level.score: _key(vars(level)) for level in levels}


def _key(row: dict[str, Any]) -> tuple[Any, ...]:
    return (
        row["label"],
        row["interpretation"],
        float(row["band_start"]),
        float(row["band_end"]),
    )


def write(
    db: Connection, actor: dict[str, Any], wanted: Sequence[RatingLevel], *, by: str, source: str
) -> dict[str, Any]:
    """Replace the rating levels with `wanted`, or refuse with a 422 saying why."""
    if found := problems(db, wanted):
        raise Unprocessable(workbook.summary(found))
    return {**replace(db, actor, wanted, by=by, source=source), "levels": stored(db)}


def import_workbook(
    db: Connection, actor: dict[str, Any], content: bytes, *, filename: str, by: str
) -> dict[str, Any]:
    """The levels on a workbook's Rating levels sheet (the library workbook's will do)."""
    sheet = workbook.find(workbook.read(content, LABEL, (SHEET,)), SHEET)
    if sheet is None:
        raise Unprocessable(f"The {LABEL} needs a sheet named {SHEET}.")
    issues = Issues()
    wanted = parse_sheet(sheet, issues)
    issues.raise_any()
    return write(db, actor, wanted, by=by, source=filename)
