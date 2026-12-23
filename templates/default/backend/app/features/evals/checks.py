"""The checks code can make: does an answer equal, contain, match or agree with what was
expected? The ones a model makes are judge.py's."""

import json
from dataclasses import dataclass
from typing import Any

import regex

from app.features.evals.schemas import Check
from app.llm.output import extract_json

# The longest a pattern may search one answer: some take forever on the wrong text, and `re`
# would hold up the whole worker while they do.
PATTERN_SECONDS = 1.0


@dataclass(frozen=True)
class Verdict:
    passed: bool
    reason: str = ""  # why not, or the judge's either way


def uses_expected(check: Check) -> bool:
    return check.kind in ("equals", "fields") or (check.kind == "contains" and not check.value)


def problem(check: Check, expected: str) -> str | None:
    """Why the check can't be made on a case with this expected answer."""
    if not uses_expected(check):
        return None
    if not expected.strip():
        return "no expected answer"
    if check.kind == "fields" and not isinstance(_json(expected), dict):
        return "an expected answer that isn't a JSON object"
    return None


def grade(check: Check, answer: str, expected: str) -> Verdict:
    if check.kind == "equals":
        return _equals(answer, expected)
    if check.kind == "contains":
        wanted = (check.value or expected).strip()
        found = wanted.casefold() in answer.casefold()
        return Verdict(found, "" if found else f"It doesn't contain “{_short(wanted)}”.")
    if check.kind == "matches":
        try:
            found = regex.search(check.value, answer, timeout=PATTERN_SECONDS) is not None
        except TimeoutError:
            return Verdict(False, "The pattern took too long on this answer.")
        return Verdict(found, "" if found else "It doesn't match the pattern.")
    if check.kind == "fields":
        return _fields(answer, expected)
    raise ValueError(f"{check.kind} isn't a check code makes.")


def _short(value: Any) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return text if len(text) <= 120 else f"{text[:119]}…"


def _json(text: str) -> Any:
    try:
        return json.loads(text)
    except (ValueError, RecursionError):
        return None


def _same(a: Any, b: Any) -> bool:
    """Equal as JSON: 1 is 1.0, and never true."""
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[key], b[key]) for key in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(map(_same, a, b))
    return a == b


def _equals(answer: str, expected: str) -> Verdict:
    wanted, given = _json(expected), _json(answer)
    if isinstance(wanted, (dict, list)) and given is not None:  # however each is laid out
        same = _same(wanted, given)
    else:
        same = answer.strip() == expected.strip()
    return Verdict(same, "" if same else "It isn't the expected answer.")


def _fields(answer: str, expected: str) -> Verdict:
    """Every field the expected JSON has, with its value: others in the answer don't count."""
    given = _json(extract_json(answer))
    if not isinstance(given, dict):
        return Verdict(False, "It isn't a JSON object.")
    wrong = _differences(_json(expected), given)
    more = f", and {len(wrong) - 3} more" if len(wrong) > 3 else ""
    return Verdict(not wrong, f"{'; '.join(wrong[:3])}{more}" if wrong else "")


def _differences(wanted: dict[str, Any], given: dict[str, Any], at: str = "") -> list[str]:
    found: list[str] = []
    for key, value in wanted.items():
        path = f"{at}{key}"
        if key not in given:
            found.append(f"{path} is missing")
        elif isinstance(value, dict) and isinstance(given[key], dict):
            found += _differences(value, given[key], f"{path}.")
        elif not _same(value, given[key]):
            found.append(f"{path} is {_short(given[key])}, not {_short(value)}")
    return found
