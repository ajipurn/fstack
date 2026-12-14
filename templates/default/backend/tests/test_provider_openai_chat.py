"""OpenAI Chat Completions through the official SDK: the request it sends, the answer it
reads (whole and streamed), and its failures in fstack's words."""

import json

import httpx
import pytest

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ModelSpec, ToolDefinition, Turn
from app.llm.providers.openai_chat import Chat

PNG = b"\x89PNG\r\n\x1a\n\x01\x01\x01\x01"
TURNS = [
    Turn("user", "hi", images=((PNG, "image/png"),)),
    Turn("assistant", "", calls=(CalledTool("c1", "t", {"a": 1}),)),
    Turn("tool", call_id="c1", name="t", result="r1"),
    Turn("user", "next"),
]
TOOL = ToolDefinition("t", "d", {"type": "object", "properties": {"a": {"type": "integer"}}})


def spec(**overrides: object) -> ModelSpec:
    values: dict = {
        "kind": "openai",
        "protocol": "chat",
        "model": "gpt-test",
        "base_url": "https://api.openai.test/v1",
        "region": "",
        "secret": {"api_key": "sk-test-0123456789"},
        "temperature": None,
        "max_tokens": None,
        "timeout": 5,
        **overrides,
    }
    return ModelSpec(**values)


def through(monkeypatch: pytest.MonkeyPatch, handler) -> list[dict]:
    sent: list[dict] = []
    original = backends._openai

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return handler(request)

    def patched(model_spec: ModelSpec):
        transport = httpx.MockTransport(answer)
        return original(model_spec).with_options(http_client=httpx.Client(transport=transport))

    monkeypatch.setattr(backends, "_openai", patched)
    return sent


def completion(message: dict, finish: str = "stop", usage: dict | None = None) -> httpx.Response:
    usage = usage or {"prompt_tokens": 120, "completion_tokens": 30, "total_tokens": 150}
    body = {
        "id": "x",
        "object": "chat.completion",
        "created": 0,
        "model": "gpt-test",
        "choices": [{"index": 0, "finish_reason": finish, "message": message}],
        "usage": usage,
    }
    return httpx.Response(200, json=body)


def test_a_conversation_goes_in_the_chat_wire_format() -> None:
    chat = Chat(spec())
    sent = chat.messages("sys", TURNS)
    assert sent[0] == {"role": "system", "content": "sys"}
    assert sent[1]["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert sent[2]["tool_calls"][0]["function"] == {"name": "t", "arguments": '{"a": 1}'}
    assert sent[3] == {"role": "tool", "tool_call_id": "c1", "content": "r1"}
    [tool] = chat.tools([TOOL])
    assert (
        tool["type"] == "function"
        and tool["function"]["parameters"]["additionalProperties"] is False
    )


def test_only_the_settings_that_are_set_are_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, lambda _: completion({"role": "assistant", "content": "OK"}))
    Chat(spec()).send("", [Turn("user", "hi")])
    Chat(spec(temperature=0.2, max_tokens=50, effort="high")).send("", [Turn("user", "hi")], [TOOL])
    assert not {"temperature", "max_tokens", "reasoning_effort", "tools"} & set(sent[0])
    assert (sent[1]["temperature"], sent[1]["max_tokens"], sent[1]["reasoning_effort"]) == (
        0.2,
        50,
        "high",
    )
    assert sent[1]["tools"][0]["function"]["name"] == "t"


def test_an_answer_reads_its_text_calls_reasoning_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    message = {
        "role": "assistant",
        "content": None,
        "reasoning_content": "Let me check.",
        "tool_calls": [
            {"id": "call_1", "type": "function", "function": {"name": "t", "arguments": '{"a": 2}'}}
        ],
    }
    usage = {
        "prompt_tokens": 120,
        "completion_tokens": 30,
        "total_tokens": 150,
        "prompt_tokens_details": {"cached_tokens": 100},
    }
    through(monkeypatch, lambda _: completion(message, "tool_calls", usage))
    answer = Chat(spec()).send("", [Turn("user", "hi")], [TOOL])
    assert answer.calls == (CalledTool("call_1", "t", {"a": 2}),)
    assert answer.reasoning == "Let me check." and answer.finish_reason == backends.TOOL_CALLS
    assert (answer.usage.input_tokens, answer.usage.cache_read_tokens) == (120, 100)


def sse(*chunks: dict) -> httpx.Response:
    lines = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, content=lines.encode()
    )


def chunk(delta: dict | None, finish: str | None = None, **extra: object) -> dict:
    choices = [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]
    return {
        "id": "x",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "m",
        "choices": choices,
        **extra,
    }


def test_a_stream_yields_its_pieces_then_the_whole_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = {
        "index": 0,
        "id": "call_1",
        "type": "function",
        "function": {"name": "t", "arguments": '{"a"'},
    }
    rest = {"index": 0, "function": {"arguments": ": 3}"}}
    usage = {"prompt_tokens": 9, "completion_tokens": 4, "total_tokens": 13}
    sent = through(
        monkeypatch,
        lambda _: sse(
            chunk({"role": "assistant", "content": ""}),
            chunk({"reasoning": "Hm."}),
            chunk({"content": "Hel"}),
            chunk({"content": "lo"}),
            chunk({"tool_calls": [call]}),
            chunk({"tool_calls": [rest]}),
            chunk({}, "tool_calls"),
            chunk(None, usage=usage),
        ),
    )
    items = list(Chat(spec()).stream("", [Turn("user", "hi")], [TOOL]))
    assert items[:3] == [Delta("reasoning", "Hm."), Delta("text", "Hel"), Delta("text", "lo")]
    answer = items[-1]
    assert isinstance(answer, Answer) and answer.text == "Hello" and answer.reasoning == "Hm."
    assert answer.calls == (CalledTool("call_1", "t", {"a": 3}),)
    assert answer.finish_reason == backends.TOOL_CALLS and answer.usage.total == 13
    assert sent[0]["stream"] is True and sent[0]["stream_options"] == {"include_usage": True}


@pytest.mark.parametrize(
    ("status", "body", "failure"),
    [
        (
            401,
            {"error": {"message": "bad key", "type": "invalid_request_error"}},
            errors.Unauthorized,
        ),
        (429, {"error": {"message": "slow", "type": "requests"}}, errors.RateLimited),
        (429, {"error": {"message": "pay", "code": "insufficient_quota"}}, errors.QuotaExceeded),
        (500, {"error": {"message": "boom"}}, errors.Unavailable),
        (400, {"error": {"message": "bad", "code": "content_filter"}}, errors.ContentBlocked),
    ],
)
def test_failures_are_named_in_fstacks_words(
    monkeypatch: pytest.MonkeyPatch, status: int, body: dict, failure: type
) -> None:
    through(monkeypatch, lambda _: httpx.Response(status, json=body))
    with pytest.raises(failure) as raised:
        Chat(spec()).send("", [Turn("user", "hi")])
    assert raised.value.status_code == status


def test_a_timeout_is_a_timeout_and_never_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    through(monkeypatch, slow)
    with pytest.raises(errors.TimedOut) as raised:
        Chat(spec()).send("", [Turn("user", "hi")])
    assert not errors.retryable(raised.value)
