"""Audio's request bodies. Validators raise ValueError with user-facing text."""

from pydantic import Field

from app.schemas.models import Model


class TranscriptionCreate(Model):
    provider_id: str = Field(min_length=1, max_length=160)  # id, or the provider's name
    model: str = Field(min_length=1, max_length=200)
    # An ISO 639 code (en, pt, fil…), optionally with a region; left out, the model tells.
    language: str | None = Field(default=None, pattern=r"^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})?$")


class SpeechCreate(Model):
    provider_id: str = Field(min_length=1, max_length=160)  # id, or the provider's name
    model: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=4096)
    voice: str = Field(min_length=1, max_length=80)
    # How to say it (tone, pace, accent); models that take no instructions ignore them.
    instructions: str | None = Field(default=None, max_length=4096)
