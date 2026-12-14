"""The OpenAI Responses adapter, through the real SDK client and a mock transport."""

import json

import httpx
import openai
import pytest

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ToolDefinition, Turn, Usage
from app.llm.providers import openai_responses
from app.llm.providers.openai_responses import Responses

Answered = httpx.Response | Exception


@pytest.fixture(autouse=True)
def no_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openai_responses, "NO_SUMMARY", set())


def spec(**overrides: object) -> backends.ModelSpec:
    values: dict = {
        "kind": "openai",
        "protocol": "responses",
        "model": "gpt-test",
        "base_url": "https://api.openai.test/v1",
        "region": "",
        "secret": {"api_key": "sk-test-0123456789"},
        "temperature": None,
        "max_tokens": None,
        "timeout": 5.0,
        **overrides,
    }
    return backends.ModelSpec(**values)


def wire(monkeypatch: pytest.MonkeyPatch, *answers: Answered) -> list[dict]:
    """The provider answers each request with the next of `answers`; returns the bodies sent."""
    sent: list[dict] = []
    queue = list(answers)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/responses"
        sent.append(json.loads(request.content))
        answer = queue.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    original = backends._openai

    def patched(model_spec: backends.ModelSpec):
        transport = httpx.MockTransport(handler)
        return original(model_spec).with_options(http_client=httpx.Client(transport=transport))

    monkeypatch.setattr(backends, "_openai", patched)
    return sent


# ── response bodies ──────────────────────────────────────────────────────────


def message(text: str) -> dict:
    content = [{"type": "output_text", "text": text, "annotations": []}]
    return {
        "type": "message",
        "id": "msg_1",
        "role": "assistant",
        "status": "completed",
        "content": content,
    }


def call(call_id: str, name: str, arguments: dict) -> dict:
    return {
        "type": "function_call",
        "id": f"fc_{call_id}",
        "call_id": call_id,
        "name": name,
        "arguments": json.dumps(arguments),
        "status": "completed",
    }


def reasoning(*parts: str) -> dict:
    summary = [{"type": "summary_text", "text": part} for part in parts]
    return {"type": "reasoning", "id": "rs_1", "summary": summary}


USAGE = {
    "input_tokens": 1200,
    "output_tokens": 300,
    "total_tokens": 1500,
    "input_tokens_details": {"cached_tokens": 1000, "cache_write_tokens": 100},
    "output_tokens_details": {"reasoning_tokens": 120},
}


def response(*output: dict, status: str = "completed", reason: str | None = None) -> dict:
    return {
        "id": "resp_1",
        "object": "response",
        "created_at": 0,
        "model": "gpt-test",
        "status": status,
        "incomplete_details": {"reason": reason} if reason else None,
        "output": list(output),
        "usage": USAGE,
        "parallel_tool_calls": True,
        "tool_choice": "auto",
        "tools": [],
    }


def answered(*output: dict, **details: str | None) -> httpx.Response:
    return httpx.Response(200, json=response(*output, **details))


def refused(status: int, message: str, **error: str) -> httpx.Response:
    body = {"message": message, "type": "invalid_request_error", **error}
    return httpx.Response(status, json={"error": body})


def streamed(*events: dict) -> httpx.Response:
    lines = [f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events]
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, content="".join(lines).encode()
    )


def event(kind: str, number: int, **fields: object) -> dict:
    return {"type": kind, "sequence_number": number, **fields}


def text_delta(number: int, delta: str) -> dict:
    fields = {"item_id": "msg_1", "output_index": 1, "content_index": 0, "logprobs": []}
    return event("response.output_text.delta", number, delta=delta, **fields)


def summary_delta(number: int, delta: str, part: int) -> dict:
    fields = {"item_id": "rs_1", "output_index": 0, "summary_index": part}
    return event("response.reasoning_summary_text.delta", number, delta=delta, **fields)


def finished(number: int, body: dict) -> dict:
    kinds = {"completed": "response.completed", "incomplete": "response.incomplete"}
    return event(kinds.get(body["status"], "response.failed"), number, response=body)


# ── the request ──────────────────────────────────────────────────────────────

PNG = b"\x89PNG\r\n\x1a\nimage"
CONVERSATION = [
    Turn("user", "What is this?", images=((PNG, "image/png"),)),
    Turn("assistant", "Let me look.", calls=(CalledTool("call_1", "lookup", {"q": "png"}),)),
    Turn("tool", call_id="call_1", name="lookup", result="A picture."),
    Turn("assistant", calls=(CalledTool("call_2", "lookup", {}), CalledTool("call_3", "now", {}))),
    Turn("tool", call_id="call_2", name="lookup", result="Nothing."),
    Turn("tool", call_id="call_3", name="now", result="Noon."),
    Turn("user", images=((PNG, "image/png"),)),
]
LOOKUP = ToolDefinition(
    "lookup",
    "Look something up.",
    {
        "title": "LookupArgs",
        "type": "object",
        "properties": {"q": {"title": "Q", "type": "string", "description": "What to find."}},
        "required": ["q"],
    },
)


def test_a_conversation_goes_as_input_items(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = wire(monkeypatch, answered(message("OK")))
    Responses(spec(max_tokens=64, temperature=0.2)).send("Be brief.", CONVERSATION, [LOOKUP])

    image = {"type": "input_image", "image_url": backends.data_uri(PNG, "image/png")}
    assert sent[0]["input"] == [
        {
            "type": "message",
            "role": "system",
            "content": [{"type": "input_text", "text": "Be brief."}],
        },
        {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": "What is this?"}, image],
        },
        {
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": "Let me look."}],
        },
        {
            "type": "function_call",
            "call_id": "call_1",
            "name": "lookup",
            "arguments": '{"q": "png"}',
        },
        {"type": "function_call_output", "call_id": "call_1", "output": "A picture."},
        {"type": "function_call", "call_id": "call_2", "name": "lookup", "arguments": "{}"},
        {"type": "function_call", "call_id": "call_3", "name": "now", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "call_2", "output": "Nothing."},
        {"type": "function_call_output", "call_id": "call_3", "output": "Noon."},
        {"type": "message", "role": "user", "content": [image]},
    ]
    assert sent[0]["tools"] == [
        {
            "type": "function",
            "name": "lookup",
            "description": "Look something up.",
            "parameters": {
                "type": "object",
                "properties": {"q": {"type": "string", "description": "What to find."}},
                "required": ["q"],
                "additionalProperties": False,
            },
        }
    ]
    assert sent[0]["model"] == "gpt-test"
    assert sent[0]["max_output_tokens"] == 64 and sent[0]["temperature"] == 0.2
    assert "reasoning" not in sent[0] and "stream" not in sent[0]


def test_unset_options_are_left_out(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = wire(monkeypatch, answered(message("OK")))
    Responses(spec()).send("", [Turn("user", "Hi")])
    assert sent[0] == {
        "model": "gpt-test",
        "input": [
            {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Hi"}]}
        ],
    }


def test_the_effort_asks_for_a_reasoning_summary(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = wire(monkeypatch, answered(message("OK")))
    Responses(spec(effort="high")).send("", [Turn("user", "Hi")])
    assert sent[0]["reasoning"] == {"effort": "high", "summary": "auto"}


def test_a_reasoning_model_is_asked_for_its_summary_at_its_default_effort(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = wire(monkeypatch, answered(message("OK")), answered(message("OK")))
    Responses(spec(reasons=True)).send("", [Turn("user", "Hi")])
    Responses(spec()).send("", [Turn("user", "Hi")])
    assert sent[0]["reasoning"] == {"summary": "auto"}  # no effort: the model's own
    assert "reasoning" not in sent[1]  # a model that doesn't reason is asked nothing


def test_a_refused_summary_at_the_default_effort_goes_without_reasoning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    summary = refused(400, UNVERIFIED, param="reasoning.summary", code="unsupported_value")
    sent = wire(monkeypatch, summary, answered(message("OK")))
    assert (
        Responses(spec(reasons=True, model="gpt-default")).send("", [Turn("user", "Hi")]).text
        == "OK"
    )
    assert sent[0]["reasoning"] == {"summary": "auto"} and "reasoning" not in sent[1]


# ── the answer ───────────────────────────────────────────────────────────────


def test_an_answer_brings_its_text_calls_reasoning_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    output = (
        reasoning("**Looking**", "Then answering."),
        message("Checking."),
        call("call_1", "lookup", {"q": "png"}),
        call("call_2", "now", {}),
    )
    wire(monkeypatch, answered(*output))
    answer = Responses(spec(effort="low")).send("", [Turn("user", "Hi")], [LOOKUP])
    assert answer == Answer(
        text="Checking.",
        calls=(CalledTool("call_1", "lookup", {"q": "png"}), CalledTool("call_2", "now", {})),
        usage=Usage(
            input_tokens=1200, output_tokens=300, cache_read_tokens=1000, cache_write_tokens=100
        ),
        finish_reason=backends.STOP,
        reasoning="**Looking**\n\nThen answering.",
    )


@pytest.mark.parametrize(
    ("status", "reason", "expected"),
    [
        ("completed", None, backends.STOP),
        ("incomplete", "max_output_tokens", backends.LENGTH),
        ("incomplete", "content_filter", backends.FILTERED),
    ],
)
def test_an_answer_says_why_it_stopped(
    monkeypatch: pytest.MonkeyPatch, status: str, reason: str | None, expected: str
) -> None:
    wire(monkeypatch, answered(message('{"a":'), status=status, reason=reason))
    answer = Responses(spec()).send("", [Turn("user", "Hi")])
    assert answer.finish_reason == expected and answer.text == '{"a":'


# ── a refused reasoning summary ──────────────────────────────────────────────

UNVERIFIED = (
    "Your organization must be verified to generate reasoning summaries. Please go to:"
    " https://platform.openai.com/settings/organization/general and click on Verify"
    " Organization."
)


def ask(adapter: Responses, how: str) -> Answer:
    if how == "send":
        return adapter.send("", [Turn("user", "Hi")])
    *_, last = adapter.stream("", [Turn("user", "Hi")])
    assert isinstance(last, Answer)
    return last


def ok(how: str) -> httpx.Response:
    if how == "send":
        return answered(message("OK"))
    return streamed(text_delta(1, "OK"), finished(2, response(message("OK"))))


@pytest.mark.parametrize("how", ["send", "stream"])
def test_a_refused_summary_is_asked_once_more_without_it_and_remembered(
    monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    summary = refused(400, UNVERIFIED, param="reasoning.summary", code="unsupported_value")
    sent = wire(monkeypatch, summary, ok(how), ok(how), ok(how))
    adapter = Responses(spec(effort="medium"))

    assert ask(adapter, how).text == "OK"
    assert [body["reasoning"] for body in sent] == [
        {"effort": "medium", "summary": "auto"},
        {"effort": "medium"},
    ]
    assert ask(adapter, how).text == "OK"  # this model goes without from the start
    assert sent[2]["reasoning"] == {"effort": "medium"}
    ask(Responses(spec(effort="medium", model="gpt-other")), how)  # another model still asks
    assert sent[3]["reasoning"] == {"effort": "medium", "summary": "auto"}


def test_a_refusal_for_anything_else_is_not_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    stream_unverified = "Your organization must be verified to stream this model."
    sent = wire(monkeypatch, refused(400, stream_unverified, param="stream"))
    with pytest.raises(errors.InvalidRequest):
        list(Responses(spec(effort="high")).stream("", [Turn("user", "Hi")]))
    assert len(sent) == 1 and not openai_responses.NO_SUMMARY


# ── streaming ────────────────────────────────────────────────────────────────


def test_a_stream_yields_its_pieces_then_the_whole_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    final = response(
        reasoning("**Looking**", "Then answering."),
        message("Hello there"),
        call("call_1", "lookup", {"q": "png"}),
    )
    added = {"type": "function_call", "id": "fc_call_1", "call_id": "call_1", "name": "lookup"}
    events = [
        event(
            "response.created", 0, response={**response(), "status": "in_progress", "usage": None}
        ),
        summary_delta(1, "**Look", 0),
        summary_delta(2, "ing**", 0),
        summary_delta(3, "Then answering.", 1),
        text_delta(4, "Hello"),
        text_delta(5, " there"),
        event("response.output_item.added", 6, output_index=2, item={**added, "arguments": ""}),
        event(
            "response.function_call_arguments.delta",
            7,
            item_id="fc_call_1",
            output_index=2,
            delta='{"q": "png"}',
        ),
        finished(8, final),
    ]
    sent = wire(monkeypatch, streamed(*events))
    pieces = list(Responses(spec(effort="low")).stream("", [Turn("user", "Hi")], [LOOKUP]))

    assert sent[0]["stream"] is True
    assert pieces == [
        Delta("reasoning", "**Look"),
        Delta("reasoning", "ing**"),
        Delta("reasoning", "\n\nThen answering."),
        Delta("text", "Hello"),
        Delta("text", " there"),
        Answer(
            text="Hello there",
            calls=(CalledTool("call_1", "lookup", {"q": "png"}),),
            usage=Usage(
                input_tokens=1200, output_tokens=300, cache_read_tokens=1000, cache_write_tokens=100
            ),
            finish_reason=backends.STOP,
            reasoning="**Looking**\n\nThen answering.",
        ),
    ]


def test_a_stream_cut_off_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    body = response(message("Hel"), status="incomplete", reason="max_output_tokens")
    wire(monkeypatch, streamed(text_delta(1, "Hel"), finished(2, body)))
    *_, last = Responses(spec(max_tokens=2)).stream("", [Turn("user", "Hi")])
    assert isinstance(last, Answer) and last.finish_reason == backends.LENGTH


def failed_body(code: str) -> dict:
    return {**response(), "status": "failed", "error": {"code": code, "message": "It broke."}}


@pytest.mark.parametrize(
    ("ending", "expected"),
    [
        (finished(2, failed_body("server_error")), errors.Unavailable),
        (finished(2, failed_body("rate_limit_exceeded")), errors.RateLimited),
        (finished(2, failed_body("invalid_prompt")), errors.ModelFailed),
        (
            event("error", 2, code="server_error", message="It broke.", param=None),
            errors.Unavailable,
        ),
        (
            event("error", 2, error={"type": "server_error", "code": "x", "message": "It broke."}),
            errors.ModelFailed,
        ),
    ],
)
def test_a_stream_that_fails_raises_after_what_it_said(
    monkeypatch: pytest.MonkeyPatch, ending: dict, expected: type[Exception]
) -> None:
    wire(monkeypatch, streamed(text_delta(1, "Hel"), ending))
    pieces = Responses(spec()).stream("", [Turn("user", "Hi")])
    assert next(pieces) == Delta("text", "Hel")
    with pytest.raises(expected, match="It broke"):
        next(pieces)


def test_a_stream_that_ends_early_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    wire(monkeypatch, streamed(text_delta(1, "Hel")))
    with pytest.raises(errors.ModelFailed):
        list(Responses(spec()).stream("", [Turn("user", "Hi")]))


# ── errors ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("how", ["send", "stream"])
@pytest.mark.parametrize(
    ("answer", "expected", "cause"),
    [
        (
            refused(401, "Incorrect API key provided."),
            errors.Unauthorized,
            openai.AuthenticationError,
        ),
        (refused(429, "Rate limit reached."), errors.RateLimited, openai.RateLimitError),
        (refused(500, "The server had an error."), errors.Unavailable, openai.InternalServerError),
        (httpx.ReadTimeout("timed out"), errors.TimedOut, openai.APITimeoutError),
    ],
)
def test_a_failure_becomes_a_provider_failure(
    monkeypatch: pytest.MonkeyPatch,
    how: str,
    answer: Answered,
    expected: type[Exception],
    cause: type[Exception],
) -> None:
    wire(monkeypatch, answer)
    with pytest.raises(expected) as raised:
        ask(Responses(spec()), how)
    assert isinstance(raised.value.__cause__, cause)
    assert errors.retryable(raised.value) is (expected in (errors.RateLimited, errors.Unavailable))
