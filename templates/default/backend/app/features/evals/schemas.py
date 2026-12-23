"""Evals' request bodies. Validators raise ValueError with user-facing text."""

import re
from math import prod
from typing import Annotated, Literal

import regex
from pydantic import AfterValidator, Field, StringConstraints, model_validator

from app.llm.templates import NAME
from app.schemas.models import Effort, Model

MAX_CASES = 500
MAX_CANDIDATES = 4

# How far a pattern's repeat counts may multiply: compiling one spells them out, and holds up
# every other request while it does.
MAX_REPEATS = 100_000

CheckKind = Literal["equals", "contains", "matches", "fields", "judge"]


class Check(Model):
    """What an answer has to be. `value` is the text it contains, the pattern it matches, or
    the criterion the judge holds it to; `equals`, `fields`, and `contains` without a value
    take each case's expected answer instead."""

    kind: CheckKind
    value: str = Field(default="", max_length=2000)

    @model_validator(mode="after")
    def value_for_its_kind(self) -> "Check":
        if self.kind in ("equals", "fields") and self.value:
            raise ValueError("This check takes each case's expected answer, not a value.")
        if self.kind == "judge" and not self.value:
            raise ValueError("Say what the judge looks for.")
        if self.kind == "matches":
            if not self.value:
                raise ValueError("Give the pattern the answer has to match.")
            counts = [int(n) for n in re.findall(r"(\d+)\s*,?\s*\}", self.value)]
            if prod(max(n, 1) for n in counts) > MAX_REPEATS:
                raise ValueError("That pattern repeats too much: lower the counts in {…}.")
            try:
                regex.compile(self.value)
            except (regex.error, RecursionError) as invalid:
                raise ValueError(f"That pattern isn't a regular expression: {invalid}.") from None
        return self


class EvalSettings(Model):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    checks: list[Check] = Field(default_factory=list, max_length=10)


class EvalCreate(EvalSettings):
    prompt_key: str = Field(min_length=1, max_length=80)


class EvalUpdate(EvalSettings):
    revision: int = Field(ge=1)


def _variable(name: str) -> str:
    if not re.fullmatch(NAME, name):
        raise ValueError(
            f"'{name}' isn't a variable name (lowercase letters, digits and underscores)."
        )
    return name


# A case's texts go to the model as they were given: only the names are trimmed.
Text = Annotated[str, StringConstraints(strip_whitespace=False, max_length=100_000)]
VariableName = Annotated[str, AfterValidator(_variable)]


class CaseWrite(Model):
    name: str = Field(default="", max_length=160)
    variables: dict[VariableName, Text] = Field(default_factory=dict, max_length=50)
    expected: Text = ""


class CaseDelete(Model):
    ids: list[str] = Field(min_length=1, max_length=MAX_CASES)


class Candidate(Model):
    prompt_version_id: str | None = Field(default=None, max_length=80)  # default: the active one
    provider_id: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=200)
    reasoning_effort: Effort | None = None


class JudgeModel(Model):
    provider_id: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=200)


class RunCreate(Model):
    """The first candidate is the one the others are held against."""

    candidates: list[Candidate] = Field(min_length=1, max_length=MAX_CANDIDATES)
    judge: JudgeModel | None = None
