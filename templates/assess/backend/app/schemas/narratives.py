"""Request bodies of the narratives routes (api/routes/narratives.py)."""

import math

from pydantic import Field, field_validator

from app.schemas.models import Model

# Who did it: the name the dashboard asks for once and keeps in the browser.
Reviewer = Field(min_length=1, max_length=160)


class ParticipantWrite(Model):
    ref: str = Field(min_length=1, max_length=80)
    email: str | None = Field(default=None, max_length=320)
    name: str = Field(min_length=1, max_length=255)
    level: str = Field(min_length=1, max_length=40)
    reviewer: str = Reviewer


class RatingLevelWrite(Model):
    score: int = Field(ge=0, le=100)
    label: str = Field(min_length=1, max_length=80)
    interpretation: str = Field(default="", max_length=1000)
    band_start: float
    band_end: float

    @field_validator("band_start", "band_end")
    @classmethod
    def finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("A band starts and ends at a number.")
        return value


class RatingLevelsWrite(Model):
    """Every level: the ones left out are removed."""

    levels: list[RatingLevelWrite] = Field(min_length=1, max_length=20)
    reviewer: str = Reviewer
