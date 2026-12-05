"""Request bodies of the integration routes (api/routes/integration.py)."""

import math
from typing import Literal

from pydantic import Field, field_validator

from app.schemas.models import Model

# Who did it: the name the dashboard asks for once and keeps in the browser.
Reviewer = Field(min_length=1, max_length=160)
WeightSet = dict[str, int]  # instrument code → per mille


class InstrumentWrite(Model):
    code: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=1000)
    scope: Literal["key_action", "competency"]
    kind: Literal["colour", "level", "score"]
    required: bool
    level_min: int | None = Field(default=None, ge=-1000, le=1000)
    level_max: int | None = Field(default=None, ge=-1000, le=1000)
    red_to: int | None = Field(default=None, ge=-1000, le=1000)
    green_from: int | None = Field(default=None, ge=-1000, le=1000)


class InstrumentsWrite(Model):
    """Every instrument, in order: the ones left out are removed."""

    instruments: list[InstrumentWrite] = Field(max_length=50)
    reviewer: str = Reviewer


class LevelWrite(Model):
    """A level's parameters and every weight set: the custom sets left out are removed."""

    revision: int = Field(ge=0)
    colour_value: float = Field(gt=0, le=1)
    neutral_band: float = Field(ge=0, lt=1)
    default: WeightSet | None = None
    competencies: dict[str, WeightSet] = Field(default_factory=dict, max_length=500)
    key_actions: dict[str, WeightSet] = Field(default_factory=dict, max_length=2000)
    reviewer: str = Reviewer

    @field_validator("colour_value", "neutral_band")
    @classmethod
    def finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("A number, please.")
        return value


class LookupRow(Model):
    key_action_count: int = Field(ge=1, le=20)
    red: int = Field(ge=0, le=20)
    yellow: int = Field(ge=0, le=20)
    green: int = Field(ge=0, le=20)
    rating: int = Field(ge=0, le=100)


class LookupWrite(Model):
    """The whole lookup: rows left out are removed."""

    rows: list[LookupRow] = Field(max_length=5000)
    reviewer: str = Reviewer


class LookupFill(Model):
    """Fill combinations from the rule; `counts` defaults to the library's key action counts."""

    counts: list[int] | None = Field(default=None, max_length=20)
    overwrite: bool = False
    reviewer: str = Reviewer


class SourceWrite(Model):
    rating_source: Literal["import", "integration"]
    reviewer: str = Reviewer


class ExportRequest(Model):
    level: str | None = Field(default=None, max_length=40)
    participant_ids: list[str] | None = Field(default=None, max_length=5000)
