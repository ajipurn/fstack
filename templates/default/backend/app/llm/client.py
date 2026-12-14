"""One model call through the provider's adapter (`app/llm/providers/`): a prompt, a
conversation, or a conversation streamed as it arrives."""

import time
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field

from app.llm.backends import (
    LENGTH,
    Answer,
    CalledTool,
    Delta,
    ModelSpec,
    ToolDefinition,
    Turn,
    Usage,
    foundry_root,
    model_listing,
    provider,
    secret_values,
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
from app.llm.templates import normalize, placeholders, render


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
    # What the provider returned of the model's reasoning (a summary or its thinking), if any.
    reasoning: str = ""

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
        streamed: bool = False,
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
        self.streamed = streamed  # pieces of the answer were already shown: never resent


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


def _failed(
    exc: Exception, spec: ModelSpec, started: float, *, streamed: bool = False
) -> "CallFailed":
    """A failed request as a CallFailed: a safe message and how (or whether) to retry."""
    return CallFailed(
        public_message(exc, secret_values(spec.secret)),
        Usage(),
        round((time.monotonic() - started) * 1000),
        retryable=not streamed and retryable(exc),
        rate_limited=rate_limited(exc),
        unreachable=unreachable(exc),
        retry_after=retry_after(exc),
        rejects_temperature=not streamed
        and spec.temperature is not None
        and rejects_temperature(exc),
        needs_responses=not streamed
        and spec.kind == "openai"
        and spec.protocol == "chat"
        and needs_responses(exc),
        streamed=streamed,
    )


def complete(
    spec: ModelSpec, system: str, user: str, variables: dict[str, str] | None = None
) -> Completion:
    """`system` may hold {{placeholders}}, rendered from `variables`; `user` is final text."""
    variables = variables or {}
    system = normalize(system)
    rendered = render(system, {k: variables.get(k, "") for k in placeholders(system)})
    started = time.monotonic()
    try:
        answer = provider(spec).send(rendered, [Turn("user", user)])
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        raise _failed(exc, spec, started) from exc
    elapsed = round((time.monotonic() - started) * 1000)
    return Completion(answer.text.strip(), answer.usage, elapsed, answer.finish_reason)


def _reply(answer: Answer, started: float) -> Reply:
    return Reply(
        answer.text.strip(),
        answer.calls,
        answer.usage,
        round((time.monotonic() - started) * 1000),
        answer.finish_reason,
        answer.reasoning.strip(),
    )


def chat(
    spec: ModelSpec, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
) -> Reply:
    """One answer to a conversation (`turns`, oldest first). `tools` are offered, never run:
    the calls the model asks for come back in `Reply.calls` for the caller to run (or to
    ask a person first) and answer with tool turns in the next request."""
    started = time.monotonic()
    try:
        answer = provider(spec).send(normalize(system), turns, tools)
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        raise _failed(exc, spec, started) from exc
    return _reply(answer, started)


def chat_stream(
    spec: ModelSpec, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
) -> Iterator[Delta | Reply]:
    """`chat`, as it arrives: the answer's `Delta`s (text, reasoning), then its `Reply`. A
    failure after a piece was yielded is `streamed`: it can't be retried unseen."""
    started = time.monotonic()
    streamed = False
    try:
        for item in provider(spec).stream(normalize(system), turns, tools):
            if isinstance(item, Delta):
                streamed = True
                yield item
            else:
                yield _reply(item, started)
    except CallFailed:
        raise
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        raise _failed(exc, spec, started, streamed=streamed) from exc
