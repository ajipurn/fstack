"""What a run does with answers and failures beyond the plain path: caller checks, schema
overrides and families, cut-off and empty answers, refused temperature, endpoints that
can't be reached, rate limits and the per-model throttle."""

import asyncio
import json
import threading
import time
from collections.abc import Callable

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.exceptions import Cancelled, ProviderError, Unprocessable
from app.db.session import transaction
from app.llm import outputs, throttle
from app.llm.output import check_ids
from app.services import pricing, runs
from tests.conftest import MODELS_DEV, FakeOpenAI, Summary, add_provider
from tests.test_runs import SUMMARY

VARS = {"text": "Q3 report…", "audience": "the board"}
REWRITE = {"text": "hi", "tone": "calm"}


@pytest.fixture()
def waits(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The backoffs a run asks for, without sleeping through them."""
    seen: list[float] = []

    def pause(seconds: float, stop: Callable[[], bool]) -> bool:
        seen.append(seconds)
        return stop()

    monkeypatch.setattr(runs, "_pause", pause)
    return seen


def summarize(**options) -> runs.RunResult:
    return runs.run_prompt("summarize", VARS, provider="OpenAI", model="gpt-test-mini", **options)


def rewrite(**options) -> runs.RunResult:
    return runs.run_prompt("rewrite", REWRITE, provider="OpenAI", model="gpt-test-mini", **options)


def calls(client: TestClient) -> list[dict]:
    """Recorded calls, oldest first."""
    return client.get("/api/usage/calls").json()[::-1]


def system_of(request: dict) -> str:
    return request["messages"][0]["content"]


# ── validate_output ──────────────────────────────────────────────────────────

POINTS = ["Revenue +12%", "Costs -3%"]


def covers_points(data: dict) -> None:
    check_ids(POINTS, data["key_points"], what="key point")


def test_validate_output_names_what_is_wrong_in_the_correction(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [json.dumps(SUMMARY), json.dumps({**SUMMARY, "key_points": POINTS})]
    result = summarize(validate_output=covers_points)
    assert result.data and result.data["key_points"] == POINTS and len(result.call_ids) == 2
    correction = system_of(fake_openai.requests[1])
    assert "key points that weren't asked for: Hiring paused" in correction
    first, second = calls(client)
    assert first["status"] == "error" and "Hiring paused" in first["error"]
    assert second["status"] == "ok"


def test_output_that_fails_validation_twice_is_never_a_success(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [json.dumps(SUMMARY), json.dumps(SUMMARY)]
    # The 422 keeps the wording clients matched before validate_output existed.
    with pytest.raises(Unprocessable, match="kept returning invalid JSON: .*Hiring paused"):
        summarize(validate_output=covers_points)
    assert [c["status"] for c in calls(client)] == ["error", "error"]


def test_validate_output_needs_a_schema(client: TestClient, fake_openai: FakeOpenAI) -> None:
    add_provider(client)
    with pytest.raises(Unprocessable, match="plain text"):
        rewrite(validate_output=covers_points)
    assert fake_openai.requests == []


def test_a_broken_check_still_leaves_the_billed_call_on_record(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [json.dumps(SUMMARY)]

    def broken(data: dict) -> None:
        raise KeyError("ids")

    with pytest.raises(KeyError):
        summarize(validate_output=broken)
    [call] = calls(client)
    assert call["status"] == "error" and call["error"] == "validate_output raised KeyError."


def test_a_reply_nested_too_deep_gets_the_correction(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    deep = '{"title": ' + "[" * 10_000 + "]" * 10_000 + "}"
    fake_openai.replies = [deep, json.dumps(SUMMARY)]
    assert summarize().data == SUMMARY  # no validate_output: nothing to blame but the answer
    first, second = calls(client)
    assert first["status"] == "error" and "recursion limit" in first["error"]
    assert "previous answer was rejected" in system_of(fake_openai.requests[1])


# ── output= and prompt families ──────────────────────────────────────────────


def test_a_replacement_prompt_answers_in_the_stages_schema(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [json.dumps(SUMMARY)]
    result = rewrite(output="summarize")
    assert result.prompt == "rewrite" and result.data == SUMMARY
    assert '"sentiment"' in system_of(fake_openai.requests[0])  # Summary's schema was sent


def test_an_unknown_output_is_refused(client: TestClient, fake_openai: FakeOpenAI) -> None:
    provider = add_provider(client)
    body = {"prompt_key": "rewrite", "variables": REWRITE, "provider_id": provider["id"]}
    response = client.post("/api/runs", json={**body, "model": "gpt-test-mini", "output": "nope"})
    assert response.status_code == 422 and "nope" in response.json()["detail"]
    assert fake_openai.requests == []


def test_a_prompt_family_shares_one_schema(
    client: TestClient, fake_openai: FakeOpenAI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(outputs, "FAMILIES", {"rewr": Summary}, raising=False)
    add_provider(client)
    fake_openai.replies = [json.dumps(SUMMARY)]
    assert rewrite().data == SUMMARY


# ── cut-off and empty answers ────────────────────────────────────────────────

CUT = '{"title": "Quarterly res'


def test_a_cut_off_answer_is_asked_again_at_a_larger_cap(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [CUT, json.dumps(SUMMARY)]
    fake_openai.finishes = ["length", "stop"]
    result = summarize(max_tokens=1000)
    assert result.data == SUMMARY
    assert [r["max_tokens"] for r in fake_openai.requests] == [1000, 2000]
    assert "previous answer was rejected" not in system_of(fake_openai.requests[1])
    first, second = calls(client)
    assert first["status"] == "error" and "cut off at max_tokens=1000" in first["error"]
    assert second["status"] == "ok"


def test_the_correction_is_still_there_after_a_cut_off_answer(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = [CUT, '{"title": 1}', json.dumps(SUMMARY)]
    fake_openai.finishes = ["length", "stop", "stop"]
    assert summarize(max_tokens=1000).data == SUMMARY
    assert "previous answer was rejected" in system_of(fake_openai.requests[2])
    assert [r["max_tokens"] for r in fake_openai.requests] == [1000, 2000, 2000]


def test_the_larger_cap_comes_from_the_run_or_the_models_limit(
    client: TestClient, database: str, fake_openai: FakeOpenAI
) -> None:
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)  # gpt-test-mini: 128000 output tokens
    add_provider(client)
    for options, sent in (
        ({"max_tokens": 100_000}, [100_000, 128000]),  # twice the cap, at most the limit
        ({"max_tokens": 1000, "truncation_max_tokens": 5000}, [1000, 5000]),
        ({"truncation_max_tokens": 8000}, [None, 8000]),  # after the model's default cap
    ):
        fake_openai.requests.clear()
        fake_openai.replies = [CUT, json.dumps(SUMMARY)]
        fake_openai.finishes = ["length", "stop"]
        assert summarize(**options).data == SUMMARY
        assert [r.get("max_tokens") for r in fake_openai.requests] == sent, options


def test_an_answer_cut_off_twice_fails(client: TestClient, fake_openai: FakeOpenAI) -> None:
    add_provider(client)
    fake_openai.replies = [CUT, CUT]
    fake_openai.finishes = ["length", "length"]
    with pytest.raises(Unprocessable, match="cut off at max_tokens=2000"):
        summarize(max_tokens=1000)
    assert [c["status"] for c in calls(client)] == ["error", "error"]


def test_a_cut_off_answer_with_no_larger_cap_fails_at_once(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)  # no catalog: the model's output limit is unknown
    fake_openai.replies = [CUT]
    fake_openai.finishes = ["length"]
    with pytest.raises(Unprocessable, match="the model's default output cap. Set truncation_"):
        summarize()
    assert len(fake_openai.requests) == 1
    fake_openai.replies = [CUT]
    fake_openai.finishes = ["length"]
    with pytest.raises(Unprocessable, match="Raise max_tokens or truncation_max_tokens"):
        summarize(max_tokens=1000, truncation_max_tokens=1000)  # nothing larger chosen
    assert len(fake_openai.requests) == 2


def test_an_unset_or_full_cap_is_not_asked_again(
    client: TestClient, database: str, fake_openai: FakeOpenAI
) -> None:
    # Left unset, the cap is the provider's default: for OpenAI and Gemini that is already
    # all the model can write, so another request at its models.dev limit would be billed
    # for nothing. At the limit itself there's nothing larger either.
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)  # gpt-test-mini: 128000 output tokens
    add_provider(client)
    for options, said in (
        ({}, "cut off at the model's default output cap"),
        ({"max_tokens": 128000}, "the model's output limit \\(max_tokens=128000\\). Ask for"),
    ):
        fake_openai.requests.clear()
        fake_openai.replies = [CUT]
        fake_openai.finishes = ["length"]
        with pytest.raises(Unprocessable, match=said):
            summarize(**options)
        assert len(fake_openai.requests) == 1, options


def test_cut_off_plain_text_is_not_a_success(client: TestClient, fake_openai: FakeOpenAI) -> None:
    add_provider(client)
    fake_openai.replies = ["Dear team, the quarter", "Dear team, the quarter went well."]
    fake_openai.finishes = ["length", "stop"]
    result = rewrite(max_tokens=10)
    assert result.text == "Dear team, the quarter went well."
    assert [c["status"] for c in calls(client)] == ["error", "ok"]


def test_only_the_finish_reason_says_an_answer_was_cut_off(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.usage = {"prompt_tokens": 10, "completion_tokens": 300, "total_tokens": 310}
    fake_openai.replies = [json.dumps(SUMMARY)]
    result = summarize(max_tokens=300)  # every allowed token used, but it finished
    assert result.data == SUMMARY and len(result.call_ids) == 1


def test_an_empty_answer_is_asked_again_once(client: TestClient, fake_openai: FakeOpenAI) -> None:
    add_provider(client)
    fake_openai.replies = ["", json.dumps(SUMMARY)]
    assert summarize(max_tokens=500).data == SUMMARY
    assert [r["max_tokens"] for r in fake_openai.requests] == [500, 500]
    assert "previous answer was rejected" not in system_of(fake_openai.requests[1])
    fake_openai.replies = ["  ", ""]
    with pytest.raises(ProviderError, match="empty answer"):
        summarize()
    assert [c["status"] for c in calls(client)] == ["error", "ok", "error", "error"]


def test_a_filtered_answer_fails_without_another_try(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client)
    fake_openai.replies = ["Dear team, the"]
    fake_openai.finishes = ["content_filter"]
    with pytest.raises(ProviderError, match="content filter"):
        rewrite()
    assert len(fake_openai.requests) == 1 and calls(client)[0]["status"] == "error"


# ── temperature ──────────────────────────────────────────────────────────────


def refuses_temperature() -> httpx.Response:
    message = (
        "Unsupported value: 'temperature' does not support 0.2 with this model."
        " Only the default (1) value is supported."
    )
    error = {"message": message, "type": "invalid_request_error", "param": "temperature"}
    return httpx.Response(400, json={"error": error})


def test_a_model_that_refuses_temperature_goes_without_it(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client, models=["gpt-test-mini", "gpt-test-large"])
    fake_openai.failures = [refuses_temperature()]
    result = rewrite(temperature=0.2, retries=0)  # not a retry: it never ran
    assert result.text == "OK" and len(result.call_ids) == 2
    assert [r.get("temperature") for r in fake_openai.requests] == [0.2, None]

    again = rewrite(temperature=0.2)  # remembered for this provider's model
    assert len(again.call_ids) == 1 and "temperature" not in fake_openai.requests[2]
    runs.run_prompt("rewrite", REWRITE, provider="OpenAI", model="gpt-test-large", temperature=0.2)
    assert fake_openai.requests[3]["temperature"] == 0.2  # another model still gets it
    assert [c["status"] for c in calls(client)] == ["error", "ok", "ok", "ok"]


# ── the Responses API ────────────────────────────────────────────────────────


def needs_responses_api() -> httpx.Response:
    message = (
        "Function tools with reasoning_effort are not supported for gpt-test-mini in"
        " /v1/chat/completions. To use function tools, use /v1/responses or set"
        " reasoning_effort to 'none'."
    )
    error = {"message": message, "type": "invalid_request_error", "param": "reasoning_effort"}
    return httpx.Response(400, json={"error": error})


def test_a_model_that_chat_completions_refuses_goes_through_the_responses_api(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    add_provider(client, models=["gpt-test-mini", "gpt-test-large"])
    fake_openai.failures = [needs_responses_api()]
    result = rewrite(retries=0)  # not a retry: it never ran
    assert result.text == "OK" and len(result.call_ids) == 2
    assert fake_openai.paths == ["/v1/chat/completions", "/v1/responses"]

    rewrite()  # remembered for this provider's model
    runs.run_prompt("rewrite", REWRITE, provider="OpenAI", model="gpt-test-large")
    assert fake_openai.paths[2:] == ["/v1/responses", "/v1/chat/completions"]  # another model
    assert [c["status"] for c in calls(client)] == ["error", "ok", "ok", "ok"]


# ── endpoints that can't be reached ──────────────────────────────────────────


def test_an_unreachable_endpoint_is_retried_with_a_longer_backoff(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    add_provider(client)
    fake_openai.failures = [httpx.ConnectError("connection refused")]
    result = rewrite()
    assert result.text == "OK" and len(result.call_ids) == 2
    assert len(waits) == 1 and 5 * 0.75 <= waits[0] <= 5 * 1.25
    assert "could not be reached" in calls(client)[0]["error"]

    fake_openai.failures = [httpx.ConnectError("connection refused")] * 3
    with pytest.raises(ProviderError, match="could not be reached"):
        rewrite(retries=2)
    assert len(waits) == 3 and 10 * 0.75 <= waits[2] <= 10 * 1.25


# ── rate limits and the throttle ─────────────────────────────────────────────


def rate_limited(**headers: str) -> httpx.Response:
    error = {"error": {"message": "Rate limit reached", "type": "requests"}}
    return httpx.Response(429, headers=headers, json=error)


def test_a_rate_limit_waits_longer_at_each_step(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    add_provider(client)
    fake_openai.failures = [429] * 5
    assert len(rewrite(retries=5).call_ids) == 6
    for wait, planned in zip(waits, runs.RATE_LIMIT_BACKOFF_SECONDS, strict=True):
        assert planned * 0.75 <= wait <= planned * 1.25


def test_retries_bound_rate_limits_too(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    add_provider(client)
    fake_openai.failures = [429, 429]
    with pytest.raises(ProviderError, match="rate-limited"):
        rewrite(retries=1)
    assert len(fake_openai.requests) == 2 and len(waits) == 1
    fake_openai.failures = [429]
    with pytest.raises(ProviderError, match="rate-limited"):
        rewrite(retries=0)
    assert len(fake_openai.requests) == 3 and len(waits) == 1


def test_retry_after_is_honoured(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    add_provider(client)
    fake_openai.failures = [rate_limited(**{"retry-after-ms": "1500"})]
    assert rewrite().text == "OK"
    assert 1.5 <= waits[0] <= 1.5 * 1.1  # never sooner than asked

    fake_openai.failures = [rate_limited(**{"retry-after": "119"})]
    assert rewrite().text == "OK"
    assert 119 <= waits[1] <= runs.MAX_RETRY_AFTER_SECONDS  # jitter never goes past the cap

    fake_openai.failures = [rate_limited(**{"retry-after": "3600"})]  # a daily limit
    with pytest.raises(ProviderError, match="rate-limited"):
        rewrite()
    assert len(fake_openai.requests) == 5 and len(waits) == 2


def answer(content: str, finish: str) -> httpx.Response:
    message = {"role": "assistant", "content": content}
    choice = {"index": 0, "finish_reason": finish, "message": message}
    usage = {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20}
    body = {"id": "c", "object": "chat.completion", "created": 0, "model": "gpt-test-mini"}
    return httpx.Response(200, json={**body, "choices": [choice], "usage": usage})


def test_a_runs_waits_together_stay_within_its_budget(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    add_provider(client)
    # Two waits of about 100 s would pass MAX_WAIT_SECONDS: the run gives up instead.
    fake_openai.failures = [rate_limited(**{"retry-after": "100"})] * 2
    with pytest.raises(ProviderError, match="rate-limited"):
        rewrite(retries=5)
    assert len(fake_openai.requests) == 2 and len(waits) == 1
    assert sum(waits) <= runs.MAX_WAIT_SECONDS


def test_the_wait_budget_spans_every_request_of_a_run(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float], monkeypatch
) -> None:
    monkeypatch.setattr(runs, "MAX_WAIT_SECONDS", 8.0)
    add_provider(client)
    five = rate_limited(**{"retry-after": "5"})
    # A rate limit, a cut-off answer, then a rate limit on its larger retry: the second
    # wait of about 5 s no longer fits in what the first left.
    fake_openai.failures = [five, answer(CUT, "length"), five]
    with pytest.raises(ProviderError, match="rate-limited"):
        summarize(max_tokens=1000)
    assert len(fake_openai.requests) == 3 and len(waits) == 1


def test_a_rate_limit_halves_the_models_allowance(
    client: TestClient, fake_openai: FakeOpenAI, waits: list[float]
) -> None:
    provider = add_provider(client)
    fake_openai.failures = [429]
    rewrite()
    slots = throttle.for_model(provider["id"], "gpt-test-mini", 32)
    # One request in flight when it was limited: down to 1; the retry's success: back to 2.
    assert slots.allowed == 2.0 and slots.in_flight == 0


def test_runs_wait_for_a_slot_and_can_be_stopped_while_waiting(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    provider = add_provider(client)
    slots = throttle.for_model(provider["id"], "gpt-test-mini", 32)
    slots.allowed = 1.0
    slots.acquire(lambda: False)  # another run holds the only slot
    started = time.monotonic()
    with pytest.raises(Cancelled):
        rewrite(stop=lambda: time.monotonic() - started > 0.3)
    assert fake_openai.requests == [] and slots.in_flight == 1
    slots.release("failed")


def test_a_request_cut_short_gives_its_slot_back(
    client: TestClient, fake_openai: FakeOpenAI, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = add_provider(client)

    def interrupted(*args: object, **kwargs: object) -> None:
        raise KeyboardInterrupt  # Ctrl-C, or a worker shutting down mid-request

    monkeypatch.setattr(runs, "complete", interrupted)
    with pytest.raises(KeyboardInterrupt):
        rewrite()
    slots = throttle.for_model(provider["id"], "gpt-test-mini", 32)
    assert slots.in_flight == 0 and slots.allowed == 32.0


# warnings.catch_warnings (how complete() hides llmfy's price-list warnings) isn't
# thread-safe, so concurrent calls can let one through.
@pytest.mark.filterwarnings("ignore::UserWarning")
def test_concurrent_runs_share_the_models_allowance(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    provider = add_provider(client)
    slots = throttle.for_model(provider["id"], "gpt-test-mini", 32)
    slots.allowed = 2.0
    slots.ceiling = 2  # successes can't grow it past what the test checks
    answering = 0
    peak = 0
    lock = threading.Lock()
    answer = fake_openai.handler

    def slow(request: httpx.Request) -> httpx.Response:
        nonlocal answering, peak
        with lock:
            answering += 1
            peak = max(peak, answering)
        time.sleep(0.05)
        with lock:
            answering -= 1
        return answer(request)

    fake_openai.handler = slow  # type: ignore[method-assign]

    async def many() -> list[runs.RunResult]:
        return await asyncio.gather(*(asyncio.to_thread(rewrite) for _ in range(6)))

    results = asyncio.run(many())
    assert [r.text for r in results] == ["OK"] * 6
    assert peak <= 2 and slots.in_flight == 0


def test_the_ceiling_is_a_setting(
    client: TestClient, fake_openai: FakeOpenAI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("APP_LLM_MAX_IN_FLIGHT", "5")
    get_settings.cache_clear()
    provider = add_provider(client)
    rewrite()
    assert throttle.for_model(provider["id"], "gpt-test-mini", 32).ceiling == 5
