"""The integration rules: from one participant's instrument results to a score, a colour and a
status per key action, and a rating per competency. Pure: no database, no clock.

Rule `integration@1` (docs/integration.md §6), per key action:

1. Its instruments are those with a weight above 0 in its effective set: its own custom set,
   else its competency's, else the level's default set. Without a default set it is
   pending.
2. Each instrument's result becomes points: a colour is −c, 0 or +c (c, the colour value);
   a level takes the colour its instrument's bands give it; a score (−1 to 1) is its own
   points. An instrument of competency scope gives every key action of the competency the
   competency's result.
3. A missing result (no row, or a row with a reason instead of a value) of a required
   instrument keeps the key action pending; an optional instrument's is left out, and its
   weight goes to the others in proportion. With nothing left it is pending.
4. The score is the weighted mean of the points. Its colour is yellow when |score| ≤ the
   neutral band (comparing the score rounded to 12 decimals), else green above 0 and red
   below. It is provisional when an optional instrument was left out, else final.

Per competency: pending while any of its key actions is; else its red, yellow and green
key actions are looked up (with how many key actions it has) in the rating lookup, and a
combination the lookup lacks is `no_lookup`, with no rating. It is provisional when any of
its key actions is. A participant is pending when any competency is pending or has no
rating, else provisional when any is, else final.

Never change what a rule name means: add a rule to RULES and point the level at it.
"""

import hashlib
import json
import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

COLOURS = ("red", "yellow", "green")
MARKS = {"green": "+", "yellow": "/", "red": "-"}
REASONS = ("not_rated", "not_assessed", "flagged")
MISSING = "missing"  # no row at all: the result hasn't arrived
DEFAULT = ("default", "")
PRECISION = 12


def digest(value: Any) -> str:
    """SHA-256 of `value` as canonical JSON."""
    text = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


@dataclass(frozen=True)
class Instrument:
    code: str
    name: str
    scope: str  # key_action | competency
    kind: str  # colour | level | score
    required: bool
    sort_order: int
    level_min: int | None = None
    level_max: int | None = None
    red_to: int | None = None
    green_from: int | None = None
    description: str = ""

    def level_colour(self, level: float) -> str:
        assert self.red_to is not None and self.green_from is not None
        if level <= self.red_to:
            return "red"
        return "green" if level >= self.green_from else "yellow"


@dataclass(frozen=True)
class Result:
    """One instrument's result for one key action or competency: a value (a level or a
    score), a colour, or the reason there is none."""

    value: float | None = None
    colour: str | None = None
    reason: str | None = None
    note: str | None = None


@dataclass(frozen=True)
class Framework:
    """A level's competencies in order, each with its key actions in order."""

    level: str
    competencies: tuple[tuple[str, tuple[str, ...]], ...]

    @property
    def key_actions(self) -> tuple[tuple[str, str], ...]:
        """(key action, its competency) in framework order."""
        return tuple((ka, code) for code, kas in self.competencies for ka in kas)


@dataclass(frozen=True)
class Params:
    rule: str
    colour_value: float
    neutral_band: float
    instruments: tuple[Instrument, ...]
    weights: Mapping[tuple[str, str], Mapping[str, int]]  # (scope, code) → {instrument: ‰}
    lookup: Mapping[tuple[int, int, int, int], int]  # (count, red, yellow, green) → rating

    def effective(self, competency: str, key_action: str) -> tuple[str | None, dict[str, int]]:
        """Where a key action's weights come from, and the instruments above 0 in them."""
        for scope in (("key_action", key_action), ("competency", competency), DEFAULT):
            found = self.weights.get(scope)
            if found:
                return scope[0], {code: w for code, w in found.items() if w > 0}
        return None, {}

    def snapshot(self, framework: Framework) -> dict[str, Any]:
        """Everything a level's results depend on but the results themselves."""
        counts = {len(kas) for _, kas in framework.competencies}
        known = {instrument.code for instrument in self.instruments}
        return {
            "rule": self.rule,
            "colour_value": self.colour_value,
            "neutral_band": self.neutral_band,
            "instruments": [
                {k: v for k, v in asdict(i).items() if k not in ("name", "description")}
                for i in self.instruments
            ],
            "framework": [[code, list(kas)] for code, kas in framework.competencies],
            "weights": {
                ka: [source, {k: w for k, w in sorted(set_.items()) if k in known}]
                for ka, competency in framework.key_actions
                for source, set_ in [self.effective(competency, ka)]
            },
            "lookup": sorted(
                [*key, rating] for key, rating in self.lookup.items() if key[0] in counts
            ),
        }


@dataclass(frozen=True)
class Contribution:
    instrument: str
    kind: str
    required: bool
    weight: int  # per mille, as configured
    value: float | None = None
    colour: str | None = None  # the result's colour, or a level's
    points: float | None = None
    used: float | None = None  # its share of the score, 0–1; None when left out or waiting
    reason: str | None = None  # why it has no value: missing, not_rated, not_assessed, flagged
    note: str | None = None


@dataclass(frozen=True)
class KeyActionResult:
    code: str
    competency: str
    status: str  # final | provisional | pending
    score: float | None
    colour: str | None
    weights_from: str | None
    contributions: tuple[Contribution, ...]
    waiting: tuple[str, ...] = ()  # required instruments without a value
    left_out: tuple[str, ...] = ()  # optional instruments without a value
    problem: str | None = None  # what keeps it pending besides a result

    @property
    def mark(self) -> str | None:
        return MARKS.get(self.colour or "")


@dataclass(frozen=True)
class CompetencyResult:
    code: str
    status: str  # final | provisional | pending | no_lookup
    red: int
    yellow: int
    green: int
    rating: int | None
    reason: str | None = None


@dataclass(frozen=True)
class Outcome:
    rule: str
    status: str  # final | provisional | pending
    key_actions: tuple[KeyActionResult, ...]
    competencies: tuple[CompetencyResult, ...]
    reasons: tuple[str, ...] = field(default=())  # why it is pending, for people


def points(instrument: Instrument, result: Result, colour_value: float) -> tuple[str | None, float]:
    """A result's colour (None for a score) and its points."""
    value = {"red": -colour_value, "yellow": 0.0, "green": colour_value}
    if instrument.kind == "score":
        assert result.value is not None
        return None, float(result.value)
    colour = result.colour if instrument.kind == "colour" else None
    if instrument.kind == "level":
        assert result.value is not None
        colour = instrument.level_colour(result.value)
    assert colour in value
    return colour, value[colour]


def colour_of(score: float, band: float) -> str:
    """Yellow inside the neutral band, edges included; else green above 0, red below."""
    value = round(score, PRECISION)
    if abs(value) <= band:
        return "yellow"
    return "green" if value > 0 else "red"


def _has_value(result: Result | None) -> bool:
    return result is not None and result.reason is None


def key_action(
    params: Params,
    competency: str,
    code: str,
    results: Mapping[tuple[str, str], Result],
) -> KeyActionResult:
    by_code = {instrument.code: instrument for instrument in params.instruments}
    source, weights = params.effective(competency, code)
    if source is None:
        return KeyActionResult(
            code, competency, "pending", None, None, None, (),
            problem="The level has no default weights.",
        )  # fmt: skip
    entries: list[tuple[Instrument, int, Result | None]] = []
    for instrument in params.instruments:  # in the instruments' order
        weight = weights.get(instrument.code, 0)
        if weight <= 0 or instrument.code not in by_code:
            continue
        target = competency if instrument.scope == "competency" else code
        entries.append((instrument, weight, results.get((instrument.code, target))))
    present = [(i, w, r) for i, w, r in entries if _has_value(r)]
    total = sum(w for _, w, _ in present)
    waiting = tuple(i.code for i, _, r in entries if not _has_value(r) and i.required)
    left_out = tuple(i.code for i, _, r in entries if not _has_value(r) and not i.required)
    contributions = []
    score = 0.0
    for instrument, weight, result in entries:
        if not _has_value(result):
            contributions.append(
                Contribution(
                    instrument.code,
                    instrument.kind,
                    instrument.required,
                    weight,
                    reason=result.reason if result else MISSING,
                    note=result.note if result else None,
                )
            )
            continue
        assert result is not None
        colour, found = points(instrument, result, params.colour_value)
        used = None if waiting or not total else weight / total
        if used is not None:
            score += used * found
        contributions.append(
            Contribution(
                instrument.code,
                instrument.kind,
                instrument.required,
                weight,
                value=result.value,
                colour=colour,
                points=round(found, PRECISION),
                used=None if used is None else round(used, PRECISION),
                note=result.note,
            )
        )
    if waiting or not present:
        problem = None if entries else "No instrument has a weight above 0 for it."
        return KeyActionResult(
            code, competency, "pending", None, None, source, tuple(contributions),
            waiting, left_out, problem,
        )  # fmt: skip
    score = round(score, PRECISION)
    return KeyActionResult(
        code,
        competency,
        "provisional" if left_out else "final",
        score,
        colour_of(score, params.neutral_band),
        source,
        tuple(contributions),
        waiting,
        left_out,
    )


def competency(params: Params, code: str, found: Sequence[KeyActionResult]) -> CompetencyResult:
    counts = {colour: sum(ka.colour == colour for ka in found) for colour in COLOURS}
    red, yellow, green = counts["red"], counts["yellow"], counts["green"]
    pending = [ka.code for ka in found if ka.status == "pending"]
    if pending:
        return CompetencyResult(
            code, "pending", red, yellow, green, None,
            f"Waiting for {', '.join(pending)}.",
        )  # fmt: skip
    rating = params.lookup.get((len(found), red, yellow, green))
    if rating is None:
        return CompetencyResult(
            code, "no_lookup", red, yellow, green, None,
            f"The rating lookup has no rating for {len(found)} key actions with {red} red,"
            f" {yellow} yellow and {green} green.",
        )  # fmt: skip
    status = "provisional" if any(ka.status == "provisional" for ka in found) else "final"
    return CompetencyResult(code, status, red, yellow, green, rating)


def integration_v1(
    framework: Framework, params: Params, results: Mapping[tuple[str, str], Result]
) -> Outcome:
    """Rule `integration@1` (the module's docstring)."""
    key_actions = tuple(
        key_action(params, competency_code, code, results)
        for competency_code, kas in framework.competencies
        for code in kas
    )
    by_competency: dict[str, list[KeyActionResult]] = {}
    for found in key_actions:
        by_competency.setdefault(found.competency, []).append(found)
    competencies = tuple(
        competency(params, code, by_competency.get(code, ())) for code, _ in framework.competencies
    )
    reasons = []
    waiting: dict[str, list[str]] = {}  # instrument → its key actions, with why when known
    for ka in key_actions:
        for entry in ka.contributions:
            if entry.instrument in ka.waiting:
                why = "" if entry.reason == MISSING else f" ({entry.reason.replace('_', ' ')})"
                waiting.setdefault(entry.instrument, []).append(f"{ka.code}{why}")
    if waiting:
        parts = [f"{code} on {', '.join(kas)}" for code, kas in sorted(waiting.items())]
        reasons.append(f"Waiting for {'; '.join(parts)}.")
    if problems := sorted({ka.problem for ka in key_actions if ka.problem}):
        reasons += problems
    reasons += [c.reason for c in competencies if c.status == "no_lookup" and c.reason]
    if any(c.status in ("pending", "no_lookup") for c in competencies):
        status = "pending"
    elif any(c.status == "provisional" for c in competencies):
        status = "provisional"
    else:
        status = "final"
    return Outcome(params.rule, status, key_actions, competencies, tuple(reasons))


RULES: dict[str, Callable[[Framework, Params, Mapping[tuple[str, str], Result]], Outcome]] = {
    "integration@1": integration_v1,
}
RULE = "integration@1"  # the rule a level starts with


# ── the rating lookup ────────────────────────────────────────────────────────


def combinations(count: int) -> list[tuple[int, int, int]]:
    """Every (red, yellow, green) of `count` key actions, most red first."""
    return [
        (red, yellow, count - red - yellow)
        for red in range(count, -1, -1)
        for yellow in range(count - red, -1, -1)
    ]


def suggested(count: int, red: int, green: int, scores: Iterable[int]) -> int:
    """The rating the lookup's fill rule gives: s = (green − red) / count, from −1 to 1,
    placed on the rating levels in order (half up)."""
    ordered = sorted(scores)
    share = (green - red) / count
    index = math.floor((share + 1) / 2 * (len(ordered) - 1) + 0.5 + 1e-9)
    return ordered[max(0, min(index, len(ordered) - 1))]
