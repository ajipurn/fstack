"""Gemini through google-genai: the request it gets, the answer read back whole or streamed,
and its failures in fstack's words. A real `genai.Client` answers through a mock transport."""

import json
from collections.abc import Callable
from types import ModuleType
from typing import Any

import httpx
import httpx2
import pytest

from app.llm import backends, errors
from app.llm.backends import Answer, CalledTool, Delta, ToolDefinition, Turn, Usage
from app.llm.providers import google

PNG = b"\x89PNG\r\n\x1a\n\x01\x01\x01\x01"
B64 = "iVBORw0KGgoBAQEB"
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


def spec(**overrides: Any) -> backends.ModelSpec:
    values: dict[str, Any] = {
        "kind": "google",
        "protocol": "chat",
        "model": "gemini-test",
        "base_url": "",
        "region": "",
        "secret": {"api_key": "key-test-0123456789"},
        "temperature": None,
        "max_tokens": None,
        "timeout": 5.0,
        **overrides,
    }
    return backends.ModelSpec(**values)


def through(
    monkeypatch: pytest.MonkeyPatch, answer: Callable[[Any], Any], http: ModuleType = httpx2
) -> list[Any]:
    """Every Gemini client answers through `answer`, over `http` (httpx2 is what the SDK
    picks when it is installed, as it is here). Returns the requests sent."""
    from google import genai
    from google.genai import types

    sent: list[Any] = []

    def handler(request: Any) -> Any:
        sent.append(request)
        return answer(request)

    def client(model_spec: backends.ModelSpec) -> Any:
        options = types.HttpOptions(
            timeout=int(model_spec.timeout * 1000),
            client_args={"transport": http.MockTransport(handler)},
        )
        return genai.Client(api_key=model_spec.secret["api_key"], http_options=options)

    monkeypatch.setattr(backends, "_google", client)
    return sent


def answering(body: dict[str, Any]) -> Callable[[Any], httpx2.Response]:
    return lambda request: httpx2.Response(200, json=body)


def streaming(*chunks: dict[str, Any]) -> Callable[[Any], httpx2.Response]:
    events = "".join(f"data: {json.dumps(chunk)}\r\n\r\n" for chunk in chunks)
    headers = {"content-type": "text/event-stream"}
    return lambda request: httpx2.Response(200, content=events.encode(), headers=headers)


def candidate(*parts: dict[str, Any], finish: str | None = "STOP") -> dict[str, Any]:
    found: dict[str, Any] = {"content": {"role": "model", "parts": list(parts)}}
    return {**found, "finishReason": finish} if finish else found


TEXT = {"candidates": [candidate({"text": "ok"})]}


# ── the request ──────────────────────────────────────────────────────────────


def test_a_conversation_reaches_gemini_as_contents(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, answering(TEXT))
    backends.provider(spec(max_tokens=50)).send("sys", TURNS, [TOOL])

    assert sent[0].url.path.endswith("/models/gemini-test:generateContent")
    body = json.loads(sent[0].content)
    assert body["contents"] == [
        {
            "role": "user",
            "parts": [{"text": "hi"}, {"inlineData": {"mime_type": "image/png", "data": B64}}],
        },
        {
            "role": "model",
            "parts": [
                {"functionCall": {"id": "c1", "name": "t", "args": {"a": 1}}},
                {"functionCall": {"id": "c2", "name": "t", "args": {}}},
            ],
        },
        {
            "role": "user",
            "parts": [
                {"functionResponse": {"id": "c1", "name": "t", "response": {"result": "r1"}}}
            ],
        },
        {
            "role": "user",
            "parts": [
                {"functionResponse": {"id": "c2", "name": "t", "response": {"result": "r2"}}}
            ],
        },
        {"role": "user", "parts": [{"text": "next"}]},
    ]
    assert body["systemInstruction"]["parts"] == [{"text": "sys"}]
    declared = body["tools"][0]["functionDeclarations"]
    assert [(d["name"], d["description"]) for d in declared] == [("t", "d")]
    assert declared[0]["parameters"] == {
        "type": "OBJECT",
        "properties": {"a": {"type": "INTEGER"}},
        "required": ["a"],
    }
    # Unset temperature and effort are left to the model: only the output cap is sent.
    assert body["generationConfig"] == {"maxOutputTokens": 50}


def test_a_bare_request_sends_only_the_contents(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, answering(TEXT))
    backends.provider(spec()).send("", [Turn("user", "hi")])

    body = json.loads(sent[0].content)
    assert body == {"contents": [{"role": "user", "parts": [{"text": "hi"}]}]}


def test_temperature_and_effort_are_sent_when_set(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, answering(TEXT))
    backends.provider(spec(temperature=0.0, effort="medium")).send("", [Turn("user", "hi")])

    config = json.loads(sent[0].content)["generationConfig"]
    assert config["temperature"] == 0.0
    assert config["thinkingConfig"] == {"thinking_level": "MEDIUM", "include_thoughts": True}


def test_a_thinking_models_thoughts_are_asked_for_at_its_default_level(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = through(monkeypatch, answering(TEXT))
    backends.provider(spec(reasons=True)).send("", [Turn("user", "hi")])
    config = json.loads(sent[0].content)["generationConfig"]
    assert config["thinkingConfig"] == {"include_thoughts": True}


def test_an_image_type_gemini_doesnt_take_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = through(monkeypatch, answering(TEXT))
    with pytest.raises(ValueError, match="image/svg"):
        backends.provider(spec()).send("", [Turn("user", images=((b"<svg/>", "image/svg+xml"),))])
    assert sent == []


# ── the answer, whole ────────────────────────────────────────────────────────


def test_the_answer_comes_back_with_its_thoughts_calls_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    usage = {
        "promptTokenCount": 120,
        "candidatesTokenCount": 30,
        "thoughtsTokenCount": 70,
        "cachedContentTokenCount": 100,
        "totalTokenCount": 220,
    }
    parts = (
        {"text": "Thinking it over. ", "thought": True},
        {"text": "Then the tool.", "thought": True},
        {"text": "Let me look. "},
        {"functionCall": {"id": "fc-1", "name": "t", "args": {"a": 1}}},
        {"text": "Done."},
        {"functionCall": {"name": "t", "args": {}}},  # the Gemini API may send no id
    )
    through(monkeypatch, answering({"candidates": [candidate(*parts)], "usageMetadata": usage}))
    answer = backends.provider(spec()).send("", [Turn("user", "hi")], [TOOL])

    assert answer.text == "Let me look. Done."
    assert answer.reasoning == "Thinking it over. Then the tool."
    assert answer.calls[0] == CalledTool("fc-1", "t", {"a": 1})
    made = answer.calls[1]
    assert (made.name, made.arguments) == ("t", {}) and made.id
    assert answer.usage == Usage(input_tokens=120, output_tokens=100, cache_read_tokens=100)
    assert answer.finish_reason == "stop"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("STOP", "stop"), ("MAX_TOKENS", "length"), ("SAFETY", "content_filter")],
)
def test_the_answer_says_why_the_model_stopped(
    monkeypatch: pytest.MonkeyPatch, raw: str, expected: str
) -> None:
    body = {"candidates": [candidate({"text": '{"a":'}, finish=raw)]}
    through(monkeypatch, answering(body))
    answer = backends.provider(spec()).send("", [Turn("user", "hi")])
    assert (answer.text, answer.finish_reason) == ('{"a":', expected)


def test_a_blocked_prompt_is_filtered(monkeypatch: pytest.MonkeyPatch) -> None:
    body = {
        "promptFeedback": {"blockReason": "SAFETY"},
        "usageMetadata": {"promptTokenCount": 8, "totalTokenCount": 8},
    }
    through(monkeypatch, answering(body))
    answer = backends.provider(spec()).send("", [Turn("user", "hi")])
    assert answer == Answer("", (), Usage(input_tokens=8), "content_filter")


# ── the answer, streamed ─────────────────────────────────────────────────────


def test_a_stream_yields_each_piece_then_the_whole_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = through(
        monkeypatch,
        streaming(
            {"candidates": [candidate({"text": "Hmm, ", "thought": True}, finish=None)]},
            {"candidates": [candidate({"text": "a tool.", "thought": True}, finish=None)]},
            {
                "candidates": [candidate({"text": "Hel"}, finish=None)],
                "usageMetadata": {"promptTokenCount": 9},
            },
            {"candidates": [candidate({"text": "lo"}, finish=None)]},
            {
                "candidates": [
                    candidate({"functionCall": {"id": "fc-1", "name": "t", "args": {"a": 2}}})
                ],
                "usageMetadata": {
                    "promptTokenCount": 9,
                    "candidatesTokenCount": 4,
                    "thoughtsTokenCount": 6,
                    "cachedContentTokenCount": 2,
                },
            },
        ),
    )
    items = list(backends.provider(spec(effort="high")).stream("sys", [Turn("user", "hi")], [TOOL]))

    assert sent[0].url.path.endswith("/models/gemini-test:streamGenerateContent")
    assert sent[0].url.params["alt"] == "sse"
    assert json.loads(sent[0].content)["generationConfig"]["thinkingConfig"] == {
        "thinking_level": "HIGH",
        "include_thoughts": True,
    }
    assert items[:-1] == [
        Delta("reasoning", "Hmm, "),
        Delta("reasoning", "a tool."),
        Delta("text", "Hel"),
        Delta("text", "lo"),
    ]
    assert items[-1] == Answer(
        "Hello",
        (CalledTool("fc-1", "t", {"a": 2}),),
        Usage(input_tokens=9, output_tokens=10, cache_read_tokens=2),
        "stop",
        "Hmm, a tool.",
    )


def test_a_stream_cut_off_or_blocked_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    through(
        monkeypatch,
        streaming(
            {"candidates": [candidate({"text": "Hel"}, finish=None)]},
            {"candidates": [candidate({"text": "lo"}, finish="MAX_TOKENS")]},
        ),
    )
    *_, cut = backends.provider(spec()).stream("", [Turn("user", "hi")])
    assert isinstance(cut, Answer) and (cut.text, cut.finish_reason) == ("Hello", "length")

    through(monkeypatch, streaming({"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}}))
    items = list(backends.provider(spec()).stream("", [Turn("user", "hi")]))
    assert items == [Answer("", (), Usage(), "content_filter")]


# ── failures ─────────────────────────────────────────────────────────────────


def refusing(status: int, reason: str, message: str, details: list | None = None) -> Callable:
    error = {"code": status, "message": message, "status": reason, "details": details or []}
    return lambda request: httpx2.Response(status, json={"error": error})


@pytest.mark.parametrize(
    ("status", "reason", "kind"),
    [
        (401, "UNAUTHENTICATED", errors.Unauthorized),
        (403, "PERMISSION_DENIED", errors.Forbidden),
        (404, "NOT_FOUND", errors.ModelNotFound),
        (400, "INVALID_ARGUMENT", errors.InvalidRequest),
        (500, "INTERNAL", errors.Unavailable),
        (503, "UNAVAILABLE", errors.Unavailable),
    ],
)
def test_an_answered_failure_is_named_by_its_status(
    monkeypatch: pytest.MonkeyPatch, status: int, reason: str, kind: type
) -> None:
    through(monkeypatch, refusing(status, reason, "no"))
    with pytest.raises(kind) as failed:
        backends.provider(spec()).send("", [Turn("user", "hi")])
    assert failed.value.status_code == status
    assert errors.retryable(failed.value) is (status >= 500)


@pytest.mark.parametrize("streamed", [False, True])
def test_a_rate_limit_says_how_long_to_wait(
    monkeypatch: pytest.MonkeyPatch, streamed: bool
) -> None:
    info = {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "17s"}
    through(monkeypatch, refusing(429, "RESOURCE_EXHAUSTED", "per minute", [info]))
    gemini = backends.provider(spec())
    with pytest.raises(errors.RateLimited) as failed:
        if streamed:
            list(gemini.stream("", [Turn("user", "hi")]))
        else:
            gemini.send("", [Turn("user", "hi")])
    assert errors.rate_limited(failed.value) and errors.retryable(failed.value)
    assert errors.retry_after(failed.value) == 17.0


@pytest.mark.parametrize("http", [httpx2, httpx], ids=["httpx2", "httpx"])
@pytest.mark.parametrize("streamed", [False, True])
def test_a_timeout_is_never_retried(
    monkeypatch: pytest.MonkeyPatch, http: ModuleType, streamed: bool
) -> None:
    def slow(request: Any) -> Any:
        raise http.ReadTimeout("timed out", request=request)

    through(monkeypatch, slow, http)
    gemini = backends.provider(spec())
    with pytest.raises(errors.TimedOut) as failed:
        if streamed:
            list(gemini.stream("", [Turn("user", "hi")]))
        else:
            gemini.send("", [Turn("user", "hi")])
    assert not errors.retryable(failed.value) and not errors.unreachable(failed.value)


@pytest.mark.parametrize("http", [httpx2, httpx], ids=["httpx2", "httpx"])
def test_an_endpoint_never_reached_is_retried(
    monkeypatch: pytest.MonkeyPatch, http: ModuleType
) -> None:
    def refused(request: Any) -> Any:
        raise http.ConnectError("connection refused", request=request)

    through(monkeypatch, refused, http)
    with pytest.raises(errors.Unavailable) as failed:
        backends.provider(spec()).send("", [Turn("user", "hi")])
    assert errors.unreachable(failed.value) and errors.retryable(failed.value)
    assert errors.public_message(failed.value).startswith("The provider could not be reached.")


def test_failure_leaves_what_it_doesnt_know_alone() -> None:
    known = errors.RateLimited("slow down", 429)
    other = ValueError("Enter an API key for this provider.")
    assert google.failure(known) is known
    assert google.failure(other) is other


def test_listing_gemini_models_keeps_its_client_open(monkeypatch: pytest.MonkeyPatch) -> None:
    """A genai.Client closes its HTTP client once it is let go: a lister that drops it
    before the request goes out fails on every call."""
    models = [
        {"name": "models/gemini-test", "supportedGenerationMethods": ["generateContent"]},
        {"name": "models/embedding-test", "supportedGenerationMethods": ["embedContent"]},
    ]
    sent = through(monkeypatch, answering({"models": models}))
    listing = backends.model_listing(spec())
    assert "gemini-test" in listing.text and len(sent) == 1
