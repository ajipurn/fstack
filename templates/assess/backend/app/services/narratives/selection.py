"""What each paragraph is written from, and the model's exact input for it. Pure.

Five sections, in report order (SECTIONS). Each is written one paragraph (unit) at a time,
from its own input only: no section reads another one's text.

- strengths: one unit per strength the ranking picked (ranking.py), slot 1–2. Its `+` key
  actions, then its `/` ones as a softer close, offered the competency's strengths list.
- development: one unit per development competency, 0–2. Its `-` key actions from the
  development list, closed by its `/` ones from the strengths list (what is already
  adequate).
- advice: follows development's competencies and slots. Its `-` key actions, from the advice
  list.
- competency_summary: one unit per rated competency, in framework order: its rating, the
  assessor's note and every marked key action (`+` and `/` from strengths, `-` from
  development).
- executive_summary: one unit per participant, three paragraphs: every competency's rating
  label and ranking role, and the overall category. No key actions, no library.

Within a mark, `+` and `/` key actions run from the highest score and `-` from the lowest,
then in framework order; one without a score comes after those with one. Unmarked key
actions are left out (and flagged on the plan).

The model picks the library items itself: it gets the key actions with their marks and
the whole numbered lists its section may draw from, and reports which items it used
(`used_items`, checked by checks.py against ALLOWED). Payloads carry labels, never numbers
(a rating is its level's label and interpretation), never get the participant's name,
ref, id or email from here (the paragraph says "they"; the report adds the name; the
competency summary's note goes as written, and inputs.py skips a participant whose note
names them), and spell out what is missing ("none") instead of leaving it out. A key
action without an activity phrase is named by its name (flagged).

Spec: docs/narratives.md §8 and §9.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from app.services.narratives import library, ranking
from app.services.narratives.levels import RatingLevel
from app.services.narratives.settings import LANGUAGES

RULE = "selection@1"
NONE = "none"  # an explicit "nothing here" in a payload


@dataclass(frozen=True)
class Section:
    key: str
    title: str
    role: str  # whose units: "strength", "development", "rated" or "participant"
    sources: tuple[tuple[str, str], ...]  # (mark, library list), in writing order

    @property
    def prompt(self) -> str:
        return f"narrative_{self.key}"


SECTIONS: dict[str, Section] = {
    section.key: section
    for section in (
        Section("strengths", "Strengths", "strength", (("+", "strengths"), ("/", "strengths"))),
        Section(
            "development",
            "Development areas",
            "development",
            (("-", "development"), ("/", "strengths")),
        ),
        Section("advice", "Development advice", "development", (("-", "advice"),)),
        Section(
            "competency_summary",
            "Competency summary",
            "rated",
            (("+", "strengths"), ("/", "strengths"), ("-", "development")),
        ),
        Section("executive_summary", "Executive summary", "participant", ()),
    )
}
# Which marks each library list may describe in each section: what checks.py allows.
ALLOWED: dict[str, dict[str, frozenset[str]]] = {
    key: {
        name: frozenset(mark for mark, source in section.sources if source == name)
        for name in dict.fromkeys(source for _, source in section.sources)
    }
    for key, section in SECTIONS.items()
}
ROLES = {"strength": "strength", "development": "development"}  # ranking role → payload role


@dataclass(frozen=True)
class Action:
    code: str
    name: str
    competency: str
    order: int
    mark: str | None  # None: not marked
    score: float | None
    activity: str  # its activity phrase, or its name when it has none
    activity_fallback: bool


@dataclass(frozen=True)
class Rating:
    """A competency's rating as a payload carries it: the level's label, not the score."""

    score: int | None  # None: not rated
    label: str
    interpretation: str
    note: str | None


@dataclass(frozen=True)
class ParticipantInput:
    """Everything a participant's narrative is written from. The name and ref are for the
    dashboard and exports only."""

    participant_id: str
    ref: str
    name: str
    level: str
    ratings: dict[str, Rating]  # competency code → its rating (every competency of the level)
    actions: dict[str, tuple[Action, ...]]  # competency code → its key actions, framework order
    competencies: tuple[ranking.CompetencyInput, ...]
    category: RatingLevel | None  # the overall category: the band holding the mean rating
    mean: float | None
    skip: str | None  # why nothing can be written for them
    provisional: bool = False  # integration left an optional instrument out somewhere


@dataclass(frozen=True)
class Unit:
    """One paragraph (three for executive_summary): one model call."""

    section: str
    slot: int
    competency: str | None  # None: executive_summary
    competency_name: str | None
    actions: tuple[Action, ...]  # what it writes about, in writing order
    offered: dict[str, tuple[str, ...]]  # library list → its items, item 1 first
    payload: dict[str, Any]
    library_digest: str | None
    codes: tuple[str, ...] = field(default=())  # the level's codes, kept out of the text

    @property
    def digest(self) -> str:
        return digest(self.payload)

    @property
    def title(self) -> str:
        return SECTIONS[self.section].title


@dataclass(frozen=True)
class Plan:
    units: tuple[Unit, ...]
    skipped: tuple[dict[str, str], ...]  # sections left out: {section, reason}
    issues: tuple[str, ...]


def digest(value: Any) -> str:
    return library.digest(value)


def ordered(actions: Sequence[Action], mark: str) -> list[Action]:
    chosen = [action for action in actions if action.mark == mark]
    sign = 1 if mark == "-" else -1
    return sorted(
        chosen,
        key=lambda a: (a.score is None, sign * (a.score or 0.0), a.order),
    )


def section_actions(section: str, actions: Sequence[Action]) -> list[tuple[str, str, Action]]:
    """(mark, library list, key action) of a section's unit, in writing order."""
    return [
        (mark, source, action)
        for mark, source in SECTIONS[section].sources
        for action in ordered(actions, mark)
    ]


def _competency(found: library.Competency, rating: Rating) -> dict[str, Any]:
    return {
        "name": found.name,
        "definition": found.definition or NONE,
        "rating": rating.label,
        "interpretation": rating.interpretation or NONE,
    }


def _unit(
    section: str,
    slot: int,
    level: str,
    language: str,
    competency: library.Competency,
    rating: Rating,
    actions: Sequence[Action],
    codes: tuple[str, ...],
) -> Unit:
    written = [action for _, _, action in section_actions(section, actions)]
    lists = dict.fromkeys(source for _, source in SECTIONS[section].sources)
    offered = {name: competency.items[name] for name in lists} if written else {}
    payload: dict[str, Any] = {
        "section": section,
        "title": SECTIONS[section].title,
        "language": LANGUAGES[language],
        "level": level,
        "competency": _competency(competency, rating),
    }
    if section == "competency_summary":
        payload["note"] = rating.note or NONE
    payload["key_actions"] = [
        {"code": a.code, "name": a.name, "activity": a.activity, "mark": a.mark} for a in written
    ] or NONE
    payload["library"] = {
        name: [{"item": number, "text": text} for number, text in enumerate(items, start=1)]
        for name, items in offered.items()
    } or NONE
    return Unit(
        section,
        slot,
        competency.code,
        competency.name,
        tuple(written),
        offered,
        payload,
        competency.digest,
        codes,
    )


def _summary(
    level: str,
    language: str,
    lib: library.Level,
    found: ParticipantInput,
    order: ranking.Ranking,
    codes: tuple[str, ...],
) -> Unit:
    roles = {row["code"]: row["role"] for row in order.order}
    competencies = []
    for competency in lib.competencies:
        rating = found.ratings[competency.code]
        role = ROLES.get(roles.get(competency.code) or "", "other")
        competencies.append(
            {**_competency(competency, rating), "role": role if rating.score is not None else NONE}
        )
    category = found.category
    payload = {
        "section": "executive_summary",
        "title": SECTIONS["executive_summary"].title,
        "language": LANGUAGES[language],
        "level": level,
        "overall": (
            {"category": category.label, "interpretation": category.interpretation or NONE}
            if category
            else NONE
        ),
        "competencies": competencies,
    }
    return Unit("executive_summary", 1, None, None, (), {}, payload, None, codes)


def plan(
    lib: library.Level, found: ParticipantInput, order: ranking.Ranking, language: str
) -> Plan:
    """A participant's units, in report order, the sections left out and why, and what
    the plan flags: unrated competencies, unmarked key actions, key actions named by their
    name, a short strengths list, a mean rating outside every band."""
    level = lib.level
    codes = tuple(c.code for c in lib.competencies) + tuple(a.code for a in lib.key_actions)
    by_code = {c.code: c for c in lib.competencies}
    picked = {
        "strength": order.strengths,
        "development": order.developments,
        "rated": tuple(c.code for c in lib.competencies if found.ratings[c.code].score is not None),
    }
    units: list[Unit] = []
    skipped: list[dict[str, str]] = []
    for key, section in SECTIONS.items():
        if section.role == "participant":
            units.append(_summary(level, language, lib, found, order, codes))
            continue
        chosen = picked[section.role]
        if not chosen:
            skipped.append({"section": key, "reason": _why_not(section.role)})
        for slot, code in enumerate(chosen, start=1):
            units.append(
                _unit(
                    key,
                    slot,
                    level,
                    language,
                    by_code[code],
                    found.ratings[code],
                    found.actions.get(code, ()),
                    codes,
                )
            )
    issues = list(order.issues)
    issues += [
        f"unmarked:{a.code}"
        for code in by_code
        for a in found.actions.get(code, ())
        if a.mark is None
    ]
    used = dict.fromkeys(a.code for unit in units for a in unit.actions if a.activity_fallback)
    issues += [f"activity_fallback:{code}" for code in used]
    if found.category is None and found.mean is not None:
        issues.append("no_category")
    if found.provisional:
        issues.append("provisional")
    return Plan(tuple(units), tuple(skipped), tuple(issues))


def _why_not(role: str) -> str:
    if role == "strength":
        return "No rated competency has a + or / key action."
    if role == "development":
        return (
            f"No competency rated {ranking.DEVELOPMENT_AT_MOST} or lower has a - key action"
            " (strengths aside)."
        )
    return "No competency is rated."


def source_digest(found: ParticipantInput, order: ranking.Ranking) -> str:
    """What the choice of competencies and key actions depends on: the level, the rules,
    the ratings, the marks and their scores. A change makes a narrative stale."""
    return digest(
        {
            "level": found.level,
            "ranking_rule": order.rule,
            "selection_rule": RULE,
            "ratings": [[c.code, c.rating] for c in found.competencies],
            "marks": {
                code: [[a.code, a.mark, a.score] for a in actions]
                for code, actions in sorted(found.actions.items())
            },
        }
    )


def ranking_inputs(
    lib: library.Level,
    ratings: Mapping[str, Rating],
    actions: Mapping[str, Sequence[Action]],
) -> tuple[ranking.CompetencyInput, ...]:
    """What the ranking reads of each competency, in framework order."""
    found = []
    for competency in lib.competencies:
        own = actions.get(competency.code, ())
        scored = [a.score for a in own if a.mark is not None and a.score is not None]
        found.append(
            ranking.CompetencyInput(
                competency.code,
                competency.name,
                competency.sort_order,
                ratings[competency.code].score,
                sum(a.mark == "+" for a in own),
                sum(a.mark == "/" for a in own),
                sum(a.mark == "-" for a in own),
                sum(a.mark is None for a in own),
                round(sum(scored) / len(scored), 6) if scored else None,
            )
        )
    return tuple(found)
