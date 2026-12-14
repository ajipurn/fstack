"""OpenAI's Responses API: the one OpenAI's newest models take function tools through
while they reason, and the one that returns a summary of their reasoning."""

import json
from collections.abc import Iterator, Sequence
from typing import Any

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage
from app.llm.providers import openai_chat

# (base_url, model) whose provider refused a reasoning summary (an organization that isn't
# verified for them): later requests ask for the effort alone from the start.
NO_SUMMARY: set[tuple[str, str]] = set()


class Responses:
    def __init__(self, spec: ModelSpec) -> None:
        self.spec = spec

    def messages(self, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
        items = [_message("system", "input_text", system)] if system else []
        for turn in turns:
            if turn.role == "user":
                text = turn.text or not turn.images
                content = [{"type": "input_text", "text": turn.text}] if text else []
                content += [
                    {"type": "input_image", "image_url": backends.data_uri(data, mime)}
                    for data, mime in turn.images
                ]
                items.append({"type": "message", "role": "user", "content": content})
            elif turn.role == "assistant":
                if turn.text:
                    items.append(_message("assistant", "output_text", turn.text))
                items += [
                    {
                        "type": "function_call",
                        "call_id": call.id,
                        "name": call.name,
                        "arguments": json.dumps(call.arguments),
                    }
                    for call in turn.calls
                ]
            elif turn.role == "tool":
                items.append(
                    {"type": "function_call_output", "call_id": turn.call_id, "output": turn.result}
                )
            else:
                raise ValueError(f"Unknown role: {turn.role}")
        return items

    def tools(self, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "name": tool.name,
                "description": tool.description,
                "parameters": {**backends.plain_schema(tool.schema), "additionalProperties": False},
            }
            for tool in tools
        ]

    def _params(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition]
    ) -> dict[str, Any]:
        spec = self.spec
        params: dict[str, Any] = {"model": spec.model, "input": self.messages(system, turns)}
        # Left out, not sent as null: some models refuse these outright.
        if spec.max_tokens is not None:
            params["max_output_tokens"] = spec.max_tokens
        if spec.temperature is not None:
            params["temperature"] = spec.temperature
        # A reasoning model's summary is asked for at its default effort too.
        reasoning: dict[str, Any] = {"effort": spec.effort} if spec.effort is not None else {}
        if (spec.effort is not None or spec.reasons) and (
            spec.base_url,
            spec.model,
        ) not in NO_SUMMARY:
            reasoning["summary"] = "auto"
        if reasoning:
            params["reasoning"] = reasoning
        if tools:
            params["tools"] = self.tools(tools)
        return params

    def _create(self, params: dict[str, Any]) -> Any:
        """`responses.create`. A request refused for its reasoning summary goes once more
        without one, and this model goes without from then on."""
        try:
            return self._sent(params)
        except errors.ProviderFailure as exc:
            if "summary" not in params.get("reasoning", {}) or not refuses_summary(exc):
                raise
        NO_SUMMARY.add((self.spec.base_url, self.spec.model))
        rest = {k: v for k, v in params.items() if k != "reasoning"}
        if self.spec.effort is not None:
            rest["reasoning"] = {"effort": self.spec.effort}
        return self._sent(rest)

    def _sent(self, params: dict[str, Any]) -> Any:
        try:
            return backends._openai(self.spec).responses.create(**params)
        except Exception as exc:
            raise failure(exc) from exc

    def send(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Answer:
        return answer_of(self._create(self._params(system, turns, tools)))

    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Iterator[Delta | Answer]:
        params = {**self._params(system, turns, tools), "stream": True}
        final: Any = None
        part: tuple[str, int] | None = None  # the reasoning summary part being streamed
        try:
            for event in self._create(params):
                kind = getattr(event, "type", None)
                if kind == "response.output_text.delta" and event.delta:
                    yield Delta("text", event.delta)
                elif kind == "response.reasoning_summary_text.delta" and event.delta:
                    gap = "\n\n" if part not in (None, (event.item_id, event.summary_index)) else ""
                    part = (event.item_id, event.summary_index)
                    yield Delta("reasoning", gap + event.delta)
                elif kind in ("response.completed", "response.incomplete", "response.failed"):
                    final = event.response
                elif kind == "error":
                    raise failed(event)
        except errors.ProviderFailure:
            raise
        except Exception as exc:
            raise failure(exc) from exc
        if final is None:
            raise errors.ModelFailed("The response ended before it was complete.")
        yield answer_of(final)


def _message(role: str, kind: str, text: str) -> dict[str, Any]:
    return {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}


def answer_of(response: Any) -> Answer:
    """A whole response: its text, function calls, reasoning summary, usage and why it
    stopped. A failed one raises."""
    if getattr(response, "status", None) == "failed":
        raise failed(getattr(response, "error", None))
    text: list[str] = []
    calls: list[CalledTool] = []
    reasoning: list[str] = []
    for item in getattr(response, "output", None) or []:
        kind = getattr(item, "type", None)
        if kind == "message":
            text += [p.text for p in item.content if getattr(p, "type", None) == "output_text"]
        elif kind == "function_call":
            calls.append(CalledTool(item.call_id, item.name, backends.arguments(item.arguments)))
        elif kind == "reasoning":
            reasoning += [part.text for part in item.summary or []]
    return Answer(
        "".join(text),
        tuple(calls),
        usage_of(getattr(response, "usage", None)),
        finish_of(response),
        "\n\n".join(reasoning),
    )


def finish_of(response: Any) -> str | None:
    """Why the response stopped: an incomplete one says why, a completed one finished."""
    status = getattr(response, "status", None)
    if status == "incomplete":
        details = getattr(response, "incomplete_details", None)
        return backends.finish_reason(getattr(details, "reason", None) or status)
    return backends.finish_reason(backends.STOP if status == "completed" else status)


def usage_of(usage: Any) -> Usage:
    """The Responses API's usage: its input tokens already include the cached ones."""
    if usage is None:
        return Usage()
    details = getattr(usage, "input_tokens_details", None)
    return Usage(
        input_tokens=getattr(usage, "input_tokens", 0) or 0,
        output_tokens=getattr(usage, "output_tokens", 0) or 0,
        cache_read_tokens=getattr(details, "cached_tokens", 0) or 0,
        cache_write_tokens=getattr(details, "cache_write_tokens", 0) or 0,
    )


def refuses_summary(exc: errors.ProviderFailure) -> bool:
    """The provider refused the request for its reasoning summary. The refusal names it
    (`reasoning.summary`, "reasoning summaries"); one that only asks for a verified
    organization (to stream some models) is not fixed by leaving the summary out."""
    return exc.status_code == 400 and "summar" in str(exc).lower()


_FAILED = {"rate_limit_exceeded": errors.RateLimited, "server_error": errors.Unavailable}


def failed(error: Any) -> errors.ProviderFailure:
    """A response the provider gave up on (`response.failed`, an `error` event): its code
    and message."""
    code = str(getattr(error, "code", None) or "")
    message = str(getattr(error, "message", None) or "The response failed.")
    return _FAILED.get(code, errors.ModelFailed)(f"{code}: {message}" if code else message)


def failure(exc: Exception) -> Exception:
    """`openai_chat.failure`, and an error the stream sent as an event, which the SDK raises
    as a bare `APIError`, as the response's failure."""
    import openai

    if type(exc) is openai.APIError:
        return failed(exc)
    return openai_chat.failure(exc)
