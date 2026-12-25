"""Anthropic Messages: the request the adapter sends, and what it reads back, whole or
streamed, through the real SDK client on a mock transport."""

import json
from collections.abc import Callable, Iterator
from copy import deepcopy
from dataclasses import replace

import httpx2
import pytest

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn, Usage
from app.llm.providers.anthropic import Messages

PNG = b"\x89PNG\r\n\x1a\n\x01\x01\x01\x01"
B64 = "iVBORw0KGgoBAQEB"
TURNS = [
    Turn("user", "hi", images=((PNG, "image/png"),)),
    Turn("assistant", "", calls=(CalledTool("c1", "t", {"a": 1}), CalledTool("c2", "t", {}))),
    Turn("tool", call_id="c1", name="t", result="r1"),
    Turn("tool", call_id="c2", name="t", result="r2"),
    Turn("user", "next"),
]
WIRE = [
    {
        "role": "user",
        "content": [
            {"type": "text", "text": "hi"},
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": B64}},
        ],
    },
    {
        "role": "assistant",
        "content": [
            {"type": "tool_use", "id": "c1", "name": "t", "input": {"a": 1}},
            {"type": "tool_use", "id": "c2", "name": "t", "input": {}},
        ],
    },
    {
        "role": "user",
        "content": [
            {"type": "tool_result", "tool_use_id": "c1", "content": "r1"},
            {"type": "tool_result", "tool_use_id": "c2", "content": "r2"},
        ],
    },
    {"role": "user", "content": [{"type": "text", "text": "next"}]},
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

KEPT = {"cache_control": {"type": "ephemeral"}}

Handler = Callable[[httpx2.Request], httpx2.Response]


def spec(**changes) -> ModelSpec:
    base = ModelSpec(
        "anthropic", "chat", "claude-test", "", "", {"api_key": "key-test-0123"}, None, None, 5
    )
    return replace(base, **changes)


def kept_to_the_end(messages: list[dict]) -> list[dict]:
    """`messages` with the mark that has Claude cache the conversation up to its last block."""
    marked = deepcopy(messages)
    marked[-1]["content"][-1] |= KEPT
    return marked


def through(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> list[dict]:
    """Answers the adapter's requests with `handler`; returns the bodies it sent."""
    sent: list[dict] = []
    original = backends._anthropic

    def recorded(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        return handler(request)

    def patched(model_spec: ModelSpec):
        http = httpx2.Client(transport=httpx2.MockTransport(recorded))
        return original(model_spec).with_options(http_client=http)

    monkeypatch.setattr(backends, "_anthropic", patched)
    return sent


def message(*content: dict, stop_reason: str = "end_turn", **usage: int) -> Handler:
    body = {
        "id": "msg",
        "type": "message",
        "role": "assistant",
        "model": "claude-test",
        "content": list(content),
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 3, "output_tokens": 5, **usage},
    }
    return lambda request: httpx2.Response(200, json=body)


def sse(*events: dict) -> list[bytes]:
    return [f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode() for e in events]


def streamed(chunks: Iterator[bytes] | list[bytes]) -> Handler:
    headers = {"content-type": "text/event-stream"}
    return lambda request: httpx2.Response(200, headers=headers, content=chunks)


def refused(status: int, kind: str, headers: dict | None = None) -> Handler:
    body = {"type": "error", "error": {"type": kind, "message": "no"}}
    return lambda request: httpx2.Response(status, headers=headers, json=body)


START = {
    "type": "message_start",
    "message": {
        "id": "msg",
        "type": "message",
        "role": "assistant",
        "model": "claude-test",
        "content": [],
        "stop_reason": None,
        "stop_sequence": None,
        "usage": {
            "input_tokens": 10,
            "output_tokens": 1,
            "cache_read_input_tokens": 100,
            "cache_creation_input_tokens": 5,
        },
    },
}


def block(index: int, content: dict) -> dict:
    return {"type": "content_block_start", "index": index, "content_block": content}


def delta(index: int, piece: dict) -> dict:
    return {"type": "content_block_delta", "index": index, "delta": piece}


def stop(index: int) -> dict:
    return {"type": "content_block_stop", "index": index}


ANSWER_EVENTS = [
    START,
    {"type": "ping"},
    block(0, {"type": "thinking", "thinking": "", "signature": ""}),
    delta(0, {"type": "thinking_delta", "thinking": "Let me"}),
    delta(0, {"type": "thinking_delta", "thinking": " think."}),
    delta(0, {"type": "signature_delta", "signature": "sig"}),
    stop(0),
    block(1, {"type": "text", "text": ""}),
    delta(1, {"type": "text_delta", "text": "Hel"}),
    delta(1, {"type": "text_delta", "text": "lo"}),
    stop(1),
    block(2, {"type": "tool_use", "id": "c1", "name": "t", "input": {}}),
    delta(2, {"type": "input_json_delta", "partial_json": '{"a": '}),
    delta(2, {"type": "input_json_delta", "partial_json": "1}"}),
    stop(2),
    {
        "type": "message_delta",
        "delta": {"stop_reason": "tool_use", "stop_sequence": None},
        "usage": {"output_tokens": 42},
    },
    {"type": "message_stop"},
]


def test_the_conversation_is_sent_in_the_messages_format() -> None:
    adapter = Messages(spec())
    assert adapter.messages("sys", TURNS) == WIRE
    assert adapter.tools([TOOL]) == [{"name": "t", "description": "d", "input_schema": PLAIN}]


def test_an_assistant_keeps_its_text_beside_its_calls() -> None:
    said = Turn("assistant", "Let me look.", calls=(CalledTool("c1", "t", {}),))
    assert Messages(spec()).messages("", [said]) == [
        {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "Let me look."},
                {"type": "tool_use", "id": "c1", "name": "t", "input": {}},
            ],
        }
    ]


def test_an_image_type_claude_doesnt_take_is_refused() -> None:
    with pytest.raises(ValueError):
        Messages(spec()).messages("", [Turn("user", "hi", images=((b"BM", "image/bmp"),))])


def test_a_request_carries_the_system_prompt_conversation_and_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec()).send("sys", TURNS, [TOOL])
    assert sent == [
        {
            "model": "claude-test",
            "max_tokens": 4096,  # the API requires one: the default when the spec leaves it unset
            "system": [{"type": "text", "text": "sys", **KEPT}],
            "messages": kept_to_the_end(WIRE),
            "tools": [{"name": "t", "description": "d", "input_schema": PLAIN}],
        }
    ]


def test_without_a_system_prompt_or_tools_neither_is_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec(max_tokens=900)).send("", [Turn("user", "hi")])
    assert sent == [
        {
            "model": "claude-test",
            "max_tokens": 900,
            "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}],
        }
    ]


def test_a_prompt_sent_once_isnt_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    """Storing a prompt nobody sends again costs more than sending it."""
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec()).send("sys", [Turn("user", "hi")])
    assert "cache_control" not in json.dumps(sent)


@pytest.mark.parametrize(
    ("base_url", "kept"),
    [
        ("https://api.anthropic.com", True),
        ("https://res-1.services.ai.azure.com/anthropic", True),
        ("https://gateway.test/anthropic", False),
    ],
)
def test_only_claude_itself_is_asked_to_cache(
    monkeypatch: pytest.MonkeyPatch, base_url: str, kept: bool
) -> None:
    """Another server that speaks this API may refuse a field it doesn't know."""
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec(base_url=base_url)).send("sys", TURNS, [TOOL])
    assert ("cache_control" in json.dumps(sent)) is kept


def test_each_request_of_a_conversation_starts_with_what_the_last_one_cached(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Claude reads a cached prompt back only while every byte before the mark is the same."""

    def unmarked(value):
        if isinstance(value, dict):
            return {k: unmarked(v) for k, v in value.items() if k != "cache_control"}
        return [unmarked(v) for v in value] if isinstance(value, list) else value

    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    asked = [Turn("user", "hi", images=((PNG, "image/png"),))]
    called = [Turn("assistant", "", calls=(CalledTool("c1", "t", {"a": 1}),))]
    for turns in (asked, [*asked, *called, Turn("tool", call_id="c1", name="t", result="r1")]):
        Messages(spec()).send("sys", turns, [TOOL])
    first, second = sent
    for body in sent:  # the marks: the last block of the system prompt, and of the conversation
        assert "cache_control" in body["system"][-1]
        assert "cache_control" in body["messages"][-1]["content"][-1]
        assert json.dumps(body).count("cache_control") == 2
    assert first["tools"] == second["tools"] and first["system"] == second["system"]
    assert unmarked(second["messages"][: len(first["messages"])]) == unmarked(first["messages"])


def test_effort_asks_for_adaptive_thinking(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec(effort="high")).send("", [Turn("user", "hi")])
    assert sent[0]["thinking"] == {"type": "adaptive", "display": "summarized"}
    assert sent[0]["output_config"] == {"effort": "high"}


def test_no_temperature_is_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    """API version 2026-10-21 (the SDK's) refuses any temperature, on every model."""
    sent = through(monkeypatch, message({"type": "text", "text": "ok"}))
    Messages(spec(temperature=0.2)).send("", [Turn("user", "hi")])
    assert "temperature" not in sent[0]


def test_an_answer_reads_its_text_thinking_calls_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answer = message(
        {"type": "thinking", "thinking": "Let me think.", "signature": "sig"},
        {"type": "text", "text": "Hel"},
        {"type": "text", "text": "lo"},
        {"type": "tool_use", "id": "c1", "name": "t", "input": {"a": 1}},
        stop_reason="tool_use",
        input_tokens=10,
        output_tokens=20,
        cache_read_input_tokens=100,
        cache_creation_input_tokens=5,
    )
    through(monkeypatch, answer)
    assert Messages(spec()).send("", [Turn("user", "hi")], [TOOL]) == Answer(
        text="Hello",
        calls=(CalledTool("c1", "t", {"a": 1}),),
        usage=Usage(
            input_tokens=115, output_tokens=20, cache_read_tokens=100, cache_write_tokens=5
        ),
        finish_reason="tool_calls",
        reasoning="Let me think.",
    )


@pytest.mark.parametrize(
    ("stop_reason", "expected"),
    [
        ("end_turn", "stop"),
        ("max_tokens", "length"),
        ("tool_use", "tool_calls"),
        ("refusal", "content_filter"),
    ],
)
def test_the_stop_reason_is_read_in_the_shared_vocabulary(
    monkeypatch: pytest.MonkeyPatch, stop_reason: str, expected: str
) -> None:
    through(monkeypatch, message({"type": "text", "text": "x"}, stop_reason=stop_reason))
    assert Messages(spec()).send("", [Turn("user", "hi")]).finish_reason == expected


def test_a_stream_yields_its_pieces_in_order_then_the_whole_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = through(monkeypatch, streamed(sse(*ANSWER_EVENTS)))
    assert list(Messages(spec(effort="low")).stream("sys", TURNS, [TOOL])) == [
        Delta("reasoning", "Let me"),
        Delta("reasoning", " think."),
        Delta("text", "Hel"),
        Delta("text", "lo"),
        Answer(
            text="Hello",
            calls=(CalledTool("c1", "t", {"a": 1}),),
            # input from message_start (cache folded in), output from message_delta
            usage=Usage(115, 42, cache_read_tokens=100, cache_write_tokens=5),
            finish_reason="tool_calls",
            reasoning="Let me think.",
        ),
    ]
    assert sent[0]["stream"] is True
    assert sent[0]["thinking"] == {"type": "adaptive", "display": "summarized"}
    assert sent[0]["messages"] == kept_to_the_end(WIRE)


def test_a_piece_comes_out_before_the_rest_of_the_stream_arrives(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    chunks = sse(*ANSWER_EVENTS)
    pulled: list[bytes] = []

    def arriving() -> Iterator[bytes]:
        for chunk in chunks:
            pulled.append(chunk)
            yield chunk

    through(monkeypatch, streamed(arriving()))
    pieces = Messages(spec()).stream("", [Turn("user", "hi")])
    assert next(pieces) == Delta("reasoning", "Let me")
    assert len(pulled) < len(chunks)
    pieces.close()


def test_an_error_event_in_a_stream_fails_as_its_error_type(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    overloaded = {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}
    events = [START, block(0, {"type": "text", "text": ""})]
    events += [delta(0, {"type": "text_delta", "text": "Hel"}), overloaded]
    through(monkeypatch, streamed(sse(*events)))
    got: list = []
    with pytest.raises(errors.Unavailable):
        got.extend(Messages(spec()).stream("", [Turn("user", "hi")]))
    assert got == [Delta("text", "Hel")]


def test_a_connection_lost_while_streaming_fails_as_a_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def cut_off() -> Iterator[bytes]:
        yield from sse(START)
        raise httpx2.ReadTimeout("timed out")

    through(monkeypatch, streamed(cut_off()))
    with pytest.raises(errors.TimedOut):
        list(Messages(spec()).stream("", [Turn("user", "hi")]))


@pytest.mark.parametrize("call", ["send", "stream"])
@pytest.mark.parametrize(
    ("handler", "expected"),
    [
        (refused(401, "authentication_error"), errors.Unauthorized),
        (refused(429, "rate_limit_error", {"retry-after": "7"}), errors.RateLimited),
        (refused(529, "overloaded_error"), errors.Unavailable),
        (refused(400, "invalid_request_error"), errors.InvalidRequest),
    ],
)
def test_a_refused_request_fails_as_what_its_status_means(
    monkeypatch: pytest.MonkeyPatch, call: str, handler: Handler, expected: type
) -> None:
    through(monkeypatch, handler)
    with pytest.raises(expected) as failed:
        list(getattr(Messages(spec()), call)("", [Turn("user", "hi")]))
    if expected is errors.RateLimited:  # read from the SDK error kept as the cause
        assert errors.retry_after(failed.value) == 7


def test_a_timeout_fails_as_one_never_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ReadTimeout("timed out", request=request)

    through(monkeypatch, slow)
    with pytest.raises(errors.TimedOut) as failed:
        Messages(spec()).send("", [Turn("user", "hi")])
    assert not errors.retryable(failed.value)


def test_an_endpoint_never_reached_is_unavailable_and_retryable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refused_connection(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("connection refused", request=request)

    through(monkeypatch, refused_connection)
    with pytest.raises(errors.Unavailable) as failed:
        Messages(spec()).send("", [Turn("user", "hi")])
    assert errors.unreachable(failed.value) and errors.retryable(failed.value)
