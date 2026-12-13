"""One model call through llmfy, with usage captured even when the call fails."""

import time
import warnings
from collections.abc import Sequence
from dataclasses import dataclass, field

from llmfy import LLMfy, llmfy_usage_tracker

from app.llm.backends import (
    LENGTH,
    CalledTool,
    ModelSpec,
    ToolDefinition,
    Turn,
    Usage,
    build_model,
    chat_messages,
    foundry_root,
    model_listing,
    secret_values,
    tool_definitions,
    usage_from,
    watch,
)
from app.llm.errors import (
    needs_responses,
    public_message,
    rate_limited,
    rejects_temperature,
    retry_after,
    retryable,
    unreachable,
)
from app.llm.templates import normalize, placeholders


@dataclass(frozen=True)
class Completion:
    text: str
    usage: Usage
    latency_ms: int
    # Why the model stopped (backends.finish_reason): stop, length, content_filter,
    # tool_calls or the provider's own word; None when the provider didn't say.
    finish_reason: str | None = None

    @property
    def truncated(self) -> bool:
        """Cut off at max_tokens (or the context window), as the provider itself reports."""
        return self.finish_reason == LENGTH


@dataclass(frozen=True)
class Reply:
    text: str
    calls: tuple[CalledTool, ...]
    usage: Usage
    latency_ms: int
    finish_reason: str | None = None

    @property
    def truncated(self) -> bool:
        return self.finish_reason == LENGTH


class CallFailed(Exception):
    """Carries a safe message plus whatever usage the provider reported."""

    def __init__(
        self,
        message: str,
        usage: Usage,
        latency_ms: int,
        *,
        retryable: bool = False,
        rate_limited: bool = False,
        unreachable: bool = False,
        retry_after: float | None = None,
        rejects_temperature: bool = False,
        needs_responses: bool = False,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.usage = usage
        self.latency_ms = latency_ms
        self.retryable = retryable  # safe to try again: the provider never processed it
        self.rate_limited = rate_limited  # a 429: slow down, wait longer
        self.unreachable = unreachable  # no connection at all (DNS, refused): wait longer
        self.retry_after = retry_after  # seconds the provider asked to wait, if it said
        self.rejects_temperature = rejects_temperature  # send it again without temperature
        self.needs_responses = needs_responses  # send it again through the Responses API


@dataclass(frozen=True)
class Catalog:
    models: list[str]
    latency_ms: int
    deployments: bool = False  # typed in (Foundry), not listed by the provider
    media: dict[str, list[str]] = field(default_factory=dict)


def list_models(spec: ModelSpec, deployments: Sequence[str] = ()) -> Catalog:
    """The provider's model list: doubles as a connection test that costs no tokens."""
    started = time.monotonic()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            listing = model_listing(spec, deployments)
    except Exception as exc:  # noqa: BLE001 — every failure becomes a safe CallFailed
        elapsed = round((time.monotonic() - started) * 1000)
        raise CallFailed(public_message(exc, secret_values(spec.secret)), Usage(), elapsed) from exc
    elapsed = round((time.monotonic() - started) * 1000)
    return Catalog(
        listing.text,
        elapsed,
        deployments=bool(foundry_root(spec.kind, spec.base_url)),
        media=listing.media,
    )


def complete(
    spec: ModelSpec, system: str, user: str, variables: dict[str, str] | None = None
) -> Completion:
    """`system` may hold {{placeholders}} (rendered by llmfy); `user` is final text.

    A fresh LLMfy + usage tracker per call: no shared state between requests.
    """
    variables = variables or {}
    system = normalize(system)
    used = placeholders(system)
    started = time.monotonic()
    usage = Usage()
    try:
        model = build_model(spec)
        agent = LLMfy(model, system_message=system or None, input_variables=used or None)
        # llmfy warns for models missing from its bundled price list; we price
        # calls ourselves from models.dev, so those warnings are noise.
        with warnings.catch_warnings(), watch(model, spec) as reply:
            warnings.simplefilter("ignore")
            with llmfy_usage_tracker() as tracker:
                try:
                    result = agent.invoke(user, **{k: variables.get(k, "") for k in used})
                finally:
                    usage = usage_from(tracker.details, spec.kind)
        text = (result.result.content or "").strip()
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        elapsed = round((time.monotonic() - started) * 1000)
        raise CallFailed(
            public_message(exc, secret_values(spec.secret)),
            usage,
            elapsed,
            retryable=retryable(exc),
            rate_limited=rate_limited(exc),
            unreachable=unreachable(exc),
            retry_after=retry_after(exc),
            rejects_temperature=spec.temperature is not None and rejects_temperature(exc),
            needs_responses=spec.kind == "openai"
            and spec.protocol == "chat"
            and needs_responses(exc),
        ) from exc
    elapsed = round((time.monotonic() - started) * 1000)
    return Completion(text, usage, elapsed, reply.finish_reason)


def chat(
    spec: ModelSpec, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
) -> Reply:
    """One answer to a conversation (`turns`, oldest first). `tools` are offered, never run:
    the calls the model asks for come back in `Reply.calls` for the caller to run (or to
    ask a person first) and answer with tool turns in the next request."""
    started = time.monotonic()
    usage = Usage()
    try:
        model = build_model(spec)
        messages = chat_messages(model, normalize(system), turns)
        offered = tool_definitions(model, tools)
        with warnings.catch_warnings(), watch(model, spec) as reply:
            warnings.simplefilter("ignore")
            with llmfy_usage_tracker() as tracker:
                try:
                    response = model.generate(messages, tools=offered or None)
                finally:
                    usage = usage_from(tracker.details, spec.kind)
        calls = tuple(
            CalledTool(call.tool_call_id, call.name, dict(call.arguments or {}))
            for call in response.tool_calls or []
        )
        text = response.content.strip() if isinstance(response.content, str) else ""
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        elapsed = round((time.monotonic() - started) * 1000)
        raise CallFailed(
            public_message(exc, secret_values(spec.secret)),
            usage,
            elapsed,
            retryable=retryable(exc),
            rate_limited=rate_limited(exc),
            unreachable=unreachable(exc),
            retry_after=retry_after(exc),
            rejects_temperature=spec.temperature is not None and rejects_temperature(exc),
            needs_responses=spec.kind == "openai"
            and spec.protocol == "chat"
            and needs_responses(exc),
        ) from exc
    elapsed = round((time.monotonic() - started) * 1000)
    return Reply(text, calls, usage, elapsed, reply.finish_reason)
