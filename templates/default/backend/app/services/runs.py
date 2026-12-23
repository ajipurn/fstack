"""Running a prompt: the one entry point application code uses to call a model.

    result = runs.run_prompt(
        "summarize", {"text": body}, provider="OpenAI", model="gpt-5.4-mini", user_id=customer_id
    )

Every run names its prompt, provider (id or name) and model. Temperature and max
output tokens are optional: left out, the provider's own default for that model
applies. Anthropic requires max_tokens, so it gets the model's output limit from
the models.dev catalog. A model that refuses `temperature` is asked once more without
it, and that provider's model goes without it for the rest of the process.

A prompt listed in app/llm/outputs.py (or in one of its FAMILIES, or named by `output=`)
answers with JSON: the reply is checked against its schema, then by the caller's
`validate_output`, and one correction round-trip names what was wrong. An answer the
provider says it cut off at max_tokens, an empty one or a filtered one is a failed
attempt and never returned as a success. A cut-off or empty one is asked once more (at
`truncation_max_tokens` when cut off) without spending the correction; a filtered one
fails.

Failures the provider never processed are retried up to `retries` times, each kind on its
own schedule: overload quickly, a rate limit and an endpoint that couldn't be reached at
all more slowly; a Retry-After the provider sends wins. A run's waits add up to
MAX_WAIT_SECONDS at most. Timeouts are never retried, since the request may have run.
Requests to one provider model share a process-wide allowance (app/llm/throttle.py) that
halves on a rate limit and grows back on success. `stop` ends a run early: no new request
or retry starts once it returns True, also while it waits for a slot (one already sent
still finishes — it may be billed).

Config is resolved in a short transaction, the provider is called outside any
transaction, and every attempt — success or failure — lands in llm_calls with
tokens, cost, latency and the exact prompt version. When a later attempt succeeds,
the run's failed ones are marked `retry_succeeded`.
"""

import random
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

from pydantic import BaseModel

from app.core.config import get_settings
from app.core.exceptions import Cancelled, Conflict, NotFound, ProviderError, Unprocessable
from app.db.session import Connection, transaction
from app.llm import output as structured
from app.llm import outputs, throttle
from app.llm.backends import FILTERED, ModelSpec, Usage, default_catalog
from app.llm.client import CallFailed, Completion, complete
from app.llm.templates import as_text, missing, placeholders, render
from app.schemas.models import Effort, RunPrompt
from app.services import calls, pricing, providers

# Used only when Anthropic is asked for a model the catalog has no output limit for.
ANTHROPIC_MAX_TOKENS = 4096
# Wait before retry n (±25% jitter so parallel runs don't retry in lockstep). A run takes
# as many steps of its failure's schedule as `retries` allows (at most 5).
BACKOFF_SECONDS = (1.0, 2.0, 4.0, 8.0, 16.0)
# A rate limit is usually counted per minute: longer waits, so the minute can turn.
RATE_LIMIT_BACKOFF_SECONDS = (5.0, 10.0, 20.0, 40.0, 60.0)
# No connection at all (DNS, refused): the request never left, so waiting costs nothing
# and gives a restart or a network blip time to pass.
UNREACHABLE_BACKOFF_SECONDS = (5.0, 10.0, 20.0, 30.0, 30.0)
# A Retry-After longer than this won't lift within a run (a daily quota): give up instead.
MAX_RETRY_AFTER_SECONDS = 120.0
# All of one run's waits together, at most: past it the run fails instead of keeping its
# caller waiting (the dashboard's proxy gives up on a request after 300 s).
MAX_WAIT_SECONDS = 180.0

Stop = Callable[[], bool]
# Checks parsed output against what the caller sent (every id answered, quotes found word
# for word). Raising structured.OutputInvalid naming the items at fault uses the same
# correction round-trip as a schema error; see structured.check_ids / check_quotes.
ValidateOutput = Callable[[dict[str, Any]], None]

# (provider id, model) that refused `temperature`: later requests leave it out from the start.
NO_TEMPERATURE: set[tuple[str, str]] = set()
# (provider id, model) that Chat Completions refused for the Responses API (an OpenAI model
# offered tools while it reasons): later requests go through the Responses API from the start.
RESPONSES_API: set[tuple[str, str]] = set()


def never() -> bool:
    return False


def output_for(key: str) -> type[BaseModel] | None:
    """The schema a prompt's reply must match: its own entry in outputs.OUTPUTS (or a
    module's, structured.registered()), else the longest prefix in outputs.FAMILIES
    (optional) it starts with, else None (plain text)."""
    own = structured.registered()
    if key in own:
        return own[key]
    families: dict[str, type[BaseModel]] = getattr(outputs, "FAMILIES", {})
    prefixes = [prefix for prefix in families if prefix and key.startswith(prefix)]
    return families[max(prefixes, key=len)] if prefixes else None


@dataclass
class Plan:
    prompt_key: str
    output: type[BaseModel] | None
    provider: dict[str, Any]
    model_spec: ModelSpec
    version: dict[str, Any]
    rates: pricing.Rates | None


@dataclass
class RunResult:
    prompt: str
    text: str
    data: dict[str, Any] | None
    usage: Usage
    cost_usd: float | None
    latency_ms: int
    model: str
    provider: str
    prompt_version: int
    prompt_digest: str
    call_ids: list[str] = field(default_factory=list)

    def public(self) -> dict[str, Any]:
        return {
            "prompt": self.prompt,
            "text": self.text,
            "data": self.data,
            "usage": self.usage.tokens(),
            "cost_usd": self.cost_usd,
            "latency_ms": self.latency_ms,
            "model": self.model,
            "provider": self.provider,
            "prompt_version": self.prompt_version,
            "prompt_digest": self.prompt_digest,
            "call_ids": self.call_ids,
            "attempts": len(self.call_ids),
        }


class InvalidAnswer(Unprocessable):
    """The model answered, and its answer didn't fit the prompt's schema after the correction
    round-trip either: the prompt's or the model's doing, not a failure to reach it. It has
    the last answer, and what the run cost."""

    def __init__(self, detail: str, *, text: str, cost_usd: float | None, latency_ms: int) -> None:
        super().__init__(detail)
        self.text = text
        self.cost_usd = cost_usd
        self.latency_ms = latency_ms


def _stored_version(db: Connection, run: RunPrompt) -> dict[str, Any]:
    """The prompt version the run names, else its prompt's active one."""
    if run.prompt_version_id:
        version = db.execute(
            "SELECT * FROM master_prompt_versions WHERE id=? AND prompt_key=?",
            (run.prompt_version_id, run.prompt_key),
        ).fetchone()
        if not version:
            raise NotFound("That prompt version doesn't exist.")
        return dict(version)
    if not db.execute("SELECT 1 FROM master_prompts WHERE `key`=?", (run.prompt_key,)).fetchone():
        raise NotFound(f"Prompt '{run.prompt_key}' not found.")
    version = db.execute(
        "SELECT v.* FROM master_prompts p"
        " JOIN master_prompt_versions v ON v.id = p.active_version_id WHERE p.`key`=?",
        (run.prompt_key,),
    ).fetchone()
    if not version:
        raise Unprocessable(f"Prompt '{run.prompt_key}' has no active version. Publish one.")
    return dict(version)


def resolve(db: Connection, run: RunPrompt, version: dict[str, Any] | None = None) -> Plan:
    """What `run` runs on. `version` is a prompt version's row as the caller kept it, for a run
    on the text a draft had then: a draft changes under its id, and can be discarded."""
    provider = providers.find_row(db, run.provider_id)
    if not provider["enabled"]:
        raise Conflict(f"Provider '{provider['name']}' is disabled.")
    output = output_for(run.output or run.prompt_key)
    if run.output and output is None:
        raise Unprocessable(f"No output schema is listed for '{run.output}'.")
    if version is None:
        version = _stored_version(db, run)
    catalog_id = provider["catalog_id"] or default_catalog(provider["kind"], provider["base_url"])
    rates = pricing.find_rates(db, catalog_id, run.model)
    max_tokens = run.max_tokens
    if max_tokens is None and provider["kind"] == "anthropic":
        max_tokens = (rates.output_limit if rates else None) or ANTHROPIC_MAX_TOKENS
    return Plan(
        prompt_key=run.prompt_key,
        output=output,
        provider=provider,
        model_spec=providers.spec_for(
            provider,
            run.model,
            temperature=run.temperature,
            max_tokens=max_tokens,
            effort=run.reasoning_effort,
        ),
        version=version,
        rates=rates,
    )


def run_prompt(
    prompt_key: str,
    variables: dict[str, Any] | None = None,
    *,
    provider: str,
    model: str,
    output: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    reasoning_effort: Effort | None = None,
    truncation_max_tokens: int | None = None,
    prompt_version_id: str | None = None,
    retries: int = 2,
    database_url: str | None = None,
    source: str = "api",
    user_id: str | None = None,
    job_id: str | None = None,
    stop: Stop = never,
    validate_output: ValidateOutput | None = None,
) -> RunResult:
    """`provider` is a provider id or its name as shown in Configure → Providers.
    `output` parses the reply with another prompt's schema (a replacement prompt for a
    stage). `validate_output(data)` checks the parsed reply further; raising
    structured.OutputInvalid sends the one correction round-trip."""
    body = RunPrompt(
        prompt_key=prompt_key,
        variables=variables or {},
        provider_id=provider,
        model=model,
        output=output,
        temperature=temperature,
        max_tokens=max_tokens,
        reasoning_effort=reasoning_effort,
        truncation_max_tokens=truncation_max_tokens,
        prompt_version_id=prompt_version_id,
        retries=retries,
    )
    return run(
        body,
        database_url=database_url,
        source=source,
        user_id=user_id,
        job_id=job_id,
        stop=stop,
        validate_output=validate_output,
    )


def run(
    body: RunPrompt,
    *,
    database_url: str | None = None,
    source: str = "api",
    user_id: str | None = None,
    job_id: str | None = None,
    stop: Stop = never,
    validate_output: ValidateOutput | None = None,
    version: dict[str, Any] | None = None,
) -> RunResult:
    """`run_prompt` on a request body. `version` (id, version, digest, system, user_template)
    runs the text the caller kept, whatever that prompt version says now."""
    with transaction(database_url) as db:
        plan = resolve(db, body, version)
    if validate_output is not None and plan.output is None:
        raise Unprocessable(
            f"Prompt '{plan.prompt_key}' answers in plain text: validate_output needs a schema."
        )

    version = plan.version
    required = placeholders(version["system"], version["user_template"])
    absent = missing(required, body.variables)
    if absent:
        raise Unprocessable(f"Missing variables: {', '.join(absent)}.")
    text_values = {name: as_text(body.variables[name]) for name in required}
    system = version["system"]
    if plan.output:
        system += structured.schema_instructions(plan.output)
    user = render(version["user_template"], text_values)

    record = Recorder(
        provider=plan.provider,
        model=plan.model_spec.model,
        prompt_key=plan.prompt_key,
        version=plan.version,
        rates=plan.rates,
        database_url=database_url,
        source=source,
        user_id=user_id,
        job_id=job_id,
    )
    patience = Patience(MAX_WAIT_SECONDS)
    limit = plan.rates.output_limit if plan.rates else None
    # Invalid output gets one correction round-trip. An answer cut off at max_tokens, or an
    # empty one, gets one more request of its own, so the correction is still there for
    # the answer that follows.
    corrections = 1 if plan.output else 0
    redo = 1
    spec = plan.model_spec
    total = Usage()
    cost: float | None = 0.0
    latency = 0
    feedback = ""
    while True:
        prompt_system = system + (structured.correction(feedback) if feedback else "")
        request = {"system": prompt_system, "user": user}
        completion, spec = _complete(
            plan, spec, prompt_system, user, text_values, request, record, body, stop, patience
        )
        total += completion.usage
        latency += completion.latency_ms
        call_cost = pricing.cost_usd(plan.rates, completion.usage)
        cost = None if cost is None or call_cost is None else cost + call_cost

        if problem := _unusable(completion, spec, limit):
            record(
                completion.usage, completion.latency_ms, "error", problem, request, completion.text
            )
            again = (
                _ask_again(completion, spec, body.truncation_max_tokens, limit) if redo else None
            )
            if again is None:
                if completion.truncated:
                    raise Unprocessable(f"{problem} {_cut_off_advice(spec, limit)}")
                raise ProviderError(problem)
            redo -= 1
            spec = again
            continue

        data = None
        error = None
        if plan.output:
            try:
                data = structured.parse(plan.output, completion.text)
                if validate_output is not None:
                    _check(validate_output, data, completion, request, record)
            except structured.OutputInvalid as invalid:
                feedback = invalid.feedback
                error = f"Invalid output: {invalid.feedback}"[:1000]
        record(
            completion.usage,
            completion.latency_ms,
            "error" if error else "ok",
            error,
            request,
            completion.text,
        )
        if error is None:
            return RunResult(
                prompt=plan.prompt_key,
                text=completion.text,
                data=data,
                usage=total,
                cost_usd=cost,
                latency_ms=latency,
                model=plan.model_spec.model,
                provider=plan.provider["name"],
                prompt_version=version["version"],
                prompt_digest=version["digest"],
                call_ids=record.call_ids,
            )
        if not corrections:
            raise InvalidAnswer(
                f"The model kept returning invalid JSON: {feedback}",
                text=completion.text,
                cost_usd=cost,
                latency_ms=latency,
            )
        corrections -= 1


def _check(
    validate_output: ValidateOutput,
    data: dict[str, Any],
    completion: Completion,
    request: dict[str, str],
    record: "Recorder",
) -> None:
    """The caller's check. OutputInvalid is the answer's fault and goes on to the correction;
    anything else is the check's own failure: the billed answer is put on record first."""
    try:
        validate_output(data)
    except structured.OutputInvalid:
        raise
    except Exception as exc:
        failed = f"validate_output raised {type(exc).__name__}."
        record(completion.usage, completion.latency_ms, "error", failed, request, completion.text)
        raise


def _at_limit(spec: ModelSpec, limit: int | None) -> bool:
    """max_tokens is already all the model can write (its models.dev output limit)."""
    return spec.max_tokens is not None and limit is not None and spec.max_tokens >= limit


def _unusable(completion: Completion, spec: ModelSpec, limit: int | None) -> str | None:
    """Why this answer can't be used, or None. The signal is the provider's own finish
    reason, never a token count: max_tokens is often unset (the model's default)."""
    if completion.truncated:
        if spec.max_tokens is None:
            return "The answer was cut off at the model's default output cap."
        if _at_limit(spec, limit):
            cap = f"the model's output limit (max_tokens={spec.max_tokens})"
        else:
            cap = f"max_tokens={spec.max_tokens}"
        return f"The answer was cut off at {cap}."
    if completion.finish_reason == FILTERED:
        return "The provider withheld the answer (content filter)."
    if not completion.text:
        return "The model returned an empty answer."
    return None


def _cut_off_advice(spec: ModelSpec, limit: int | None) -> str:
    """What the caller can do about an answer that stayed cut off."""
    if _at_limit(spec, limit):
        return "Ask for a shorter answer, or split the input."
    if spec.max_tokens is None:
        return "Set truncation_max_tokens if the model can write more, or ask for less."
    return "Raise max_tokens or truncation_max_tokens."


def _ask_again(
    completion: Completion, spec: ModelSpec, chosen: int | None, limit: int | None
) -> ModelSpec | None:
    """The spec to send once more after an unusable answer; None when that can't help."""
    if completion.finish_reason == FILTERED:
        return None
    if not completion.truncated:
        return spec  # empty: the same request once more
    cap = _larger_cap(spec.max_tokens, chosen, limit)
    return replace(spec, max_tokens=cap) if cap else None


def _larger_cap(current: int | None, chosen: int | None, limit: int | None) -> int | None:
    """The cap to ask again at after a cut-off answer: `truncation_max_tokens` if chosen,
    else twice the cap, at most the model's output limit. None when there's nothing larger
    to ask for. An unset cap is the provider's default, usually all the model can write
    already (OpenAI, Gemini, Bedrock), so only a chosen cap is tried after it."""
    if chosen is not None:
        cap = chosen
    elif current is not None:
        cap = current * 2 if limit is None else min(current * 2, limit)
    else:
        return None
    return cap if current is None or cap > current else None


def _complete(
    plan: Plan,
    spec: ModelSpec,
    system: str,
    user: str,
    values: dict[str, str],
    request: dict[str, str],
    record: "Recorder",
    body: RunPrompt,
    stop: Stop,
    patience: "Patience",
) -> tuple[Completion, ModelSpec]:
    return call_with_retries(
        plan.provider["id"],
        spec,
        lambda current: complete(current, system, user, values),
        request=request,
        record=record,
        retries=body.retries,
        stop=stop,
        patience=patience,
    )


def call_with_retries[T](
    provider_id: str,
    spec: ModelSpec,
    send: Callable[[ModelSpec], T],
    *,
    request: dict[str, Any],
    record: "Recorder",
    retries: int,
    stop: Stop,
    patience: "Patience",
) -> tuple[T, ModelSpec]:
    """`send(spec)`'s answer from the provider, and the spec that got it. Each failed
    attempt is recorded (`record`); the caller records the answer.

    Each request first takes a slot from the model's throttle, so a run held back by a
    rate limit queues instead of sending into it. Failures the provider never processed
    are retried up to `retries` times, as long as the run's `patience` covers the wait. A
    model that refuses `temperature` refused before generating anything: it is asked again
    at once without it, and goes without it from then on. So is an OpenAI model that Chat
    Completions refuses for the Responses API: it is asked again there, and stays there."""
    model = (provider_id, spec.model)
    slots = throttle.for_model(*model, get_settings().llm_max_in_flight)
    attempt = 0
    while True:
        if spec.temperature is not None and model in NO_TEMPERATURE:
            spec = replace(spec, temperature=None)
        if spec.protocol == "chat" and model in RESPONSES_API:
            spec = replace(spec, protocol="responses")
        if stop() or slots.acquire(stop):
            raise Cancelled("Run stopped.")
        try:
            completion = send(spec)
        except CallFailed as failure:
            slots.release("limited" if failure.rate_limited else "failed")
            record(failure.usage, failure.latency_ms, "error", failure.message, request)
            if failure.rejects_temperature:
                NO_TEMPERATURE.add(model)
                continue
            if failure.needs_responses:
                RESPONSES_API.add(model)
                continue
            wait = _wait(failure, attempt, retries)
            if wait is None or not patience.take(wait):
                raise ProviderError(failure.message) from None
        except BaseException:
            slots.release("failed")
            raise
        else:
            slots.release("ok")
            return completion, spec
        if _pause(wait, stop):
            raise Cancelled("Run stopped.")
        attempt += 1


def _wait(failure: CallFailed, attempt: int, retries: int) -> float | None:
    """Seconds to wait before sending again after this failure; None = give up."""
    if not failure.retryable:
        return None
    if failure.rate_limited:
        waits = RATE_LIMIT_BACKOFF_SECONDS
    elif failure.unreachable:
        waits = UNREACHABLE_BACKOFF_SECONDS
    else:
        waits = BACKOFF_SECONDS
    if attempt >= min(retries, len(waits)):
        return None
    if failure.retry_after is not None:
        if failure.retry_after > MAX_RETRY_AFTER_SECONDS:
            return None
        # Never sooner than asked, and never longer than a Retry-After we'd accept.
        return min(failure.retry_after * random.uniform(1.0, 1.1), MAX_RETRY_AFTER_SECONDS)
    return waits[attempt] * random.uniform(0.75, 1.25)


class Patience:
    """What is left of a run's MAX_WAIT_SECONDS: every backoff of the run draws on it."""

    def __init__(self, seconds: float) -> None:
        self.left = seconds

    def take(self, seconds: float) -> bool:
        """Draw `seconds`; False (and nothing drawn) when that's more than is left."""
        if seconds > self.left:
            return False
        self.left -= seconds
        return True


def _pause(seconds: float, stop: Stop) -> bool:
    """Sleep, waking early to stop. True = stopped."""
    deadline = time.monotonic() + seconds
    while (left := deadline - time.monotonic()) > 0:
        if stop():
            return True
        time.sleep(min(0.25, left))
    return stop()


class Recorder:
    """Writes one llm_calls row per attempt, each in its own short transaction. `prompt_key`
    names what asked (a prompt's key, or a reserved one starting with ":" such as
    ":playground"); `version` is the prompt version, if one was used."""

    def __init__(
        self,
        *,
        provider: dict[str, Any],
        model: str,
        prompt_key: str,
        version: dict[str, Any] | None,
        rates: pricing.Rates | None,
        database_url: str | None,
        source: str,
        user_id: str | None,
        job_id: str | None,
        capability: str = "text",
        run_id: str | None = None,
    ) -> None:
        self.run_id = run_id
        self.provider = provider
        self.model = model
        self.prompt_key = prompt_key
        self.version = version
        self.rates = rates
        self.database_url = database_url
        self.source = source
        self.user_id = user_id
        self.job_id = job_id
        self.capability = capability
        self.call_ids: list[str] = []

    def __call__(
        self,
        usage: Usage,
        latency_ms: int,
        status: str,
        error: str | None,
        request: dict[str, Any],
        response: str | None = None,
    ) -> None:
        with transaction(self.database_url) as db:
            if status == "ok":  # the run's failed attempts so far were made up for
                calls.mark_retried(db, self.call_ids)
            call_id = calls.record(
                db,
                provider=self.provider,
                model=self.model,
                prompt_key=self.prompt_key,
                version=self.version,
                usage=usage,
                cost_usd=pricing.cost_usd(self.rates, usage),
                rates=self.rates,
                latency_ms=latency_ms,
                status=status,
                error=error,
                source=self.source,
                user_id=self.user_id,
                job_id=self.job_id,
                request=request,
                response=response,
                capability=self.capability,
                run_id=self.run_id,
            )
        self.call_ids.append(call_id)
