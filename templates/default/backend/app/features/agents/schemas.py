"""Agents' request bodies. Validators raise ValueError with user-facing text."""

from typing import Literal

from pydantic import Field, field_validator, model_validator

from app.llm.templates import check_template
from app.schemas.models import Effort, Model


class AgentSettings(Model):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    provider_id: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=200)
    tools: list[str] = Field(default_factory=list, max_length=20)
    max_turns: int = Field(default=8, ge=1, le=20)
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=1_000_000)
    reasoning_effort: Effort | None = None

    @field_validator("tools")
    @classmethod
    def unique_tools(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(value))


class AgentWrite(AgentSettings):
    """A new agent; `instructions` become its prompt's system message."""

    instructions: str = Field(min_length=1, max_length=100_000)

    @model_validator(mode="after")
    def plain_instructions(self) -> "AgentWrite":
        check_template(self.instructions)
        return self


class AgentUpdate(AgentSettings):
    revision: int = Field(ge=1)


class AgentRunCreate(Model):
    input: str = Field(default="", max_length=100_000)
    # Stored images (POST /api/uploads/attachments) the agent sees with the input.
    attachments: list[str] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def something_to_work_on(self) -> "AgentRunCreate":
        if not self.input.strip() and not self.attachments:
            raise ValueError("Give the agent an input or an image.")
        return self


class AgentDecision(Model):
    decision: Literal["approved", "rejected"]
    # The call decided on, as the run named it (its `approval_label`): a run that waits on
    # another call by now answers 409, so a decision never lands on a call nobody saw.
    approval_label: str = Field(min_length=1, max_length=40)
    # A rejection's note, which the agent reads with the news that the call didn't run.
    reason: str | None = Field(default=None, max_length=500)
