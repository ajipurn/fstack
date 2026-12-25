"""Amazon Bedrock Converse (boto3), for every model Bedrock serves."""

import re
from collections.abc import Iterator, Sequence
from typing import Any

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage

# After a block: Bedrock keeps the prompt up to it for five minutes from its last use, and
# reads it back for a fraction of the price. It refuses the mark for a model without prompt
# caching, so only Claude 4 and later get it (claude-sonnet-4-6; not claude-3-5-sonnet).
KEPT = {"cachePoint": {"type": "default"}}
_KEEPS = re.compile(r"claude-[a-z]+-\d")


class Converse:
    def __init__(self, spec: ModelSpec) -> None:
        self.spec = spec

    def messages(self, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
        """The turns as Converse messages; `system` goes in the request's `system` instead.
        A tool's result is a user message; results that follow one another share one."""
        out: list[dict[str, Any]] = []
        previous = ""
        for turn in turns:
            if turn.role == "user":
                content = [{"text": turn.text}] if turn.text else []
                content += [image(data, mime) for data, mime in turn.images]
                out.append({"role": "user", "content": content})
            elif turn.role == "assistant":
                content = [{"text": turn.text}] if turn.text else []
                content += [
                    {"toolUse": {"toolUseId": call.id, "name": call.name, "input": call.arguments}}
                    for call in turn.calls
                ]
                out.append({"role": "assistant", "content": content})
            elif turn.role == "tool":
                result = {
                    "toolResult": {
                        "toolUseId": turn.call_id,
                        "content": [{"json": {"result": turn.result}}],
                    }
                }
                if previous == "tool":
                    out[-1]["content"].append(result)
                else:
                    out.append({"role": "user", "content": [result]})
            else:
                raise ValueError(f"Unknown role: {turn.role}")
            previous = turn.role
        return out

    def tools(self, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
        # Converse refuses an empty description, so a tool without one sends none.
        return [
            {
                "name": tool.name,
                **({"description": tool.description} if tool.description else {}),
                "inputSchema": {"json": backends.plain_schema(tool.schema)},
            }
            for tool in tools
        ]

    def _params(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition]
    ) -> dict[str, Any]:
        spec = self.spec
        params: dict[str, Any] = {"modelId": spec.model, "messages": self.messages(system, turns)}
        if system:
            params["system"] = [{"text": system}]
        if _KEEPS.search(spec.model) and backends.goes_on(turns, tools):
            # The tools and system prompt, which an agent's other sessions share, and then
            # the conversation so far, which the next request repeats.
            if system:
                params["system"].append(KEPT)
            if last := params["messages"][-1]["content"]:
                last.append(KEPT)
        # Left out, not sent as null: some models refuse these outright.
        inference: dict[str, Any] = {}
        if spec.max_tokens is not None:
            inference["maxTokens"] = spec.max_tokens
        if spec.temperature is not None:
            inference["temperature"] = spec.temperature
        if inference:
            params["inferenceConfig"] = inference
        if tools:
            params["toolConfig"] = {"tools": [{"toolSpec": tool} for tool in self.tools(tools)]}
        if thinking := self._thinking():
            params["additionalModelRequestFields"] = thinking
        return params

    def _thinking(self) -> dict[str, Any]:
        """The effort, in the fields of the model's own API: Nova's reasoning effort, or
        Claude's adaptive thinking. Other models take none."""
        effort, model = self.spec.effort, self.spec.model
        if effort is None:
            return {}
        if "nova" in model:
            return {"reasoningConfig": {"type": "enabled", "maxReasoningEffort": effort}}
        if "claude" in model:
            return {"thinking": {"type": "adaptive"}, "output_config": {"effort": effort}}
        return {}

    def send(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Answer:
        params = self._params(system, turns, tools)
        try:
            response = backends._bedrock(self.spec).converse(**params)
        except Exception as exc:
            raise failure(exc) from exc
        text: list[str] = []
        thought: list[str] = []
        calls: list[CalledTool] = []
        message = (response.get("output") or {}).get("message") or {}
        for block in message.get("content") or []:
            if "text" in block:
                text.append(block["text"])
            elif tool := block.get("toolUse"):
                calls.append(CalledTool(tool["toolUseId"], tool["name"], tool.get("input") or {}))
            elif "reasoningContent" in block:
                # Redacted reasoning (OpenAI's models on Bedrock encrypt it) has no text.
                reasoning = block["reasoningContent"].get("reasoningText") or {}
                thought.append(reasoning.get("text") or "")
        return Answer(
            "".join(text),
            tuple(calls),
            usage_of(response.get("usage")),
            backends.finish_reason(response.get("stopReason")),
            "".join(thought),
        )

    def stream(
        self, system: str, turns: Sequence[Turn], tools: Sequence[ToolDefinition] = ()
    ) -> Iterator[Delta | Answer]:
        params = self._params(system, turns, tools)
        text: list[str] = []
        thought: list[str] = []
        pending: dict[int, dict[str, str]] = {}  # a tool call's pieces, by its content block
        finish: object = None
        usage: dict[str, Any] | None = None
        try:
            response = backends._bedrock(self.spec).converse_stream(**params)
            for event in response["stream"]:  # an exception event raises here
                if started := event.get("contentBlockStart"):
                    if tool := (started.get("start") or {}).get("toolUse"):
                        index = started.get("contentBlockIndex", 0)
                        pending[index] = {
                            "id": tool["toolUseId"],
                            "name": tool["name"],
                            "input": "",
                        }
                elif block := event.get("contentBlockDelta"):
                    delta = block.get("delta") or {}
                    if piece := delta.get("text"):
                        text.append(piece)
                        yield Delta("text", piece)
                    if piece := (delta.get("reasoningContent") or {}).get("text"):
                        thought.append(piece)
                        yield Delta("reasoning", piece)
                    if tool := delta.get("toolUse"):
                        held = pending.setdefault(
                            block.get("contentBlockIndex", 0), {"id": "", "name": "", "input": ""}
                        )
                        held["input"] += tool.get("input") or ""
                elif stopped := event.get("messageStop"):
                    finish = stopped.get("stopReason")
                elif metadata := event.get("metadata"):
                    usage = metadata.get("usage") or usage
        except errors.ProviderFailure:
            raise
        except Exception as exc:
            raise failure(exc) from exc
        calls = tuple(
            CalledTool(held["id"], held["name"], backends.arguments(held["input"]))
            for _, held in sorted(pending.items())
        )
        yield Answer(
            "".join(text), calls, usage_of(usage), backends.finish_reason(finish), "".join(thought)
        )


def image(data: bytes, mime: str) -> dict[str, Any]:
    if mime not in backends.IMAGE_FORMATS:
        raise ValueError(f"Unsupported image type: {mime}")
    return {"image": {"format": backends.IMAGE_FORMATS[mime], "source": {"bytes": data}}}


def usage_of(usage: dict[str, Any] | None) -> Usage:
    """Converse's usage: its input tokens leave out the cached ones, so they are added back."""
    if not usage:
        return Usage()
    read = usage.get("cacheReadInputTokens") or 0
    write = usage.get("cacheWriteInputTokens") or 0
    return Usage(
        input_tokens=(usage.get("inputTokens") or 0) + read + write,
        output_tokens=usage.get("outputTokens") or 0,
        cache_read_tokens=read,
        cache_write_tokens=write,
    )


# Bedrock's error codes. An exception event in a stream names its code in camelCase
# (`throttlingException`): `failure` capitalises it first.
_FAILURES: dict[str, type[errors.ProviderFailure]] = {
    "ThrottlingException": errors.RateLimited,
    "ServiceUnavailableException": errors.Unavailable,
    "InternalServerException": errors.Unavailable,
    "ModelNotReadyException": errors.Unavailable,
    "AccessDeniedException": errors.Forbidden,
    # Keys AWS doesn't know or a signature they can't make: the credentials, not access.
    "UnrecognizedClientException": errors.Unauthorized,
    "InvalidSignatureException": errors.Unauthorized,
    "ResourceNotFoundException": errors.ModelNotFound,
    "ValidationException": errors.InvalidRequest,
    "ServiceQuotaExceededException": errors.QuotaExceeded,
    "ModelTimeoutException": errors.TimedOut,
    "ModelErrorException": errors.ModelFailed,
    "ModelStreamErrorException": errors.ModelFailed,
}


def failure(exc: Exception) -> Exception:
    """botocore's error as a ProviderFailure."""
    from botocore.exceptions import (
        ClientError,
        ConnectionError,
        ConnectTimeoutError,
        HTTPClientError,
        ReadTimeoutError,
    )

    if isinstance(exc, errors.ProviderFailure):
        return exc
    if isinstance(exc, (ReadTimeoutError, ConnectTimeoutError)):
        return errors.TimedOut(str(exc))
    # Never connected (EndpointConnectionError, which errors.unreachable finds as the
    # cause) or the connection dropped.
    if isinstance(exc, (ConnectionError, HTTPClientError)):
        return errors.Unavailable(str(exc))
    if isinstance(exc, ClientError):
        code = str(exc.response.get("Error", {}).get("Code") or "")
        code = code[:1].upper() + code[1:]
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        if kind := _FAILURES.get(code):
            return kind(str(exc), status)
        return errors.by_status(str(exc), status, code)
    return exc
