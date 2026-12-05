"""Which competencies the strengths and development sections write about. Pure.

The rule is versioned: a narrative records the rule it was written under and goes stale
when it changes. Add a new entry to RULES (and point RULE at it) rather than changing one:
the narratives written under the old one then show as stale.

`ranking@1`:
- Strengths: rated competencies with at least one `+` or `/` key action, by rating, then
  mean key action score, then `+` count, then `/` count, then framework order. The top two.
  Fewer is an issue (`strengths_short`), never padded.
- Development: competencies rated at or below DEVELOPMENT_AT_MOST (2, for a 1–5 scale)
  with at least one `-` key action and not a strength, by rating ascending, then mean score
  ascending, then `-` count, then framework order. Up to two; none means the participant
  gets no development or advice section.
- Each competency's row says its role and slot, whether it was a candidate for either, and
  `decided_by`: the first sort key that told it from the next candidate in the ranking of its
  role (one without a role: of the strengths, else of development), `order` when only
  framework order did, None when no candidate followed it.

Spec: docs/narratives.md §7.
"""

from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from typing import Any

RULE = "ranking@1"
STRENGTHS = 2
DEVELOPMENTS = 2
DEVELOPMENT_AT_MOST = 2


@dataclass(frozen=True)
class CompetencyInput:
    code: str
    name: str
    sort_order: int
    rating: int | None  # None: not rated
    plus: int  # key actions marked +, /, - and not marked
    slash: int
    minus: int
    unmarked: int
    mean_score: float | None  # of its marked key actions' scores; None without one


@dataclass(frozen=True)
class Ranking:
    rule: str
    strengths: tuple[str, ...]
    developments: tuple[str, ...]
    order: tuple[dict[str, Any], ...]
    issues: tuple[str, ...]

    def as_dict(self) -> dict[str, Any]:
        return {
            "rule": self.rule,
            "strengths": list(self.strengths),
            "developments": list(self.developments),
            "order": [dict(row) for row in self.order],
            "issues": list(self.issues),
        }


Key = tuple[tuple[str, Any], ...]


def _strength_key(item: CompetencyInput) -> Key:
    mean = item.mean_score if item.mean_score is not None else float("-inf")
    return (
        ("rating", -(item.rating or 0)),
        ("mean_score", -mean),
        ("plus", -item.plus),
        ("slash", -item.slash),
        ("order", item.sort_order),
    )


def _development_key(item: CompetencyInput) -> Key:
    mean = item.mean_score if item.mean_score is not None else float("inf")
    return (
        ("rating", item.rating or 0),
        ("mean_score", mean),
        ("minus", -item.minus),
        ("order", item.sort_order),
    )


def _decided_by(first: Key, second: Key | None) -> str | None:
    """The first key that tells `first` from the next candidate; None when none followed."""
    if second is None:
        return None
    return next((name for (name, a), (_, b) in zip(first, second, strict=True) if a != b), None)


def _pick(
    candidates: Sequence[CompetencyInput], key: Callable[[CompetencyInput], Key], count: int
) -> tuple[list[CompetencyInput], dict[str, str | None]]:
    ordered = sorted(candidates, key=key)
    deciding: dict[str, str | None] = {}
    for index, item in enumerate(ordered):
        following = ordered[index + 1] if index + 1 < len(ordered) else None
        deciding[item.code] = _decided_by(key(item), key(following) if following else None)
    return ordered[:count], deciding


def _v1(items: Sequence[CompetencyInput]) -> Ranking:
    rated = [item for item in items if item.rating is not None]
    issues: list[str] = []
    if len(rated) < len(items):
        issues.append("unrated")
    strength_pool = [item for item in rated if item.plus + item.slash > 0]
    strengths, strength_keys = _pick(strength_pool, _strength_key, STRENGTHS)
    if len(strengths) < STRENGTHS:
        issues.append("strengths_short")
    chosen = {item.code for item in strengths}
    development_pool = [
        item
        for item in rated
        if item.rating is not None
        and item.rating <= DEVELOPMENT_AT_MOST
        and item.minus > 0
        and item.code not in chosen
    ]
    developments, development_keys = _pick(development_pool, _development_key, DEVELOPMENTS)
    slots = {item.code: ("strength", n) for n, item in enumerate(strengths, start=1)}
    slots |= {item.code: ("development", n) for n, item in enumerate(developments, start=1)}
    in_strengths = {item.code for item in strength_pool}
    in_development = {item.code for item in development_pool}
    order = tuple(
        {
            **asdict(item),
            "role": slots[item.code][0] if item.code in slots else None,
            "slot": slots[item.code][1] if item.code in slots else None,
            "strength_candidate": item.code in in_strengths,
            "development_candidate": item.code in in_development,
            "decided_by": _deciding(item.code, slots, strength_keys, development_keys),
        }
        for item in sorted(items, key=lambda i: i.sort_order)
    )
    return Ranking(
        RULE,
        tuple(item.code for item in strengths),
        tuple(item.code for item in developments),
        order,
        tuple(issues),
    )


def _deciding(
    code: str,
    slots: dict[str, tuple[str, int]],
    strengths: dict[str, str | None],
    developments: dict[str, str | None],
) -> str | None:
    """What placed a competency: in the ranking of its role, else of the first pool it was
    a candidate in (strengths, then development)."""
    role = slots.get(code, ("", 0))[0]
    if role == "strength" or (not role and code in strengths):
        return strengths.get(code)
    return developments.get(code)


RULES: dict[str, Callable[[Sequence[CompetencyInput]], Ranking]] = {RULE: _v1}


def rank(items: Sequence[CompetencyInput], rule: str = RULE) -> Ranking:
    return RULES[rule](items)
