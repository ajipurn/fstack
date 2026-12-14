"""Turn provider failures into short, secret-free messages, and say which can be retried."""

import email.utils
import re
import time
from typing import Any

_BEARER = re.compile(r"(?i)(bearer\s+)\S+")
_ASSIGNED = re.compile(
    r"(?i)\b((?:api[_-]?key|access[_-]?key|secret|password|token|x-api-key)\s*[:=]\s*)\S+"
)
_KEY_LIKE = re.compile(r"\b(?:sk-|sk_|xai-|gsk_|AKIA|ABSK|AIza)[A-Za-z0-9+/=_-]{8,}")


class ProviderFailure(Exception):
    """A provider request that failed, in fstack's own words (`app/llm/providers/` raise
    these from the SDK's errors, which stay their `__cause__`). `status_code` is the HTTP
    status when the provider answered one."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class Unauthorized(ProviderFailure):
    pass


class Forbidden(ProviderFailure):
    pass


class ModelNotFound(ProviderFailure):
    pass


class QuotaExceeded(ProviderFailure):
    pass


class RateLimited(ProviderFailure):
    pass


class TimedOut(ProviderFailure):
    pass


class Unavailable(ProviderFailure):
    """Overloaded, a 5xx, or no connection at all."""


class ContentBlocked(ProviderFailure):
    pass


class InvalidRequest(ProviderFailure):
    pass


class ModelFailed(ProviderFailure):
    pass


def by_status(message: str, status: int | None, code: str = "") -> ProviderFailure:
    """The failure an HTTP answer of `status` means (`code`: the provider's error code)."""
    lowered = f"{code} {message}".lower()
    if status in (401,) or (status == 400 and "authentic" in lowered):
        return Unauthorized(message, status)
    if status == 403:
        return Forbidden(message, status)
    if status == 404:
        return ModelNotFound(message, status)
    if status == 429:
        if _NO_CREDIT in lowered:
            return QuotaExceeded(message, status)
        return RateLimited(message, status)
    if status == 408:
        return TimedOut(message, status)
    if status is not None and status >= 500:
        return Unavailable(message, status)
    if "content_filter" in lowered or "content filter" in lowered:
        return ContentBlocked(message, status)
    return InvalidRequest(message, status)


_MESSAGES: tuple[tuple[type[Exception], str], ...] = (
    (Unauthorized, "The provider rejected the credentials."),
    (Forbidden, "The provider denied access to this model."),
    (ModelNotFound, "The model was not found at this provider."),
    (QuotaExceeded, "The provider quota was exceeded."),
    (RateLimited, "The provider rate-limited the request."),
    (TimedOut, "The provider request timed out."),
    (Unavailable, "The provider is temporarily unavailable."),
    (ContentBlocked, "The provider blocked the request as unsafe."),
    (InvalidRequest, "The provider rejected the request."),
    (ModelFailed, "The model failed while generating."),
)


# Failures the provider never processed, so trying again can't double-bill: rate
# limits, overload / unavailable (connection errors and 5xx land here), and an endpoint
# that was never reached (below). Not timeouts — the request may have run — and not
# quota, which won't recover.
_RETRYABLE = (RateLimited, Unavailable)
_RETRYABLE_NAMES = {
    "RateLimitError",
    "InternalServerError",
    "APIConnectionError",
    "OverloadedError",
}
_RETRYABLE_STATUS = {429, 500, 502, 503, 529}
# No connection was ever made (DNS failure, connection refused, no route), so nothing
# reached the provider: httpx's ConnectError (OpenAI, Anthropic, Gemini), botocore's
# EndpointConnectionError (Bedrock), urllib3's
# NewConnectionError, the socket's own errors. By name: each SDK has its own class. A
# connect *timeout* is not one of them, since timeouts are never retried.
_UNREACHABLE = {
    "ConnectError",
    "EndpointConnectionError",
    "NewConnectionError",
    "NameResolutionError",
    "ConnectionRefusedError",
    "gaierror",
}
# OpenAI answers an account without credit with a 429 too; waiting won't bring credit back.
_NO_CREDIT = "insufficient_quota"
# The model takes no `temperature` (OpenAI's reasoning models, some Claude models): the
# provider refused the request before generating anything.
_TEMPERATURE = re.compile(
    r"\btemperature\b[^.]{0,60}?(?:not supported|unsupported|does not support|doesn't support"
    r"|not allowed|is deprecated)"
    r"|(?:unsupported|not supported)\s+(?:parameter|param|field|argument)s?\W{0,4}temperature\b",
    re.IGNORECASE,
)
# OpenAI's newest models take function tools while they reason only through the Responses
# API: Chat Completions refuses the request before generating anything, and says where to go.
_RESPONSES_ONLY = re.compile(r"\buse\s+(?:the\s+)?/v1/responses\b", re.IGNORECASE)


def _chain(exc: BaseException) -> list[BaseException]:
    """The error and what it wraps (`__cause__` / `__context__`): a ProviderFailure's SDK
    error, and the transport error under that."""
    seen: list[BaseException] = []
    current: BaseException | None = exc
    while current is not None and len(seen) < 8 and all(current is not e for e in seen):
        seen.append(current)
        current = current.__cause__ or current.__context__
    return seen


def _timed_out(chain: list[BaseException]) -> bool:
    return any(isinstance(e, TimedOut) or "Timeout" in type(e).__name__ for e in chain)


def _no_credit(chain: list[BaseException]) -> bool:
    return any(getattr(e, "code", None) == _NO_CREDIT or _NO_CREDIT in str(e) for e in chain)


def unreachable(exc: BaseException) -> bool:
    """The endpoint was never reached: no request left, so nothing can have been billed."""
    chain = _chain(exc)
    return not _timed_out(chain) and any(type(e).__name__ in _UNREACHABLE for e in chain)


def rate_limited(exc: BaseException) -> bool:
    """A 429: the provider wants fewer requests (the throttle halves) and a longer wait."""
    limited = isinstance(exc, RateLimited) or type(exc).__name__ == "RateLimitError"
    return limited and not _no_credit(_chain(exc))


def retryable(exc: BaseException) -> bool:
    chain = _chain(exc)
    if _timed_out(chain) or _no_credit(chain):
        return False
    if isinstance(exc, _RETRYABLE) or type(exc).__name__ in _RETRYABLE_NAMES:
        return True
    if any(type(e).__name__ in _UNREACHABLE for e in chain):
        return True
    return getattr(exc, "status_code", None) in _RETRYABLE_STATUS


def rejects_temperature(exc: BaseException) -> bool:
    """The provider refused the request only because the model takes no `temperature`."""
    refused = isinstance(exc, InvalidRequest)
    return (refused or getattr(exc, "status_code", None) == 400) and bool(
        _TEMPERATURE.search(str(exc))
    )


def needs_responses(exc: BaseException) -> bool:
    """The provider refused a Chat Completions request only because the model takes it
    through the Responses API (an OpenAI model offered tools while it reasons)."""
    refused = isinstance(exc, InvalidRequest)
    return (refused or getattr(exc, "status_code", None) == 400) and bool(
        _RESPONSES_ONLY.search(str(exc))
    )


def retry_after(exc: BaseException) -> float | None:
    """Seconds the provider asked to wait before trying again, or None when it didn't say:
    the `retry-after-ms` / `Retry-After` headers (OpenAI, Anthropic, OpenAI-compatible
    servers) or Gemini's RetryInfo."""
    for err in _chain(exc):
        seconds = _header_seconds(getattr(getattr(err, "response", None), "headers", None))
        if seconds is None:
            seconds = _retry_delay(getattr(err, "details", None))
        if seconds is not None:
            return seconds
    return None


def _header_seconds(headers: Any) -> float | None:
    if not hasattr(headers, "get"):
        return None
    try:
        if (ms := headers.get("retry-after-ms")) is not None:
            return max(0.0, float(ms) / 1000)
        value = headers.get("retry-after")
        if value is None:
            return None
        try:
            return max(0.0, float(value))
        except ValueError:
            when = email.utils.parsedate_to_datetime(value)  # the other form: an HTTP date
            return max(0.0, when.timestamp() - time.time())
    except (TypeError, ValueError):
        return None


_DELAY = re.compile(r"^\s*(\d+(?:\.\d+)?)s\s*$")


def _retry_delay(value: Any, depth: int = 0) -> float | None:
    """`"retryDelay": "17s"` anywhere in a Gemini error body (google.rpc.RetryInfo)."""
    if depth > 4:
        return None
    if isinstance(value, dict):
        delay = value.get("retryDelay")
        if isinstance(delay, str) and (match := _DELAY.match(delay)):
            return float(match.group(1))
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            if (found := _retry_delay(item, depth + 1)) is not None:
                return found
    return None


def scrub(text: str, secrets: tuple[str, ...] = ()) -> str:
    cleaned = " ".join(str(text).split())
    for secret in secrets:
        if secret and len(secret) >= 6:
            cleaned = cleaned.replace(secret, "[redacted]")
    cleaned = _BEARER.sub(r"\1[redacted]", cleaned)
    cleaned = _ASSIGNED.sub(r"\1[redacted]", cleaned)
    cleaned = _KEY_LIKE.sub("[redacted]", cleaned)
    return cleaned[:500]


def public_message(exc: BaseException, secrets: tuple[str, ...] = ()) -> str:
    if unreachable(exc):
        cause = next(e for e in _chain(exc) if type(e).__name__ in _UNREACHABLE)
        detail = scrub(f"{type(cause).__name__}: {cause}", secrets)
        return f"The provider could not be reached. {detail}"
    for kind, message in _MESSAGES:
        if isinstance(exc, kind):
            detail = scrub(str(exc), secrets)
            return f"{message} {detail}".strip() if detail else message
    return scrub(f"{type(exc).__name__}: {exc}", secrets) or "The provider request failed."
