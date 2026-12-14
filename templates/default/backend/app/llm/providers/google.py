"""Gemini's generateContent, through google-genai."""

import base64
import uuid
from collections.abc import Iterable, Iterator, Sequence
from typing import Any

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage


class Gemini:
    def __init__(self, spec: ModelSpec) -> None:
        self.spec = spec

    def messages(self, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
        """The turns as Gemini's contents; `system` goes in the config instead."""
        out: list[dict[str, Any]] = []
        for turn in turns:
            if turn.role == "user":
                parts = [{"text": turn.text}] if turn.text or not turn.images else []
                parts += [_inline(data, mime) for data, mime in turn.images]
                out.append({"role": "user", "parts": parts})
            elif turn.role == "assistant":
                parts = [{"text": turn.text}] if turn.text or not turn.calls else []
                parts += [
                    {"function_call": {"id": call.id, "name": call.name, "args": call.arguments}}
                    for call in turn.calls
                ]
                out.append({"role": "model", "parts": parts})
            elif turn.role == "tool":
                answer = {
                    "id": turn.call_id,
                    "name": turn.name,
                    "response": {"result": turn.result},
                }
                out.append({"role": "user", "parts": [{"function_response": answer}]})
            else:
                raise ValueError(f"Unknown role: {turn.role}")
        return out

    def tools(self, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
        return [
            {
                "name": tool.name,
                "description": tool.description,
                "parameters": backends.plain_schema(tool.schema),
            }
            for tool in tools
        ]

    def _params(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition]
    ) -> dict[str, Any]:
        spec = self.spec
        config: dict[str, Any] = {}
        if system:
            config["system_instruction"] = system
        # Left out, not sent as null: unset means the model's own default.
        if spec.temperature is not None:
            config["temperature"] = spec.temperature
        if spec.max_tokens is not None:
            config["max_output_tokens"] = spec.max_tokens
        if tools:
            config["tools"] = [{"function_declarations": self.tools(tools)}]
        if spec.effort is not None:
            # Gemini 3 names its thinking levels (the dashboard offers effort on those only).
            config["thinking_config"] = {
                "thinking_level": spec.effort.upper(),
                "include_thoughts": True,
            }
        elif spec.reasons:
            # A thinking model's thoughts come back at its default level too.
            config["thinking_config"] = {"include_thoughts": True}
        return {"model": spec.model, "contents": self.messages(system, turns), "config": config}

    def send(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Answer:
        params = self._params(system, turns, tools)
        try:
            client = backends._google(self.spec)  # held: a dropped Client closes its connection
            response = client.models.generate_content(**params)
        except Exception as exc:
            raise failure(exc) from exc
        *_, answer = _read([response])
        assert isinstance(answer, Answer)
        return answer

    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Iterator[Delta | Answer]:
        params = self._params(system, turns, tools)
        try:
            client = backends._google(self.spec)  # held until the stream ends, as in send()
            yield from _read(client.models.generate_content_stream(**params))
        except errors.ProviderFailure:
            raise
        except Exception as exc:
            raise failure(exc) from exc


def _inline(data: bytes, mime: str) -> dict[str, Any]:
    if mime not in backends.IMAGE_FORMATS:
        raise ValueError(f"Unsupported image type: {mime}")
    return {"inline_data": {"mime_type": mime, "data": base64.b64encode(data).decode("ascii")}}


def _read(responses: Iterable[Any]) -> Iterator[Delta | Answer]:
    """The answer in `responses` (one, or a stream's chunks): a `Delta` per text or thought
    part as it comes, then the whole `Answer`. Gemini sends each function call whole."""
    text: list[str] = []
    thought: list[str] = []
    calls: list[CalledTool] = []
    finish: object = None
    usage: Any = None
    for response in responses:
        usage = response.usage_metadata or usage
        if not response.candidates:
            feedback = response.prompt_feedback
            if feedback is not None and feedback.block_reason:  # the prompt itself was refused
                finish = backends.FILTERED
            continue
        candidate = response.candidates[0]
        finish = candidate.finish_reason or finish
        for part in (candidate.content.parts if candidate.content else None) or []:
            if (call := part.function_call) is not None:
                # The Gemini API may leave the id out; the call's answer needs one.
                called = CalledTool(call.id or str(uuid.uuid4()), call.name or "", call.args or {})
                calls.append(called)
            elif part.text:
                (thought if part.thought else text).append(part.text)
                yield Delta("reasoning" if part.thought else "text", part.text)
    yield Answer(
        "".join(text),
        tuple(calls),
        usage_of(usage),
        backends.finish_reason(finish),
        "".join(thought),
    )


def usage_of(meta: Any) -> Usage:
    """Gemini's token counts: the prompt's include the cached ones, and thinking bills as
    output."""
    if meta is None:
        return Usage()
    return Usage(
        input_tokens=meta.prompt_token_count or 0,
        output_tokens=(meta.candidates_token_count or 0) + (meta.thoughts_token_count or 0),
        cache_read_tokens=meta.cached_content_token_count or 0,
    )


def failure(exc: Exception) -> Exception:
    """google-genai's error as a ProviderFailure (`media.py` shares it); anything else as
    it is. The SDK sends through httpx2 when it is installed, else httpx: both are read."""
    from google.genai import errors as genai

    if isinstance(exc, errors.ProviderFailure):
        return exc
    if isinstance(exc, genai.APIError):
        return errors.by_status(str(exc), exc.code, exc.status or "")
    if _httpx(exc, "TimeoutException"):
        return errors.TimedOut(str(exc))
    if _httpx(exc, "TransportError"):
        return errors.Unavailable(str(exc))
    return exc


def _httpx(exc: Exception, name: str) -> bool:
    """`exc` is httpx's or httpx2's error `name` (or one of its kinds)."""
    return any(
        kind.__name__ == name and kind.__module__.partition(".")[0] in ("httpx", "httpx2")
        for kind in type(exc).__mro__
    )
