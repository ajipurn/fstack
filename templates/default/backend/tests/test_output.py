import time

import pytest
from pydantic import BaseModel

from app.llm import outputs
from app.llm.output import OutputInvalid, check_ids, check_quotes, extract_json, parse
from app.services.runs import output_for


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ('```json\n{"a": 1}\n```', '{"a": 1}'),
        ('```JSON\r\n{"a": 1}\r\n```\r\n', '{"a": 1}'),
        ('  ```\n\n{"a": 1}```  \n', '{"a": 1}'),
        ('```json \t\n \n{"a": 1}\n\n```', '{"a": 1}'),
        ("```json\n```inner```\n{}\n```", "{}"),
        ('```json\n{"a": 1}\n```\nmore', '{"a": 1}'),
        ('Here: {"a": 1} done', '{"a": 1}'),
        ("```\n", "```\n"),
        # A whole value closed once too often: only the first complete object is read.
        ('{"a": 1}}', '{"a": 1}'),
        ('{"a": [1, {"b": 2}]}]}', '{"a": [1, {"b": 2}]}'),
        ('```json\n{"a": 1}\n}\n```', '{"a": 1}'),
        ('{"a": 1} {"a": 2}', '{"a": 1}'),
        ('{"a": "}"}}', '{"a": "}"}'),
        # Not JSON: handed on as it was, for validation to explain.
        ('{"a": 1, "b": ', '{"a": 1, "b": '),
        ("{oops} and {more}", "{oops} and {more}"),
    ],
)
def test_extract_json(text: str, expected: str) -> None:
    assert extract_json(text) == expected


@pytest.mark.parametrize("header", ["```", "```json"])
def test_extract_json_is_linear_on_an_unclosed_fence(header: str) -> None:
    # Took many seconds when the fence regex backtracked over every newline.
    text = header + "\n" * 100_000 + "x"
    started = time.perf_counter()
    assert extract_json(text) == text
    assert time.perf_counter() - started < 1.0


class Pair(BaseModel):
    a: int
    b: list[str]


def test_a_stray_closer_still_parses() -> None:
    assert parse(Pair, '{"a": 1, "b": ["x"]}]}') == {"a": 1, "b": ["x"]}
    with pytest.raises(OutputInvalid, match="b"):
        parse(Pair, '{"a": 1}}')


@pytest.mark.parametrize("depth", [10_000, 100_000])
def test_a_reply_nested_too_deep_is_invalid_output_not_a_crash(depth: int) -> None:
    # Past Python's recursion limit json's decoder raises RecursionError: it must come back
    # as OutputInvalid, so the run's correction round-trip still happens.
    deep = '{"a": 1, "b": ' + "[" * depth + "]" * depth + "}"
    assert extract_json(deep) == deep
    with pytest.raises(OutputInvalid, match="recursion limit"):
        parse(Pair, deep)


# ── validate_output helpers ──────────────────────────────────────────────────


def test_check_ids_names_every_id_at_fault() -> None:
    check_ids(["q1", "q2"], ["q2", "q1"])
    with pytest.raises(OutputInvalid) as invalid:
        check_ids(["q1", "q2", "q3"], ["q1", "q1", "q9"], what="question id")
    assert invalid.value.feedback == (
        "missing question ids: q2, q3; question ids that weren't asked for: q9;"
        " question ids answered more than once: q1"
    )


def test_check_ids_keeps_long_lists_short() -> None:
    with pytest.raises(OutputInvalid, match=r"missing ids: i0, .*, i9 and 5 more$"):
        check_ids([f"i{n}" for n in range(15)], [])


def test_check_quotes_wants_them_word_for_word() -> None:
    source = "The board approved the budget.\nHiring is paused until  March."
    check_quotes(source, ["approved the budget", "Hiring is paused until March", None, ""])
    with pytest.raises(OutputInvalid) as invalid:
        check_quotes(source, ["approved the budget", "hiring is paused", "budget was cut"])
    assert invalid.value.feedback == (
        'quotes not found word for word in the input: "hiring is paused", "budget was cut"'
    )


# ── families ─────────────────────────────────────────────────────────────────


class Short(BaseModel):
    text: str


class Long(BaseModel):
    paragraphs: list[str]


def test_prompt_families_share_a_schema(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(outputs, "OUTPUTS", {"digest_special": Pair})
    families = {"digest_": Short, "digest_long_": Long, "": Pair}
    monkeypatch.setattr(outputs, "FAMILIES", families, raising=False)
    assert output_for("digest_brief") is Short
    assert output_for("digest_long_v2") is Long  # the longest prefix wins
    assert output_for("digest_special") is Pair  # its own entry wins
    assert output_for("digest") is None  # an empty prefix matches nothing
    assert output_for("other") is None


def test_families_are_optional(monkeypatch: pytest.MonkeyPatch) -> None:
    # A project's outputs.py from before FAMILIES (OUTPUTS only) keeps working.
    monkeypatch.setattr(outputs, "OUTPUTS", {"digest": Pair})
    monkeypatch.delattr(outputs, "FAMILIES", raising=False)
    assert output_for("digest") is Pair and output_for("digest_brief") is None
