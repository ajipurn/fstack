"""OpenAI Chat Completions, and the servers that speak it (Ollama, vLLM, Workers AI,
Microsoft Foundry's OpenAI endpoint)."""

import json
from collections.abc import Iterator, Sequence
from typing import Any

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage


class Chat:
    def __init__(self, spec: ModelSpec) -> None:
        self.spec = spec

    def messages(self, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = [{"role": "system", "content": system}] if system else []
        for turn in turns:
            if turn.role == "user":
                if turn.images:
                    content = [{"type": "text", "text": turn.text}] if turn.text else []
                    content += [
                        {"type": "image_url", "image_url": {"url": backends.data_uri(data, mime)}}
                        for data, mime in turn.images
                    ]
                    out.append({"role": "user", "content": content})
                else:
                    out.append({"role": "user", "content": turn.text})
            elif turn.role == "assistant":
                message: dict[str, Any] = {"role": "assistant", "content": turn.text or None}
                if turn.calls:
                    message["tool_calls"] = [
                        {
                            "id": call.id,
                            "type": "function",
                            "function": {
                                "name": call.name,
                                "arguments": json.dumps(call.arguments),
                            },
                        }
                        for call in turn.calls
                    ]
                out.append(message)
            elif turn.role == "tool":
                out.append({"role": "tool", "tool_call_id": turn.call_id, "content": turn.result})
            else:
                raise ValueError(f"Unknown role: {turn.role}")
        return out

    def tools(self, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": {
                        **backends.plain_schema(tool.schema),
                        "additionalProperties": False,
                    },
                },
            }
            for tool in tools
        ]

    def _params(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition]
    ) -> dict[str, Any]:
        spec = self.spec
        params: dict[str, Any] = {"model": spec.model, "messages": self.messages(system, turns)}
        # Left out, not sent as null: some models refuse these outright.
        if spec.max_tokens is not None:
            params["max_tokens"] = spec.max_tokens
        if spec.temperature is not None:
            params["temperature"] = spec.temperature
        if spec.effort is not None:
            params["reasoning_effort"] = spec.effort
        if tools:
            params["tools"] = self.tools(tools)
        return params

    def send(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Answer:
        params = self._params(system, turns, tools)
        try:
            response = backends._openai(self.spec).chat.completions.create(**params)
        except Exception as exc:
            raise failure(exc) from exc
        choice = response.choices[0] if response.choices else None
        message = choice.message if choice else None
        calls = tuple(
            CalledTool(call.id, call.function.name, backends.arguments(call.function.arguments))
            for call in (getattr(message, "tool_calls", None) or [])
        )
        return Answer(
            text=(getattr(message, "content", None) or ""),
            calls=calls,
            usage=usage_of(response.usage),
            finish_reason=backends.finish_reason(getattr(choice, "finish_reason", None)),
            reasoning=reasoning_of(message),
        )

    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Iterator[Delta | Answer]:
        params = {**self._params(system, turns, tools), "stream": True}
        params["stream_options"] = {"include_usage": True}  # the last chunk carries the usage
        text: list[str] = []
        thought: list[str] = []
        pending: dict[int, dict[str, str]] = {}  # a tool call's pieces, by its index
        finish: object = None
        usage: Any = None
        try:
            for chunk in backends._openai(self.spec).chat.completions.create(**params):
                usage = getattr(chunk, "usage", None) or usage
                for choice in chunk.choices or []:
                    delta = choice.delta
                    if delta is not None:
                        if delta.content:
                            text.append(delta.content)
                            yield Delta("text", delta.content)
                        if piece := reasoning_of(delta):
                            thought.append(piece)
                            yield Delta("reasoning", piece)
                        for call in delta.tool_calls or []:
                            held = pending.setdefault(
                                call.index, {"id": "", "name": "", "arguments": ""}
                            )
                            held["id"] = call.id or held["id"]
                            if call.function is not None:
                                held["name"] = call.function.name or held["name"]
                                held["arguments"] += call.function.arguments or ""
                    finish = choice.finish_reason or finish
        except errors.ProviderFailure:
            raise
        except Exception as exc:
            raise failure(exc) from exc
        calls = tuple(
            CalledTool(held["id"], held["name"], backends.arguments(held["arguments"]))
            for _, held in sorted(pending.items())
        )
        yield Answer(
            "".join(text), calls, usage_of(usage), backends.finish_reason(finish), "".join(thought)
        )


def reasoning_of(message: Any) -> str:
    """Reasoning text OpenAI-compatible servers return (OpenAI itself returns none here):
    `reasoning` (Ollama) or `reasoning_content` (DeepSeek and others)."""
    for name in ("reasoning", "reasoning_content"):
        value = getattr(message, name, None)
        if isinstance(value, str) and value:
            return value
    return ""


def usage_of(usage: Any) -> Usage:
    """Chat Completions' usage: its prompt tokens already include the cached ones."""
    if usage is None:
        return Usage()
    details = getattr(usage, "prompt_tokens_details", None)
    return Usage(
        input_tokens=getattr(usage, "prompt_tokens", 0) or 0,
        output_tokens=getattr(usage, "completion_tokens", 0) or 0,
        cache_read_tokens=getattr(details, "cached_tokens", 0) or 0,
    )


def failure(exc: Exception) -> Exception:
    """The OpenAI SDK's error as a ProviderFailure (the Responses API shares it)."""
    import openai

    if isinstance(exc, errors.ProviderFailure):
        return exc
    if isinstance(exc, openai.APITimeoutError):
        return errors.TimedOut(str(exc))
    if isinstance(exc, openai.APIConnectionError):
        return errors.Unavailable(str(exc))
    if isinstance(exc, openai.APIStatusError):
        body = exc.body if isinstance(exc.body, dict) else {}
        error = body.get("error", body) if isinstance(body, dict) else {}
        code = str(error.get("code") or error.get("type") or "") if isinstance(error, dict) else ""
        return errors.by_status(str(exc), exc.status_code, code)
    return exc
