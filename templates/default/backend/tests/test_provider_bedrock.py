"""Bedrock Converse through boto3: the request it gets, the answer read back whole or
streamed, and its failures in fstack's words. A real bedrock-runtime client answers through
botocore's Stubber, which also checks each request against the service's own model. A
stream comes from a stand-in client: botocore's EventStream decodes the wire into these
same event dicts, and raises an exception event as an EventStreamError."""

from collections.abc import Callable, Iterable, Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from botocore.exceptions import (
    ClientError,
    ConnectTimeoutError,
    EndpointConnectionError,
    EventStreamError,
    ReadTimeoutError,
)
from botocore.stub import Stubber

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ToolDefinition, Turn, Usage
from app.llm.providers.bedrock import Converse

PNG = b"\x89PNG\r\n\x1a\n\x01\x01\x01\x01"
TURNS = [
    Turn("user", "hi", images=((PNG, "image/png"),)),
    Turn("assistant", "", calls=(CalledTool("c1", "t", {"a": 1}), CalledTool("c2", "t", {}))),
    Turn("tool", call_id="c1", name="t", result="r1"),
    Turn("tool", call_id="c2", name="t", result="r2"),
    Turn("user", "next"),
]
TOOL = ToolDefinition(
    "t",
    "d",
    {
        "type": "object",
        "title": "X",
        "properties": {"a": {"type": "integer", "title": "A"}},
        "required": ["a"],
    },
)
PLAIN = {"type": "object", "properties": {"a": {"type": "integer"}}, "required": ["a"]}
# TURNS with TOOL, at temperature 0.2 and 100 tokens, as Converse takes them.
REQUEST = {
    "modelId": "us.anthropic.claude-test",
    "messages": [
        {
            "role": "user",
            "content": [{"text": "hi"}, {"image": {"format": "png", "source": {"bytes": PNG}}}],
        },
        {
            "role": "assistant",
            "content": [
                {"toolUse": {"toolUseId": "c1", "name": "t", "input": {"a": 1}}},
                {"toolUse": {"toolUseId": "c2", "name": "t", "input": {}}},
            ],
        },
        {
            "role": "user",
            "content": [
                {"toolResult": {"toolUseId": "c1", "content": [{"json": {"result": "r1"}}]}},
                {"toolResult": {"toolUseId": "c2", "content": [{"json": {"result": "r2"}}]}},
            ],
        },
        {"role": "user", "content": [{"text": "next"}]},
    ],
    "system": [{"text": "sys"}],
    "inferenceConfig": {"maxTokens": 100, "temperature": 0.2},
    "toolConfig": {
        "tools": [{"toolSpec": {"name": "t", "description": "d", "inputSchema": {"json": PLAIN}}}]
    },
}
HI = [Turn("user", "hi")]
REQUEST_HI = [{"role": "user", "content": [{"text": "hi"}]}]


def spec(**overrides: Any) -> backends.ModelSpec:
    values: dict[str, Any] = {
        "kind": "bedrock",
        "protocol": "chat",
        "model": "us.anthropic.claude-test",
        "base_url": "",
        "region": "us-east-1",
        "secret": {
            "aws_access_key_id": "AKIATESTTESTTESTTEST",
            "aws_secret_access_key": "secret-test-0123456789",
        },
        "temperature": None,
        "max_tokens": None,
        "timeout": 5.0,
        **overrides,
    }
    return backends.ModelSpec(**values)


def stubbed(monkeypatch: pytest.MonkeyPatch) -> Stubber:
    """Every Bedrock client is one real bedrock-runtime client, answering through the
    Stubber returned."""
    client = backends._aws_client(spec(), "bedrock-runtime")
    stub = Stubber(client)
    stub.activate()
    monkeypatch.setattr(backends, "_bedrock", lambda model_spec: client)
    return stub


def streaming(monkeypatch: pytest.MonkeyPatch, events: Iterable[dict[str, Any]]) -> list[dict]:
    """Every Bedrock client streams `events`. Returns the requests sent."""
    sent: list[dict] = []

    def converse_stream(**params: Any) -> dict[str, Any]:
        sent.append(params)
        return {"stream": events}

    client = SimpleNamespace(converse_stream=converse_stream)
    monkeypatch.setattr(backends, "_bedrock", lambda model_spec: client)
    return sent


def failing(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    def call(**params: Any) -> Any:
        raise error

    client = SimpleNamespace(converse=call, converse_stream=call)
    monkeypatch.setattr(backends, "_bedrock", lambda model_spec: client)


def answer(content: list[dict], stop: str = "end_turn", **usage: int) -> dict[str, Any]:
    return {
        "output": {"message": {"role": "assistant", "content": content}},
        "stopReason": stop,
        "usage": {"inputTokens": 3, "outputTokens": 5, "totalTokens": 8, **usage},
        "metrics": {"latencyMs": 1},
    }


def failure_of(call: Callable[[], object]) -> errors.ProviderFailure:
    with pytest.raises(errors.ProviderFailure) as raised:
        call()
    return raised.value


# ── the request ──────────────────────────────────────────────────────────────


def test_the_request_carries_the_conversation_tools_and_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stub = stubbed(monkeypatch)
    stub.add_response("converse", answer([{"text": "ok"}]), REQUEST)
    Converse(spec(temperature=0.2, max_tokens=100)).send("sys", TURNS, [TOOL])
    stub.assert_no_pending_responses()


@pytest.mark.parametrize(
    ("settings", "inference"),
    [
        ({}, None),
        ({"max_tokens": 50}, {"maxTokens": 50}),
        ({"temperature": 0.0}, {"temperature": 0.0}),
    ],
)
def test_only_the_settings_given_are_sent(
    monkeypatch: pytest.MonkeyPatch, settings: dict, inference: dict | None
) -> None:
    expected: dict[str, Any] = {"modelId": "us.anthropic.claude-test", "messages": REQUEST_HI}
    if inference:
        expected["inferenceConfig"] = inference
    stub = stubbed(monkeypatch)
    stub.add_response("converse", answer([{"text": "ok"}]), expected)
    Converse(spec(**settings)).send("", HI)
    stub.assert_no_pending_responses()


@pytest.mark.parametrize(
    ("model", "turns", "tools", "kept"),
    [
        ("us.anthropic.claude-sonnet-4-6", TURNS, [TOOL], True),
        ("anthropic.claude-opus-5-6", HI, [TOOL], True),
        ("us.anthropic.claude-sonnet-4-6", HI, [], False),  # sent once: storing it costs more
        # Bedrock refuses the mark for a model without prompt caching.
        ("anthropic.claude-3-5-sonnet-20241022-v2:0", TURNS, [TOOL], False),
        ("meta.llama-test", TURNS, [TOOL], False),
    ],
)
def test_a_conversation_that_goes_on_is_cached_on_claude(
    monkeypatch: pytest.MonkeyPatch, model: str, turns: list, tools: list, kept: bool
) -> None:
    plain = Converse(spec(model=model)).messages("sys", turns)
    expected: dict[str, Any] = {"modelId": model, "messages": plain, "system": [{"text": "sys"}]}
    if tools:
        expected["toolConfig"] = REQUEST["toolConfig"]
    if kept:
        mark = {"cachePoint": {"type": "default"}}
        expected["system"].append(mark)
        plain[-1]["content"].append(mark)
    stub = stubbed(monkeypatch)
    stub.add_response("converse", answer([{"text": "ok"}]), expected)
    Converse(spec(model=model)).send("sys", turns, tools)
    stub.assert_no_pending_responses()


CLAUDE_HIGH = {"thinking": {"type": "adaptive"}, "output_config": {"effort": "high"}}
NOVA_LOW = {"reasoningConfig": {"type": "enabled", "maxReasoningEffort": "low"}}


@pytest.mark.parametrize(
    ("model", "effort", "fields"),
    [
        ("us.anthropic.claude-test", "high", CLAUDE_HIGH),
        ("amazon.nova-2-lite-v1:0", "low", NOVA_LOW),
        ("meta.llama-test", "high", None),
        ("us.anthropic.claude-test", None, None),
        ("amazon.nova-2-lite-v1:0", None, None),
    ],
)
def test_the_effort_reaches_claude_and_nova_their_own_way(
    monkeypatch: pytest.MonkeyPatch, model: str, effort: str | None, fields: dict | None
) -> None:
    expected: dict[str, Any] = {"modelId": model, "messages": REQUEST_HI}
    if fields:
        expected["additionalModelRequestFields"] = fields
    stub = stubbed(monkeypatch)
    stub.add_response("converse", answer([{"text": "ok"}]), expected)
    Converse(spec(model=model, effort=effort)).send("", HI)
    stub.assert_no_pending_responses()


def test_an_assistant_keeps_what_it_said_before_its_calls() -> None:
    turns = [
        Turn("user", "hi"),
        Turn("assistant", "Let me look.", calls=(CalledTool("c1", "t", {"a": 1}),)),
        Turn("tool", call_id="c1", name="t", result="r1"),
    ]
    assert Converse(spec()).messages("", turns)[1] == {
        "role": "assistant",
        "content": [
            {"text": "Let me look."},
            {"toolUse": {"toolUseId": "c1", "name": "t", "input": {"a": 1}}},
        ],
    }


def test_a_tool_without_a_description_can_still_be_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    undescribed = ToolDefinition("t", "", TOOL.schema)
    assert Converse(spec()).tools([undescribed]) == [{"name": "t", "inputSchema": {"json": PLAIN}}]
    stub = stubbed(monkeypatch)  # botocore refuses an empty description before sending
    stub.add_response("converse", answer([{"text": "ok"}]))
    assert Converse(spec()).send("", HI, [undescribed]).text == "ok"


# ── the answer, whole ────────────────────────────────────────────────────────


def test_an_answer_brings_its_text_reasoning_calls_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    content = [
        {"reasoningContent": {"redactedContent": b"opaque"}},  # OpenAI's models on Bedrock
        {"reasoningContent": {"reasoningText": {"text": "Let me think.", "signature": "sig"}}},
        {"text": "Calling "},
        {"text": "t."},
        {"toolUse": {"toolUseId": "c1", "name": "t", "input": {"a": 1}}},
    ]
    reply = answer(content, "tool_use", cacheReadInputTokens=10, cacheWriteInputTokens=4)
    stubbed(monkeypatch).add_response("converse", reply)

    assert Converse(spec()).send("", HI, [TOOL]) == Answer(
        text="Calling t.",
        calls=(CalledTool("c1", "t", {"a": 1}),),
        usage=Usage(input_tokens=17, output_tokens=5, cache_read_tokens=10, cache_write_tokens=4),
        finish_reason="tool_calls",
        reasoning="Let me think.",
    )


@pytest.mark.parametrize(
    ("stop", "expected"),
    [
        ("end_turn", "stop"),
        ("max_tokens", "length"),
        ("tool_use", "tool_calls"),
        ("guardrail_intervened", "content_filter"),
    ],
)
def test_an_answer_says_why_the_model_stopped(
    monkeypatch: pytest.MonkeyPatch, stop: str, expected: str
) -> None:
    stubbed(monkeypatch).add_response("converse", answer([{"text": '{"a":'}], stop))
    assert Converse(spec()).send("", HI).finish_reason == expected


# ── the answer, streamed ─────────────────────────────────────────────────────


def delta(index: int, **piece: Any) -> dict[str, Any]:
    return {"contentBlockDelta": {"contentBlockIndex": index, "delta": piece}}


def tool_start(index: int, call_id: str) -> dict[str, Any]:
    start = {"toolUse": {"toolUseId": call_id, "name": "t"}}
    return {"contentBlockStart": {"contentBlockIndex": index, "start": start}}


def test_a_stream_yields_its_pieces_then_the_whole_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    usage = {"inputTokens": 3, "outputTokens": 5, "totalTokens": 18, "cacheReadInputTokens": 10}
    sent = streaming(
        monkeypatch,
        [
            {"messageStart": {"role": "assistant"}},
            delta(0, reasoningContent={"text": "Let me "}),
            delta(0, reasoningContent={"text": "think."}),
            delta(0, reasoningContent={"signature": "sig"}),
            {"contentBlockStop": {"contentBlockIndex": 0}},
            delta(1, text="Calling "),
            delta(1, text="t."),
            {"contentBlockStop": {"contentBlockIndex": 1}},
            tool_start(2, "c1"),
            delta(2, toolUse={"input": '{"a":'}),
            delta(2, toolUse={"input": " 1}"}),
            {"contentBlockStop": {"contentBlockIndex": 2}},
            tool_start(3, "c2"),  # a call without arguments sends no input
            {"contentBlockStop": {"contentBlockIndex": 3}},
            {"messageStop": {"stopReason": "tool_use"}},
            {"metadata": {"usage": usage, "metrics": {"latencyMs": 1}}},
        ],
    )

    items = list(Converse(spec(temperature=0.2, max_tokens=100)).stream("sys", TURNS, [TOOL]))

    assert items == [
        Delta("reasoning", "Let me "),
        Delta("reasoning", "think."),
        Delta("text", "Calling "),
        Delta("text", "t."),
        Answer(
            text="Calling t.",
            calls=(CalledTool("c1", "t", {"a": 1}), CalledTool("c2", "t", {})),
            usage=Usage(input_tokens=13, output_tokens=5, cache_read_tokens=10),
            finish_reason="tool_calls",
            reasoning="Let me think.",
        ),
    ]
    assert sent == [REQUEST]  # the same request a whole answer is asked with


@pytest.mark.parametrize(
    ("code", "kind"),
    [
        ("throttlingException", errors.RateLimited),
        ("serviceUnavailableException", errors.Unavailable),
        ("internalServerException", errors.Unavailable),
        ("validationException", errors.InvalidRequest),
        ("modelStreamErrorException", errors.ModelFailed),
    ],
)
def test_an_exception_event_fails_the_stream_after_what_came_before(
    monkeypatch: pytest.MonkeyPatch, code: str, kind: type[errors.ProviderFailure]
) -> None:
    def events() -> Iterator[dict[str, Any]]:
        yield delta(0, text="Hel")
        raise EventStreamError({"Error": {"Code": code, "Message": "It broke."}}, "ConverseStream")

    streaming(monkeypatch, events())
    stream = Converse(spec()).stream("", HI)
    assert next(stream) == Delta("text", "Hel")
    failed = failure_of(lambda: next(stream))
    assert type(failed) is kind
    assert isinstance(failed.__cause__, EventStreamError)


# ── failures ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("code", "status", "kind", "retry"),
    [
        ("ThrottlingException", 429, errors.RateLimited, True),  # the throttle halves on it
        ("ServiceUnavailableException", 503, errors.Unavailable, True),
        ("InternalServerException", 500, errors.Unavailable, True),
        ("ModelNotReadyException", 429, errors.Unavailable, True),
        ("AccessDeniedException", 403, errors.Forbidden, False),
        ("ResourceNotFoundException", 404, errors.ModelNotFound, False),
        ("ValidationException", 400, errors.InvalidRequest, False),
        ("ServiceQuotaExceededException", 400, errors.QuotaExceeded, False),
        ("ModelTimeoutException", 408, errors.TimedOut, False),
        ("ModelErrorException", 424, errors.ModelFailed, False),
        ("UnrecognizedClientException", 403, errors.Unauthorized, False),  # a key AWS lacks
        ("SomeNewException", 502, errors.Unavailable, True),
    ],
)
def test_a_refusal_says_what_failed_and_whether_to_retry(
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    status: int,
    kind: type[errors.ProviderFailure],
    retry: bool,
) -> None:
    stub = stubbed(monkeypatch)
    stub.add_client_error(
        "converse", service_error_code=code, service_message="No.", http_status_code=status
    )
    failed = failure_of(lambda: Converse(spec()).send("", HI))
    assert type(failed) is kind and failed.status_code == status
    assert isinstance(failed.__cause__, ClientError)
    assert errors.retryable(failed) is retry
    assert errors.rate_limited(failed) is (kind is errors.RateLimited)
    assert not errors.unreachable(failed) and not errors.rejects_temperature(failed)


def test_a_refused_temperature_is_recognised(monkeypatch: pytest.MonkeyPatch) -> None:
    message = "The model returned the following errors: temperature is not supported."
    stub = stubbed(monkeypatch)
    stub.add_client_error(
        "converse",
        service_error_code="ValidationException",
        service_message=message,
        http_status_code=400,
    )
    failed = failure_of(lambda: Converse(spec(temperature=0.2)).send("", HI))
    assert errors.rejects_temperature(failed) and not errors.retryable(failed)


@pytest.mark.parametrize("call", ["send", "stream"])
@pytest.mark.parametrize(
    ("error", "kind", "unreachable"),
    [
        (EndpointConnectionError(endpoint_url="https://bedrock.test"), errors.Unavailable, True),
        (ConnectTimeoutError(endpoint_url="https://bedrock.test"), errors.TimedOut, False),
        (ReadTimeoutError(endpoint_url="https://bedrock.test"), errors.TimedOut, False),
        (
            ClientError(
                {
                    "Error": {"Code": "ThrottlingException", "Message": "Slow down."},
                    "ResponseMetadata": {"HTTPStatusCode": 429},
                },
                "ConverseStream",
            ),
            errors.RateLimited,
            False,
        ),
    ],
)
def test_a_request_that_never_got_an_answer_says_why(
    monkeypatch: pytest.MonkeyPatch,
    call: str,
    error: Exception,
    kind: type[errors.ProviderFailure],
    unreachable: bool,
) -> None:
    failing(monkeypatch, error)
    converse = Converse(spec())
    failed = failure_of(
        lambda: converse.send("", HI) if call == "send" else list(converse.stream("", HI))
    )
    assert type(failed) is kind and failed.__cause__ is error
    assert errors.unreachable(failed) is unreachable
    # Never reached, or rate-limited: retried. A timeout may already be billed: never.
    assert errors.retryable(failed) is (kind is not errors.TimedOut)
    if unreachable:
        assert errors.public_message(failed).startswith("The provider could not be reached.")
