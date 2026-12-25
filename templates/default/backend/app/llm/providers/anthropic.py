"""Anthropic Messages (Claude), and Microsoft Foundry's Claude endpoint."""

import base64
import re
from collections.abc import Iterator, Sequence
from typing import Any

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage

# On a block: Claude keeps the prompt up to and including it for five minutes from its last
# use, and reads it back for a tenth of the price or less. Too short a prompt isn't kept.
KEPT = {"cache_control": {"type": "ephemeral"}}
# Where Claude itself answers. Another server that speaks this API may refuse the mark.
_CLAUDE = re.compile(r"^(?:$|https://api\.anthropic\.com(?:/|$))", re.IGNORECASE)


class Messages:
    def __init__(self, spec: ModelSpec) -> None:
        self.spec = spec

    def messages(self, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
        """The `messages` parameter; the system prompt goes beside it, as `system`."""
        out: list[dict[str, Any]] = []
        results: list[dict[str, Any]] | None = None  # answers to the last assistant's calls
        for turn in turns:
            if turn.role == "tool":
                if results is None:  # one user message holds every result of a turn
                    results = []
                    out.append({"role": "user", "content": results})
                results.append(
                    {"type": "tool_result", "tool_use_id": turn.call_id, "content": turn.result}
                )
                continue
            results = None
            content: list[dict[str, Any]] = (
                [{"type": "text", "text": turn.text}] if turn.text else []
            )
            if turn.role == "user":
                content += [image(data, mime) for data, mime in turn.images]
            elif turn.role == "assistant":
                content += [
                    {"type": "tool_use", "id": call.id, "name": call.name, "input": call.arguments}
                    for call in turn.calls
                ]
            else:
                raise ValueError(f"Unknown role: {turn.role}")
            out.append({"role": turn.role, "content": content})
        return out

    def tools(self, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
        return [
            {
                "name": tool.name,
                "description": tool.description,
                "input_schema": backends.plain_schema(tool.schema),
            }
            for tool in tools
        ]

    def _params(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition]
    ) -> dict[str, Any]:
        spec = self.spec
        # The API requires max_tokens; runs fill in the model's output limit.
        params: dict[str, Any] = {
            "model": spec.model,
            "max_tokens": spec.max_tokens or 4096,
            "messages": self.messages(system, turns),
        }
        # No temperature: the SDK speaks API version 2026-10-21, which refuses it on every model.
        if system:
            params["system"] = system
        claude = _CLAUDE.match(spec.base_url) or backends.foundry_root(spec.kind, spec.base_url)
        if claude and backends.goes_on(turns, tools):
            # The tools and system prompt, which an agent's other sessions share, and then
            # the conversation so far, which the next request repeats.
            if system:
                params["system"] = [{"type": "text", "text": system, **KEPT}]
            if last := params["messages"][-1]["content"]:
                last[-1] |= KEPT
        if spec.effort is not None:
            # Newer Claude models omit their thinking unless asked: its summary is the
            # reasoning a reply shows.
            params["thinking"] = {"type": "adaptive", "display": "summarized"}
            params["output_config"] = {"effort": spec.effort}
        if tools:
            params["tools"] = self.tools(tools)
        return params

    def send(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Answer:
        params = self._params(system, turns, tools)
        try:
            message = backends._anthropic(self.spec).messages.create(**params)
        except Exception as exc:
            raise failure(exc) from exc
        return answer_of(message)

    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Iterator[Delta | Answer]:
        params = self._params(system, turns, tools)
        try:
            # The SDK's stream helper gathers the whole message (tool input, usage, stop
            # reason) from the events, so a streamed answer is read like a sent one.
            with backends._anthropic(self.spec).messages.stream(**params) as events:
                for event in events:
                    if event.type == "text" and event.text:
                        yield Delta("text", event.text)
                    elif event.type == "thinking" and event.thinking:
                        yield Delta("reasoning", event.thinking)
                message = events.get_final_message()
        except Exception as exc:
            raise failure(exc) from exc
        yield answer_of(message)


def image(data: bytes, mime: str) -> dict[str, Any]:
    if mime not in backends.IMAGE_FORMATS:
        raise ValueError(f"Unsupported image type: {mime}")
    encoded = base64.b64encode(data).decode("ascii")
    return {"type": "image", "source": {"type": "base64", "media_type": mime, "data": encoded}}


def answer_of(message: Any) -> Answer:
    """A whole message: its text blocks and its thinking blocks joined, its tool_use blocks
    as calls."""
    blocks = message.content or []
    return Answer(
        text="".join(block.text for block in blocks if block.type == "text"),
        calls=tuple(
            CalledTool(block.id, block.name, block.input if isinstance(block.input, dict) else {})
            for block in blocks
            if block.type == "tool_use"
        ),
        usage=usage_of(message.usage),
        finish_reason=backends.finish_reason(message.stop_reason),
        reasoning="".join(block.thinking for block in blocks if block.type == "thinking"),
    )


def usage_of(usage: Any) -> Usage:
    """Anthropic's usage: its input tokens leave out the cached ones, folded back in here."""
    read = getattr(usage, "cache_read_input_tokens", 0) or 0
    write = getattr(usage, "cache_creation_input_tokens", 0) or 0
    return Usage(
        input_tokens=(getattr(usage, "input_tokens", 0) or 0) + read + write,
        output_tokens=getattr(usage, "output_tokens", 0) or 0,
        cache_read_tokens=read,
        cache_write_tokens=write,
    )


# An `error` event in a stream comes with the stream's HTTP 200; its type names the status
# the same error has as an answer of its own.
_STATUS = {
    "invalid_request_error": 400,
    "authentication_error": 401,
    "billing_error": 402,
    "permission_error": 403,
    "not_found_error": 404,
    "request_too_large": 413,
    "rate_limit_error": 429,
    "api_error": 500,
    "timeout_error": 504,
    "overloaded_error": 529,
}


def failure(exc: Exception) -> Exception:
    """The Anthropic SDK's error as a ProviderFailure."""
    import anthropic
    import httpx2

    if isinstance(exc, errors.ProviderFailure):
        return exc
    if isinstance(exc, anthropic.APITimeoutError):
        return errors.TimedOut(str(exc))
    if isinstance(exc, anthropic.APIConnectionError):
        return errors.Unavailable(str(exc))
    if isinstance(exc, anthropic.APIStatusError):
        code = exc.type or ""
        status = exc.status_code if exc.status_code >= 400 else _STATUS.get(code)
        return errors.by_status(str(exc), status, code)
    # The connection failing while a stream is read reaches us unwrapped.
    if isinstance(exc, httpx2.TimeoutException):
        return errors.TimedOut(str(exc))
    if isinstance(exc, httpx2.TransportError):
        return errors.Unavailable(str(exc))
    return exc
