"""The judge answers typed JSON: a verdict on each criterion."""

from pydantic import BaseModel, Field

JUDGE_PROMPT = "eval-judge"


class Criterion(BaseModel):
    number: int = Field(description="The criterion's number")
    reason: str = Field(description="One short sentence: what in the answer decides it")
    passed: bool = Field(description="Whether the answer meets the criterion")


class Judgement(BaseModel):
    criteria: list[Criterion] = Field(description="Every criterion, once")


OUTPUTS: dict[str, type[BaseModel]] = {JUDGE_PROMPT: Judgement}
