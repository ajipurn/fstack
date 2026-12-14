"""Request bodies. Validators raise ValueError with user-facing text."""

import re
from typing import Annotated, Any, Literal
from zoneinfo import available_timezones

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.permissions import everything
from app.llm.backends import (
    AZURE_AI_HOST,
    FOUNDRY_CLAUDE_URL,
    FOUNDRY_OPENAI_URL,
    WORKERS_AI_URL,
    Catalog,
)
from app.llm.templates import check_template, placeholders


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


# ── auth ─────────────────────────────────────────────────────────────────────


class Login(Model):
    key: str = Field(min_length=1, max_length=512)


# ── roles ────────────────────────────────────────────────────────────────────


class RoleWrite(Model):
    name: str = Field(min_length=1, max_length=160)
    permissions: list[str] = Field(default_factory=list, max_length=200)

    @field_validator("permissions")
    @classmethod
    def known_permissions(cls, value: list[str]) -> list[str]:
        """Only what the registry lists (core/permissions, a feature's too): else a 422."""
        listed, known = list(dict.fromkeys(value)), everything()
        if unknown := [p for p in listed if p not in known]:
            raise ValueError(f"Unknown permission: {', '.join(unknown)}.")
        return listed


# ── members ──────────────────────────────────────────────────────────────────


MemberName = Annotated[str, Field(min_length=1, max_length=160)]


class NewMembers(Model):
    names: list[MemberName] = Field(min_length=1, max_length=50)
    role_id: str = Field(min_length=1, max_length=80)

    @field_validator("names")
    @classmethod
    def unique_names(cls, value: list[str]) -> list[str]:
        """One member per name, whatever its case: the first spelling stays."""
        names: dict[str, str] = {}
        for name in value:
            names.setdefault(name.casefold(), name)
        return list(names.values())


class MemberWrite(Model):
    role_id: str = Field(min_length=1, max_length=80)
    name: MemberName | None = None


# ── providers ────────────────────────────────────────────────────────────────

ProviderKind = Literal["openai", "anthropic", "bedrock", "google"]


class ProviderWrite(Model):
    name: str = Field(min_length=1, max_length=160)
    kind: ProviderKind
    protocol: Literal["chat", "responses"] = "chat"
    base_url: str = Field(default="", max_length=500)
    region: str = Field(default="", max_length=60)
    catalog_id: Catalog | Literal[""] = ""  # blank: the kind's own (default_catalog)
    # Filled from the provider's model list ("Load models"), not typed in. A Foundry
    # resource can't list its deployments: there these are the typed-in deployment names.
    models: list[str] = Field(default_factory=list, max_length=2000)
    enabled: bool = True
    # Blank secret fields keep the stored secret on update.
    api_key: str = Field(default="", max_length=4000)
    aws_access_key_id: str = Field(default="", max_length=200)
    aws_secret_access_key: str = Field(default="", max_length=400)

    @field_validator("models")
    @classmethod
    def unique_models(cls, value: list[str]) -> list[str]:
        cleaned = list(dict.fromkeys(m.strip() for m in value if m.strip()))
        if any(len(m) > 200 for m in cleaned):
            raise ValueError("Model ids must be at most 200 characters.")
        return cleaned

    @model_validator(mode="after")
    def per_kind(self) -> "ProviderWrite":
        if self.base_url:
            if not re.match(r"^https?://[^\s/?#]+[^\s?#]*$", self.base_url):
                raise ValueError("Base URL must be an http(s) URL without query or fragment.")
            self.base_url = self.base_url.rstrip("/")
            if re.search(r"/(chat/completions|responses|messages)$", self.base_url):
                raise ValueError("Use the API root as base URL, e.g. https://api.openai.com/v1.")
            cloudflare = re.match(r"^https?://api\.cloudflare\.com(/|$)", self.base_url, re.I)
            if self.kind == "openai" and cloudflare and not WORKERS_AI_URL.match(self.base_url):
                raise ValueError(
                    "Workers AI's base URL is https://api.cloudflare.com/client/v4/accounts/"
                    "<account id>/ai/v1, with your 32-character account id."
                )
            if AZURE_AI_HOST.match(self.base_url):
                if self.kind == "openai" and not FOUNDRY_OPENAI_URL.match(self.base_url):
                    raise ValueError(
                        "Microsoft Foundry's base URL is https://<resource>.openai.azure.com"
                        "/openai/v1, with your resource name."
                    )
                if self.kind == "anthropic" and not FOUNDRY_CLAUDE_URL.match(self.base_url):
                    raise ValueError(
                        "Claude in Microsoft Foundry is at https://<resource>.services.ai"
                        ".azure.com/anthropic, with your resource name."
                    )
        if self.kind == "bedrock" and not re.fullmatch(r"[a-z]{2}(-[a-z]+)+-\d", self.region):
            raise ValueError("Bedrock needs an AWS region such as us-east-1.")
        if self.kind != "openai":
            self.protocol = "chat"
        return self


class ProviderUpdate(ProviderWrite):
    revision: int = Field(ge=1)


class ProviderProbe(ProviderWrite):
    provider_id: str = ""  # reuse the stored secret for an unsaved edit
    model: str = ""


# ── prompts ──────────────────────────────────────────────────────────────────


class PromptBody(Model):
    system: str = Field(default="", max_length=100_000)
    # The user message the model receives; usually carries the input variables.
    user_template: str = Field(min_length=1, max_length=100_000)
    note: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def templates(self) -> "PromptBody":
        check_template(self.system)
        check_template(self.user_template)
        return self

    @property
    def variables(self) -> list[str]:
        return placeholders(self.system, self.user_template)


class PromptCreate(PromptBody):
    key: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,79}$")
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)


class PromptMeta(Model):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    revision: int = Field(ge=1)


class DraftSave(PromptBody):
    revision: int = Field(ge=1)


class Publish(Model):
    revision: int = Field(ge=1)
    note: str = Field(default="", max_length=500)
    activate: bool = True


class Activate(Model):
    version_id: str


# ── runs ─────────────────────────────────────────────────────────────────────

# How long a reasoning model thinks before it answers. None = the model's own default (not
# sent); the dashboard offers it on the models its catalog says reason.
Effort = Literal["low", "medium", "high"]


class RunPrompt(Model):
    """One run: a prompt, a provider and a model. Everything else is optional."""

    prompt_key: str = Field(min_length=1, max_length=80)
    variables: dict[str, Any] = Field(default_factory=dict)
    provider_id: str = Field(min_length=1, max_length=160)  # id, or the provider's name
    model: str = Field(min_length=1, max_length=200)
    prompt_version_id: str | None = None  # default: the prompt's active version
    # Parse the reply with this prompt's schema (app/llm/outputs.py) instead of its own:
    # a replacement prompt standing in for a stage keeps the stage's schema.
    output: str | None = Field(default=None, min_length=1, max_length=80)
    # None = the model's own default.
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=1_000_000)
    reasoning_effort: Effort | None = None
    # The cap for the one retry after an answer cut off at max_tokens. None = twice
    # max_tokens, at most the model's output limit (models.dev); with max_tokens unset
    # there is no retry unless this is set.
    truncation_max_tokens: int | None = Field(default=None, ge=1, le=1_000_000)
    # Extra tries for failures the provider never processed (rate limit, overload, an
    # endpoint that couldn't be reached).
    retries: int = Field(default=2, ge=0, le=5)


# ── models / jobs ────────────────────────────────────────────────────────────


class UnitRates(Model):
    """Rates for what isn't text tokens (pricing.UNIT_KEYS). USD per 1M audio tokens or
    image tokens sent, per minute of audio heard, per 1M characters spoken."""

    input_audio: float | None = Field(default=None, ge=0, le=100_000)
    output_audio: float | None = Field(default=None, ge=0, le=100_000)
    input_image: float | None = Field(default=None, ge=0, le=100_000)
    audio_minute: float | None = Field(default=None, ge=0, le=100_000)
    characters: float | None = Field(default=None, ge=0, le=100_000)


class ChatMessage(Model):
    role: Literal["user", "assistant"]
    content: str = Field(default="", max_length=100_000)
    # Stored images (POST /api/uploads/attachments) sent with a user message.
    attachments: list[str] = Field(default_factory=list, max_length=8)


class PlaygroundChat(Model):
    """One turn of a Playground conversation: the whole conversation so far, every time."""

    provider_id: str = Field(min_length=1, max_length=160)  # id, or the provider's name
    model: str = Field(min_length=1, max_length=200)
    system: str = Field(default="", max_length=100_000)
    messages: list[ChatMessage] = Field(min_length=1, max_length=200)
    # {{placeholders}} in the system message and the user messages take these values.
    variables: dict[str, str] = Field(default_factory=dict, max_length=50)
    # A prompt version the system message came from: its calls are recorded under it.
    prompt_version_id: str | None = Field(default=None, max_length=80)
    tools: list[str] = Field(default_factory=list, max_length=20)  # read-only ones only
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=1_000_000)
    reasoning_effort: Effort | None = None
    retries: int = Field(default=2, ge=0, le=5)

    @model_validator(mode="after")
    def a_user_asks_last(self) -> "PlaygroundChat":
        if self.messages[-1].role != "user":
            raise ValueError("The last message must be the user's.")
        if any(m.attachments for m in self.messages if m.role == "assistant"):
            raise ValueError("Only user messages take attachments.")
        if any(not m.content and not m.attachments for m in self.messages):
            raise ValueError("A message needs text or an attachment.")
        return self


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
    # A rejection's note, which the agent reads with the news that the call didn't run.
    reason: str | None = Field(default=None, max_length=500)


class PriceKey(Model):
    catalog_id: Catalog
    model_id: str = Field(min_length=1, max_length=200)


class PriceKeys(Model):
    """Catalog models to delete or restore (Models page)."""

    models: list[PriceKey] = Field(min_length=1, max_length=1000)

    def pairs(self) -> list[tuple[str, str]]:
        return [(m.catalog_id, m.model_id) for m in self.models]


class ManualPrice(Model):
    catalog_id: Catalog
    model_id: str = Field(min_length=1, max_length=200)
    name: str = Field(default="", max_length=200)
    input: float | None = Field(default=None, ge=0, le=100_000)
    output: float | None = Field(default=None, ge=0, le=100_000)
    cache_read: float | None = Field(default=None, ge=0, le=100_000)
    cache_write: float | None = Field(default=None, ge=0, le=100_000)
    units: UnitRates = Field(default_factory=UnitRates)

    @property
    def unit_rates(self) -> dict[str, float]:
        return {key: rate for key, rate in self.units.model_dump().items() if rate is not None}

    @model_validator(mode="after")
    def some_price(self) -> "ManualPrice":
        if (self.input is None) != (self.output is None):
            raise ValueError("Enter both the input and the output rate, or neither.")
        if self.input is None and not self.unit_rates:
            raise ValueError("Enter token rates or a unit rate.")
        return self


class JobCreate(Model):
    kind: str = Field(min_length=1, max_length=80)
    payload: dict[str, Any] = Field(default_factory=dict)
    # Higher is claimed first (-100 to 100, checked by the jobs service).
    priority: int = 0


# ── audio ────────────────────────────────────────────────────────────────────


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


# ── settings ─────────────────────────────────────────────────────────────────

NavPosition = Literal["top", "side"]
Accent = Literal["project", "iris", "blue", "jade", "amber", "rose"]
Density = Literal["compact", "default", "comfortable"]
Radius = Literal["none", "small", "medium", "large", "full"]
Scale = Literal[90, 95, 100, 105, 110]


def _zone(name: str) -> str:
    if name not in available_timezones():
        raise ValueError(f"{name!r} is not a time zone (an IANA name such as Asia/Jakarta).")
    return name


TimeZone = Annotated[str, AfterValidator(_zone)]


class SettingsUpdate(Model):
    """Fields left out keep their value."""

    nav_position: NavPosition | None = None
    accent: Accent | None = None
    density: Density | None = None
    radius: Radius | None = None
    scale: Scale | None = None
    timezone: TimeZone | None = None
