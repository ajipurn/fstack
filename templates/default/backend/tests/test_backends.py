"""What every backend default ships reports back besides text: why the model stopped,
and how a failure should be retried."""

import json
from collections.abc import Callable

import httpx
import httpx2
import llmfy
import pytest

from app.llm import backends
from app.llm.client import CallFailed, Completion, complete
from app.llm.errors import (
    needs_responses,
    public_message,
    rejects_temperature,
    retry_after,
    retryable,
    unreachable,
)

Handler = Callable[[httpx.Request], httpx.Response]


def spec(kind: str, **overrides: object) -> backends.ModelSpec:
    values: dict = {
        "kind": kind,
        "protocol": "chat",
        "model": "model-test",
        "base_url": "",
        "region": "us-east-1",
        "secret": {
            "api_key": "key-test-0123456789",
            "aws_access_key_id": "AKIATESTTESTTESTTEST",
            "aws_secret_access_key": "secret-test-0123456789",
        },
        "temperature": None,
        "max_tokens": 50,
        "timeout": 5.0,
        **overrides,
    }
    return backends.ModelSpec(**values)


def openai_through(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> None:
    original = backends._openai

    def patched(model_spec: backends.ModelSpec):
        model = original(model_spec)
        transport = httpx.MockTransport(handler)
        model.client = model.client.with_options(http_client=httpx.Client(transport=transport))
        return model

    monkeypatch.setattr(backends, "_openai", patched)


def anthropic_through(monkeypatch: pytest.MonkeyPatch, handler: Callable) -> None:
    original = backends._anthropic

    def patched(model_spec: backends.ModelSpec):
        model = original(model_spec)
        transport = httpx2.MockTransport(handler)
        model.client = model.client.with_options(http_client=httpx2.Client(transport=transport))
        return model

    monkeypatch.setattr(backends, "_anthropic", patched)


def google_through(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> None:
    from google import genai
    from google.genai import types

    original = backends._google

    def patched(model_spec: backends.ModelSpec):
        model = original(model_spec)
        http = httpx.Client(transport=httpx.MockTransport(handler))
        model.client = genai.Client(
            api_key="key-test-0123456789", http_options=types.HttpOptions(httpx_client=http)
        )
        return model

    monkeypatch.setattr(backends, "_google", patched)


def bedrock_answering(monkeypatch: pytest.MonkeyPatch, answer: dict) -> None:
    from botocore.stub import Stubber

    original = backends._bedrock

    def patched(model_spec: backends.ModelSpec):
        model = original(model_spec)
        stub = Stubber(model.client)
        stub.add_response("converse", answer)
        stub.activate()
        return model

    monkeypatch.setattr(backends, "_bedrock", patched)


def bedrock_refusing(monkeypatch: pytest.MonkeyPatch, code: str, status: int, message: str) -> None:
    from botocore.stub import Stubber

    original = backends._bedrock

    def patched(model_spec: backends.ModelSpec):
        model = original(model_spec)
        stub = Stubber(model.client)
        stub.add_client_error(
            "converse", service_error_code=code, service_message=message, http_status_code=status
        )
        stub.activate()
        return model

    monkeypatch.setattr(backends, "_bedrock", patched)


# ── finish reasons ───────────────────────────────────────────────────────────


def chat_answer(finish: str) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        message = {"role": "assistant", "content": '{"a":'}
        choice = {"index": 0, "finish_reason": finish, "message": message}
        usage = {"prompt_tokens": 3, "completion_tokens": 50, "total_tokens": 53}
        body = {"id": "c", "object": "chat.completion", "created": 0, "model": "model-test"}
        return httpx.Response(200, json={**body, "choices": [choice], "usage": usage})

    return handler


def responses_answer(status: str, reason: str | None) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        text = {"type": "output_text", "text": '{"a":', "annotations": []}
        message = {"type": "message", "id": "m", "role": "assistant", "status": status}
        usage = {
            "input_tokens": 3,
            "output_tokens": 50,
            "total_tokens": 53,
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens_details": {"reasoning_tokens": 0},
        }
        body = {
            "id": "r",
            "object": "response",
            "created_at": 0,
            "model": "model-test",
            "status": status,
            "incomplete_details": {"reason": reason} if reason else None,
            "output": [{**message, "content": [text]}],
            "usage": usage,
            "parallel_tool_calls": False,
            "tool_choice": "auto",
            "tools": [],
        }
        return httpx.Response(200, json=body)

    return handler


def anthropic_answer(stop_reason: str) -> Callable:
    def handler(request: httpx2.Request) -> httpx2.Response:
        body = {
            "id": "msg",
            "type": "message",
            "role": "assistant",
            "model": "model-test",
            "content": [{"type": "text", "text": '{"a":'}],
            "stop_reason": stop_reason,
            "stop_sequence": None,
            "usage": {"input_tokens": 3, "output_tokens": 50},
        }
        return httpx2.Response(200, json=body)

    return handler


def google_answer(finish: str) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        candidate = {"content": {"role": "model", "parts": [{"text": '{"a":'}]}}
        usage = {"promptTokenCount": 3, "candidatesTokenCount": 50, "totalTokenCount": 53}
        body = {"candidates": [{**candidate, "finishReason": finish}], "usageMetadata": usage}
        return httpx.Response(200, json=body)

    return handler


def bedrock_answer(stop_reason: str) -> dict:
    return {
        "output": {"message": {"role": "assistant", "content": [{"text": '{"a":'}]}},
        "stopReason": stop_reason,
        "usage": {"inputTokens": 3, "outputTokens": 50, "totalTokens": 53},
        "metrics": {"latencyMs": 1},
    }


@pytest.mark.parametrize(
    ("kind", "protocol", "raw", "expected"),
    [
        ("openai", "chat", "length", "length"),
        ("openai", "chat", "stop", "stop"),
        ("openai", "chat", "content_filter", "content_filter"),
        ("openai", "responses", ("incomplete", "max_output_tokens"), "length"),
        ("openai", "responses", ("incomplete", "content_filter"), "content_filter"),
        ("openai", "responses", ("completed", None), "stop"),
        ("anthropic", "chat", "max_tokens", "length"),
        ("anthropic", "chat", "end_turn", "stop"),
        ("anthropic", "chat", "refusal", "content_filter"),
        ("google", "chat", "MAX_TOKENS", "length"),
        ("google", "chat", "STOP", "stop"),
        ("google", "chat", "SAFETY", "content_filter"),
        ("bedrock", "chat", "max_tokens", "length"),
        ("bedrock", "chat", "end_turn", "stop"),
        ("bedrock", "chat", "guardrail_intervened", "content_filter"),
    ],
)
def test_every_backend_says_why_the_model_stopped(
    monkeypatch: pytest.MonkeyPatch, kind: str, protocol: str, raw: object, expected: str
) -> None:
    if kind == "openai" and protocol == "responses":
        assert isinstance(raw, tuple)
        openai_through(monkeypatch, responses_answer(*raw))
    elif kind == "openai":
        openai_through(monkeypatch, chat_answer(str(raw)))
    elif kind == "anthropic":
        anthropic_through(monkeypatch, anthropic_answer(str(raw)))
    elif kind == "google":
        google_through(monkeypatch, google_answer(str(raw)))
    else:
        bedrock_answering(monkeypatch, bedrock_answer(str(raw)))

    completion = complete(spec(kind, protocol=protocol), "system", "hi")
    assert completion.finish_reason == expected
    assert completion.truncated is (expected == "length")
    assert completion.text == '{"a":' and completion.usage.output_tokens == 50


@pytest.mark.parametrize(
    "reasoning",
    [
        {"redactedContent": b"opaque"},  # OpenAI's models on Bedrock (gpt-oss, gpt-6-luna)
        {"reasoningText": {"text": "Let me think.", "signature": "sig"}},  # Claude, Nova
    ],
)
def test_bedrock_answers_with_reasoning_come_through(
    monkeypatch: pytest.MonkeyPatch, reasoning: dict
) -> None:
    answer = bedrock_answer("end_turn")
    answer["output"]["message"]["content"] = [
        {"reasoningContent": reasoning},
        {"text": '{"a": 1}'},
    ]
    bedrock_answering(monkeypatch, answer)

    completion = complete(spec("bedrock"), "system", "hi")
    assert completion.text == '{"a": 1}'
    assert completion.finish_reason == "stop"


def test_only_unreadable_reasoning_is_dropped() -> None:
    text = {"text": "answer"}
    readable_reasoning = {"reasoningContent": {"reasoningText": {"text": "why"}}}
    response = {
        "output": {
            "message": {
                "content": [
                    {"reasoningContent": {"redactedContent": b"x"}},
                    {"reasoningContent": {"reasoningText": {"signature": "only"}}},
                    readable_reasoning,
                    text,
                ]
            }
        },
        "stopReason": "end_turn",
    }
    kept = backends.readable(response)["output"]["message"]["content"]
    assert kept == [readable_reasoning, text]
    assert response["output"]["message"]["content"][0] == {
        "reasoningContent": {"redactedContent": b"x"}
    }  # the caller's response is left as it was
    plain = {"output": {"message": {"content": [text]}}}
    assert backends.readable(plain) is plain


def test_a_model_without_a_client_leaves_the_reason_unknown() -> None:
    class Fake:  # a project test's stand-in for an llmfy model
        pass

    with backends.watch(Fake(), spec("openai")) as reply:  # type: ignore[arg-type]
        pass
    assert reply.finish_reason is None


def shared_bedrock(monkeypatch: pytest.MonkeyPatch, *reasons: str) -> object:
    """One Bedrock model (and SDK client) for every call, as a project caching it would."""
    from botocore.stub import Stubber

    model = backends._bedrock(spec("bedrock"))
    stub = Stubber(model.client)
    for reason in reasons:
        stub.add_response("converse", bedrock_answer(reason))
    stub.activate()
    monkeypatch.setattr(backends, "_bedrock", lambda model_spec: model)
    return model


def test_a_shared_client_is_watched_once_and_each_call_keeps_its_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = shared_bedrock(monkeypatch, "max_tokens", "end_turn", "end_turn")
    first = complete(spec("bedrock"), "", "hi")
    wrapped = model.client.converse  # type: ignore[attr-defined]
    second = complete(spec("bedrock"), "", "hi")
    third = complete(spec("bedrock"), "", "hi")
    assert [first.finish_reason, second.finish_reason, third.finish_reason] == [
        "length",
        "stop",
        "stop",
    ]
    assert model.client.converse is wrapped  # type: ignore[attr-defined]  # not stacked


# warnings.catch_warnings (how complete() hides llmfy's price-list warnings) isn't
# thread-safe, so concurrent calls can let one through.
@pytest.mark.filterwarnings("ignore::UserWarning")
def test_threads_sharing_a_client_each_get_their_own_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import json
    import threading

    first_sent, second_done = threading.Event(), threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        if json.loads(request.content)["messages"][-1]["content"] == "first":
            first_sent.set()
            second_done.wait(5)  # answered only after the second call has finished
            return chat_answer("length")(request)
        return chat_answer("stop")(request)

    model = backends._openai(spec("openai"))
    http = httpx.Client(transport=httpx.MockTransport(handler))
    model.client = model.client.with_options(http_client=http)
    monkeypatch.setattr(backends, "_openai", lambda model_spec: model)
    results: dict[str, Completion] = {}

    def call(user: str) -> None:
        results[user] = complete(spec("openai"), "", user)

    thread = threading.Thread(target=call, args=("first",))
    thread.start()
    assert first_sent.wait(5)
    call("second")
    second_done.set()
    thread.join(5)
    assert results["first"].finish_reason == "length"
    assert results["second"].finish_reason == "stop"


def test_an_answer_without_a_reason_is_not_called_truncated() -> None:
    assert backends.finish_reason(None) is None and backends.finish_reason("") is None
    assert backends.finish_reason("SOMETHING_NEW") == "something_new"
    unknown = Completion("text", backends.Usage(), 1)
    assert unknown.finish_reason is None and not unknown.truncated


# ── failures ─────────────────────────────────────────────────────────────────


def failure(call: Callable[[], object]) -> CallFailed:
    with pytest.raises(CallFailed) as failed:
        call()
    return failed.value


def test_an_endpoint_that_cannot_be_reached_is_retryable(monkeypatch: pytest.MonkeyPatch) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    def refused2(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("connection refused", request=request)

    openai_through(monkeypatch, refused)
    anthropic_through(monkeypatch, refused2)
    google_through(monkeypatch, refused)
    for kind in ("openai", "anthropic", "google"):
        failed = failure(lambda kind=kind: complete(spec(kind), "", "hi"))
        assert failed.retryable and failed.unreachable and not failed.rate_limited, kind
        assert failed.message.startswith("The provider could not be reached."), kind


def test_bedrock_never_connecting_is_retryable() -> None:
    from botocore.exceptions import ConnectTimeoutError, EndpointConnectionError

    def as_llmfy_passes_it_on(error: Exception) -> Exception:
        try:
            try:
                raise error
            except Exception as inner:
                raise llmfy.LLMfyException(str(inner), raw_error=inner) from inner
        except Exception as wrapped:  # noqa: BLE001
            return wrapped

    never = as_llmfy_passes_it_on(EndpointConnectionError(endpoint_url="https://bedrock.test"))
    assert unreachable(never) and retryable(never)
    assert "could not be reached" in public_message(never)
    slow = as_llmfy_passes_it_on(ConnectTimeoutError(endpoint_url="https://bedrock.test"))
    assert not unreachable(slow) and not retryable(slow)


@pytest.mark.parametrize(
    ("code", "status", "limited", "retry"),
    [
        ("ThrottlingException", 429, True, True),  # the throttle halves on it
        ("ServiceUnavailableException", 503, False, True),
        ("ValidationException", 400, False, False),
    ],
)
def test_bedrock_failures_say_how_to_retry(
    monkeypatch: pytest.MonkeyPatch, code: str, status: int, limited: bool, retry: bool
) -> None:
    bedrock_refusing(monkeypatch, code, status, "Too many requests, please wait.")
    failed = failure(lambda: complete(spec("bedrock"), "", "hi"))
    assert failed.rate_limited is limited and failed.retryable is retry
    assert not failed.unreachable and not failed.rejects_temperature


def test_bedrock_refusing_temperature_is_recognised(monkeypatch: pytest.MonkeyPatch) -> None:
    message = "The model returned the following errors: temperature is not supported."
    bedrock_refusing(monkeypatch, "ValidationException", 400, message)
    failed = failure(lambda: complete(spec("bedrock", temperature=0.2), "", "hi"))
    assert failed.rejects_temperature and not failed.retryable


def test_timeouts_and_dropped_answers_are_not_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectTimeout("timed out", request=request)

    def dropped(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadError("connection reset", request=request)

    anthropic_through(monkeypatch, slow)
    failed = failure(lambda: complete(spec("anthropic"), "", "hi"))
    assert not failed.retryable and not failed.unreachable
    openai_through(monkeypatch, dropped)  # the request was sent: it may have reached the model
    assert not failure(lambda: complete(spec("openai"), "", "hi")).unreachable


def test_rate_limits_say_how_long_to_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    def limited(request: httpx2.Request) -> httpx2.Response:
        error = {"type": "error", "error": {"type": "rate_limit_error", "message": "slow down"}}
        return httpx2.Response(429, headers={"retry-after": "7"}, json=error)

    def limited_ms(request: httpx.Request) -> httpx.Response:
        error = {"error": {"message": "Rate limit reached", "type": "requests"}}
        return httpx.Response(429, headers={"retry-after-ms": "1500"}, json=error)

    def gemini_limited(request: httpx.Request) -> httpx.Response:
        info = {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "17s"}
        error = {"code": 429, "message": "per minute", "status": "RESOURCE_EXHAUSTED"}
        return httpx.Response(429, json={"error": {**error, "details": [info]}})

    anthropic_through(monkeypatch, limited)
    openai_through(monkeypatch, limited_ms)
    google_through(monkeypatch, gemini_limited)
    for kind, seconds in (("anthropic", 7.0), ("openai", 1.5), ("google", 17.0)):
        failed = failure(lambda kind=kind: complete(spec(kind), "", "hi"))
        assert failed.rate_limited and failed.retryable, kind
        assert failed.retry_after == seconds, kind


def test_no_credit_is_not_a_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    def broke(request: httpx.Request) -> httpx.Response:
        error = {"message": "You exceeded your current quota", "code": "insufficient_quota"}
        return httpx.Response(429, json={"error": {**error, "type": "insufficient_quota"}})

    openai_through(monkeypatch, broke)
    failed = failure(lambda: complete(spec("openai"), "", "hi"))
    assert not failed.retryable and not failed.rate_limited


@pytest.mark.parametrize(
    "message",
    [
        "Unsupported parameter: 'temperature' is not supported with this model.",
        "Unsupported value: 'temperature' does not support 0.2 with this model. Only the"
        " default (1) value is supported.",
        "`temperature` is deprecated for this model.",
        "Unsupported parameter: temperature",
    ],
)
def test_a_refused_temperature_is_recognised(message: str) -> None:
    assert rejects_temperature(llmfy.InvalidRequestException(message, status_code=400))


@pytest.mark.parametrize(
    "message",
    [
        "temperature must be between 0 and 2",
        "Unsupported parameter: 'top_p' is not supported with this model.",
        "max_tokens is too large",
    ],
)
def test_other_refusals_are_not_about_temperature(message: str) -> None:
    assert not rejects_temperature(llmfy.InvalidRequestException(message, status_code=400))
    assert not rejects_temperature(llmfy.ServiceUnavailableException("temperature unsupported"))


def test_a_refused_temperature_is_flagged_only_when_one_was_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        error = {
            "message": "Unsupported parameter: 'temperature' is not supported with this model."
        }
        return httpx.Response(400, json={"error": {**error, "type": "invalid_request_error"}})

    openai_through(monkeypatch, refused)
    sent = failure(lambda: complete(spec("openai", temperature=0.2), "", "hi"))
    assert sent.rejects_temperature and not sent.retryable
    unset = failure(lambda: complete(spec("openai"), "", "hi"))
    assert not unset.rejects_temperature


@pytest.mark.parametrize(
    ("kind", "model", "sent"),
    [
        ("anthropic", "claude-test", {"thinking": {"type": "adaptive"}, "effort": "high"}),
        ("bedrock", "us.anthropic.claude-test", {"type": "adaptive", "effort": "high"}),
        ("bedrock", "amazon.nova-2-lite-v1:0", {"reasoning_effort": "high"}),
        ("bedrock", "meta.llama-test", {}),
        ("google", "gemini-3-test", {"level": "HIGH"}),
    ],
)
def test_each_provider_takes_the_effort_its_own_way(kind: str, model: str, sent: dict) -> None:
    thinking = backends.build_model(spec(kind, model=model, effort="high")).config.thinking
    if kind == "anthropic":
        assert thinking.enabled and thinking.type == "adaptive" and thinking.effort == "high"
    elif not sent:
        assert not thinking.enabled
    else:
        assert thinking.enabled and all(getattr(thinking, k) == v for k, v in sent.items())
    assert not backends.build_model(spec(kind, model=model)).config.thinking.enabled


@pytest.mark.parametrize("protocol", ["chat", "responses"])
def test_openai_sends_the_effort_through_either_api(
    monkeypatch: pytest.MonkeyPatch, protocol: str
) -> None:
    sent: list[dict] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(400, json={"error": {"message": "stop here", "type": "test"}})

    openai_through(monkeypatch, answer)
    failure(lambda: complete(spec("openai", protocol=protocol, effort="medium"), "", "hi"))
    failure(lambda: complete(spec("openai", protocol=protocol), "", "hi"))
    if protocol == "chat":
        assert sent[0]["reasoning_effort"] == "medium" and "reasoning_effort" not in sent[1]
    else:
        assert sent[0]["reasoning"]["effort"] == "medium" and "reasoning" not in sent[1]


RESPONSES_ONLY = (
    "Function tools with reasoning_effort are not supported for model-test in"
    " /v1/chat/completions. To use function tools, use /v1/responses or set"
    " reasoning_effort to 'none'."
)


def test_a_refusal_for_the_responses_api_is_recognised() -> None:
    assert needs_responses(llmfy.InvalidRequestException(RESPONSES_ONLY, status_code=400))
    refused = llmfy.InvalidRequestException("max_tokens is too large", status_code=400)
    assert not needs_responses(refused)
    assert not needs_responses(llmfy.ServiceUnavailableException(RESPONSES_ONLY))


def test_only_a_chat_completions_request_goes_on_to_the_responses_api(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        error = {"message": RESPONSES_ONLY, "type": "invalid_request_error"}
        return httpx.Response(400, json={"error": error})

    openai_through(monkeypatch, refused)
    chat = failure(lambda: complete(spec("openai"), "", "hi"))
    assert chat.needs_responses and not chat.retryable
    responses = failure(lambda: complete(spec("openai", protocol="responses"), "", "hi"))
    assert not responses.needs_responses


def test_retry_after_reads_dates_and_ignores_garbage() -> None:
    import email.utils
    import time

    def limited(headers: dict[str, str]) -> Exception:
        response = httpx.Response(429, headers=headers, request=httpx.Request("POST", "https://x"))
        return llmfy.RateLimitException("slow", raw_error={"response": response})

    later = email.utils.formatdate(time.time() + 30, usegmt=True)
    assert 25 < (retry_after(limited({"retry-after": later})) or 0) <= 30
    assert retry_after(limited({"retry-after": "soon"})) is None
    assert retry_after(limited({})) is None
    assert retry_after(limited({"retry-after": "-3"})) == 0.0
