"""The checks code makes (app/features/evals/checks.py)."""

import time

import pytest
from pydantic import ValidationError

from app.features.evals.checks import grade, problem
from app.features.evals.schemas import Check


def passes(kind: str, answer: str, expected: str = "", value: str = "") -> bool:
    return grade(Check(kind=kind, value=value), answer, expected).passed


@pytest.mark.parametrize(
    ("answer", "expected", "same"),
    [
        ("Paris", "Paris", True),
        (" Paris\n", "Paris", True),
        ("paris", "Paris", False),
        ('{"b": 1.0, "a": [1, 2]}', '{"a":[1,2],"b":1}', True),  # JSON, however laid out
        ('{"a": [2, 1]}', '{"a": [1, 2]}', False),
        ('{"a": true}', '{"a": 1}', False),
        ("1.0", "1", False),  # only objects and lists are read as JSON
    ],
)
def test_equals(answer: str, expected: str, same: bool) -> None:
    assert passes("equals", answer, expected) is same


def test_contains_its_text_or_else_the_expected_answer_in_any_case() -> None:
    assert passes("contains", "The capital is PARIS.", value="paris")
    assert passes("contains", "The capital is Paris.", expected="Paris\n")
    assert not passes("contains", "The capital is Rome.", expected="Paris")
    # The check's own text counts, whatever the case expects.
    assert not passes("contains", "Paris", expected="Paris", value="Rome")


def test_matches_a_pattern_anywhere_in_the_answer() -> None:
    assert passes("matches", "Total: 1,250", value=r"\d,\d{3}\b")
    assert not passes("matches", "Total: none", value=r"\d")


def test_a_pattern_may_count_its_repeats() -> None:
    uuid = r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"
    assert passes("matches", "0f8fad5b-d9cb-469f-a165-70867728950e", value=uuid)


def test_a_pattern_that_never_ends_fails_the_answer_instead_of_holding_the_worker() -> None:
    started = time.monotonic()
    verdict = grade(Check(kind="matches", value=r"(a|aa)+$"), "a" * 200 + "!", "")
    assert not verdict.passed and "too long" in verdict.reason
    assert time.monotonic() - started < 5


def test_fields_hold_the_expected_ones_and_say_what_differs() -> None:
    expected = '{"total": 12, "buyer": {"name": "Ayu"}, "paid": true}'
    assert passes(
        "fields", '{"total": 12.0, "buyer": {"name": "Ayu", "id": 7}, "paid": true}', expected
    )
    assert passes("fields", 'Here:\n{"total":12,"buyer":{"name":"Ayu"},"paid":true}', expected)
    verdict = grade(Check(kind="fields"), '{"total": 21, "buyer": {}, "paid": true}', expected)
    assert not verdict.passed
    assert verdict.reason == "total is 21, not 12; buyer.name is missing"
    assert not passes("fields", "No JSON here.", expected)


def test_a_check_says_when_it_cant_be_made_on_a_case() -> None:
    assert problem(Check(kind="equals"), " ") == "no expected answer"
    assert problem(Check(kind="contains"), "") == "no expected answer"
    assert problem(Check(kind="contains", value="x"), "") is None
    assert problem(Check(kind="judge", value="It is polite."), "") is None
    assert problem(Check(kind="fields"), "[1]") == "an expected answer that isn't a JSON object"
    assert problem(Check(kind="fields"), "{}") is None


@pytest.mark.parametrize(
    "check",
    [
        {"kind": "judge"},
        {"kind": "matches"},
        {"kind": "matches", "value": "("},
        {"kind": "matches", "value": "(" * 900 + ")" * 900},
        {"kind": "matches", "value": "(?:a{3000}){1000}"},
        {"kind": "matches", "value": "(?:a{3000,}){0,1000}"},
        {"kind": "equals", "value": "x"},
        {"kind": "unknown"},
    ],
)
def test_a_check_that_makes_no_sense_is_refused(check: dict) -> None:
    with pytest.raises(ValidationError):
        Check.model_validate(check)
