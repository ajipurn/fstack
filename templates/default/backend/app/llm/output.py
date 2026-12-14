"""Structured output without provider JSON modes: schema in the system prompt,
strict validation, one correction round-trip. Works with every provider kind.

A run's `validate_output` checks what the schema can't (every id answered once, quotes
found word for word) by raising OutputInvalid that names the items at fault; the
correction round-trip then tells the model which. `check_ids` and `check_quotes` cover
the two usual checks.

Which prompts answer typed JSON is `registered()`: app/llm/outputs.py's OUTPUTS with every
feature's (app/features/<f>/outputs.py) joined in."""

import json
import re
from collections import Counter
from collections.abc import Iterable
from typing import Any

from pydantic import BaseModel, ValidationError

from app.core.discover import collect
from app.llm import outputs

# The atomic group takes the opening line up to its last newline and never backtracks
# into it: retrying an earlier newline cannot match when the last one fails, and doing
# so made a reply of ``` plus many newlines cost quadratic time.
_FENCE = re.compile(r"^\s*```(?:json)?(?>\s*\n)(.*?)\n?```\s*$", re.S | re.I)
_DECODER = json.JSONDecoder()


class OutputInvalid(ValueError):
    def __init__(self, feedback: str) -> None:
        super().__init__(feedback)
        self.feedback = feedback


def schema_instructions(model: type[BaseModel]) -> str:
    schema = json.dumps(model.model_json_schema(), ensure_ascii=False)
    return (
        "\n\nRespond with a single JSON object only — no prose, no code fences. "
        f"It must validate against this JSON Schema:\n{schema}"
    )


def extract_json(text: str) -> str:
    """The first complete JSON object in a reply. Prose or a code fence around it, and
    whatever follows it (a stray `]` or `}`: some models close their answer once too
    often, and again when asked to correct it), are left out."""
    fenced = _FENCE.match(text)
    body = fenced.group(1) if fenced else text
    start = body.find("{")
    if start < 0:
        return body
    try:
        _, end = _DECODER.raw_decode(body, start)
    except (json.JSONDecodeError, RecursionError):
        # Not JSON, or nested past Python's recursion limit: validation says what's wrong.
        end = body.rfind("}") + 1
        return body[start:end] if start < end else body
    return body[start:end]


def parse(model: type[BaseModel], text: str) -> dict[str, Any]:
    try:
        return model.model_validate_json(extract_json(text)).model_dump(mode="json")
    except ValidationError as exc:
        problems = "; ".join(
            f"{'.'.join(str(p) for p in err['loc']) or 'root'}: {err['msg']}"
            for err in exc.errors()[:8]
        )
        raise OutputInvalid(problems) from exc


def correction(feedback: str) -> str:
    return (
        f"\n\nYour previous answer was rejected: {feedback}\nAnswer again with corrected JSON only."
    )


def check_ids(expected: Iterable[str], answered: Iterable[str], *, what: str = "id") -> None:
    """Raise OutputInvalid unless `answered` holds every expected id exactly once and no other."""
    want = list(dict.fromkeys(expected))
    counts = Counter(answered)
    known = set(want)
    problems = []
    if missing := [i for i in want if i not in counts]:
        problems.append(f"missing {what}s: {names(missing)}")
    if unknown := [i for i in counts if i not in known]:
        problems.append(f"{what}s that weren't asked for: {names(unknown)}")
    if repeated := [i for i, n in counts.items() if n > 1 and i in known]:
        problems.append(f"{what}s answered more than once: {names(repeated)}")
    if problems:
        raise OutputInvalid("; ".join(problems))


def check_quotes(source: str, quotes: Iterable[str | None], *, what: str = "quote") -> None:
    """Raise OutputInvalid naming every quote that isn't in `source` word for word (a run of
    whitespace matches any other; case and punctuation must match). Empty quotes pass."""
    text = _squash(source)
    wrong = [q for q in quotes if q and q.strip() and _squash(q) not in text]
    if wrong:
        shown = [json.dumps(_squash(q)[:80], ensure_ascii=False) for q in wrong]
        raise OutputInvalid(f"{what}s not found word for word in the input: {names(shown)}")


def names(items: Iterable[object], limit: int = 10) -> str:
    """`a, b, c` — at most `limit` of them, then how many more."""
    listed = [str(item) for item in items]
    shown = ", ".join(listed[:limit])
    return f"{shown} and {len(listed) - limit} more" if len(listed) > limit else shown


def _squash(text: str) -> str:
    return " ".join(text.split())


def registered() -> dict[str, type[BaseModel]]:
    """outputs.OUTPUTS with every feature's OUTPUTS (app/features/<f>/outputs.py) joined in;
    a key two of them list fails here. Read when called, so a feature imported first, or a
    test that patches outputs.OUTPUTS, is always seen; the features are imported on the
    first call only (discover.parts is cached). The API and the worker call it as they
    start."""
    return collect(outputs.OUTPUTS, "outputs", "OUTPUTS")
