"""Provider kind → llmfy model. The only module that knows SDK specifics.

Retries are owned by the application (an ambiguous failure may already be
billed), so every SDK client is rebuilt with retries off and our timeout.
"""

import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import astuple, dataclass, replace
from typing import Any, Literal, get_args

import httpx
import llmfy
from llmfy.llmfy_core.llms.base_ai_model import BaseAIModel

KINDS = ("openai", "anthropic", "bedrock", "google")

# OpenAI-style catalogs list every model; these are clearly not text generation.
_NOT_TEXT = re.compile(
    r"embed|tts|whisper|dall-e|davinci|babbage|moderation|transcri|realtime|audio|image|sora",
    re.IGNORECASE,
)
MAX_MODELS = 2000

# Cloudflare Workers AI is served as an "openai" provider at this URL. Its
# OpenAI-compatible API has no /models; the catalog is the account's model search.
WORKERS_AI_URL = re.compile(
    r"^(https://api\.cloudflare\.com/client/v4/accounts/[0-9a-f]{32}/ai)/v1$", re.IGNORECASE
)
_WORKERS_AI_PAGE = 50

# Microsoft Foundry: a resource's OpenAI v1 endpoint (GPT and Foundry Models such as
# DeepSeek or Grok) is served as an "openai" provider, its Claude endpoint as an
# "anthropic" one. `model` is a deployment name, and an API key can't list the
# resource's deployments: they are typed in, and a test checks the key only.
_FOUNDRY_RESOURCE = r"([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)"
FOUNDRY_OPENAI_URL = re.compile(
    rf"^https://{_FOUNDRY_RESOURCE}\.(?:openai\.azure\.com|services\.ai\.azure\.com)/openai/v1$",
    re.IGNORECASE,
)
FOUNDRY_CLAUDE_URL = re.compile(
    rf"^https://{_FOUNDRY_RESOURCE}\.services\.ai\.azure\.com/anthropic$", re.IGNORECASE
)
AZURE_AI_HOST = re.compile(
    r"^https?://[^/]+\.(?:openai|services\.ai|cognitiveservices)\.azure\.com(?:/|$)",
    re.IGNORECASE,
)

# The models.dev catalogs prices come from: those of the providers the dashboard connects
# (Microsoft Foundry's is "azure"), in the order a model id they share is billed by.
Catalog = Literal[
    "openai", "anthropic", "google", "amazon-bedrock", "azure", "cloudflare-workers-ai"
]
CATALOGS: tuple[Catalog, ...] = get_args(Catalog)

# The catalog a provider row is priced from when it leaves catalog_id empty.
DEFAULT_CATALOG = {
    "openai": "openai",
    "anthropic": "anthropic",
    "bedrock": "amazon-bedrock",
    "google": "google",
}


def foundry_root(kind: str, base_url: str) -> str | None:
    """`https://<resource>.<host>` of a Microsoft Foundry provider, else None."""
    url = FOUNDRY_OPENAI_URL if kind == "openai" else FOUNDRY_CLAUDE_URL
    if kind not in ("openai", "anthropic") or not url.match(base_url):
        return None
    return base_url.rsplit("/", 2 if kind == "openai" else 1)[0]


def default_catalog(kind: str, base_url: str = "") -> str:
    """Pricing catalog for a provider row whose catalog_id is blank."""
    if kind == "openai" and WORKERS_AI_URL.match(base_url):
        return "cloudflare-workers-ai"
    if foundry_root(kind, base_url):
        return "azure"
    return DEFAULT_CATALOG.get(kind, "")


@dataclass(frozen=True)
class ModelSpec:
    kind: str
    protocol: str  # chat | responses (openai only)
    model: str
    base_url: str
    region: str
    secret: dict[str, str]
    temperature: float | None  # None = the model's default (not sent)
    max_tokens: int | None  # None = the model's default (not sent)
    timeout: float
    # How long a reasoning model thinks: low, medium or high. None = its default (not sent).
    effort: str | None = None


@dataclass(frozen=True)
class Usage:
    """What a provider billed for one request. Normalised so `input_tokens` always
    INCLUDES cached tokens, and the audio and image tokens are the part of `input_tokens`
    / `output_tokens` that was audio or images sent (priced at their own rate when known).
    Requests a provider bills by something other than tokens report that instead:
    seconds of audio heard (transcription), characters spoken (speech)."""

    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    input_audio_tokens: int = 0
    output_audio_tokens: int = 0
    input_image_tokens: int = 0
    audio_seconds: float = 0.0
    characters: int = 0

    @property
    def total(self) -> int:
        return self.input_tokens + self.output_tokens

    def __add__(self, other: "Usage") -> "Usage":
        return Usage(*(a + b for a, b in zip(astuple(self), astuple(other), strict=True)))

    def tokens(self) -> dict[str, int]:
        """The token counts a run reports (`RunResult.public`), as they always were."""
        return {
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "cache_read_tokens": self.cache_read_tokens,
            "cache_write_tokens": self.cache_write_tokens,
            "total_tokens": self.total,
        }

    def detail(self) -> dict[str, int]:
        names = ("input_audio_tokens", "output_audio_tokens", "input_image_tokens")
        return {name: value for name in names if (value := getattr(self, name))}


def build_model(spec: ModelSpec) -> BaseAIModel:
    if spec.kind == "openai":
        return _openai(spec)
    if spec.kind == "anthropic":
        return _anthropic(spec)
    if spec.kind == "bedrock":
        return _bedrock(spec)
    if spec.kind == "google":
        return _google(spec)
    raise ValueError(f"Unsupported provider kind: {spec.kind}")


# Why a model stopped, in one vocabulary for every provider: `stop` (finished), `length`
# (cut off at the output cap or the context window), `content_filter` (the provider withheld
# or cut the answer), `tool_calls`. Any other reason is passed on lowercased.
STOP, LENGTH, FILTERED, TOOL_CALLS = "stop", "length", "content_filter", "tool_calls"
_FINISH = {
    # OpenAI Chat Completions and OpenAI-compatible servers
    "stop": STOP,
    "length": LENGTH,
    "content_filter": FILTERED,
    "tool_calls": TOOL_CALLS,
    "function_call": TOOL_CALLS,
    # OpenAI Responses (`incomplete_details.reason`)
    "max_output_tokens": LENGTH,
    # Anthropic Messages, Bedrock Converse, Gemini (MAX_TOKENS)
    "end_turn": STOP,
    "stop_sequence": STOP,
    "max_tokens": LENGTH,
    "model_context_window_exceeded": LENGTH,
    "tool_use": TOOL_CALLS,
    "refusal": FILTERED,
    "guardrail_intervened": FILTERED,
    "content_filtered": FILTERED,
    # Gemini
    "safety": FILTERED,
    "recitation": FILTERED,
    "blocklist": FILTERED,
    "prohibited_content": FILTERED,
    "spii": FILTERED,
}


def finish_reason(raw: object) -> str | None:
    """A provider's stop reason in the shared vocabulary; None when it gave none."""
    name = getattr(raw, "name", raw)  # Gemini answers with an enum
    if not isinstance(name, str) or not name:
        return None
    return _FINISH.get(name.lower(), name.lower())


def _chat_finish(response: Any) -> object:
    choices = getattr(response, "choices", None) or []
    return getattr(choices[0], "finish_reason", None) if choices else None


def _responses_finish(response: Any) -> object:
    status = getattr(response, "status", None)
    if status == "incomplete":
        return getattr(getattr(response, "incomplete_details", None), "reason", None) or status
    return STOP if status == "completed" else status


def _anthropic_finish(response: Any) -> object:
    return getattr(response, "stop_reason", None)


def _bedrock_finish(response: Any) -> object:
    return response.get("stopReason") if isinstance(response, dict) else None


def _google_finish(response: Any) -> object:
    candidates = getattr(response, "candidates", None) or []
    if candidates:
        return getattr(candidates[0], "finish_reason", None)
    blocked = getattr(getattr(response, "prompt_feedback", None), "block_reason", None)
    return FILTERED if blocked else None


@dataclass
class Reply:
    """What llmfy reads past in the provider's answer, noted as the answer arrives."""

    finish_reason: str | None = None


# The Reply of the call this thread (or asyncio task) is making: a wrapped SDK method
# reports to it, so a client shared between calls or threads can't mix their answers up.
_reply: ContextVar[Reply | None] = ContextVar("reply", default=None)
_WATCHED = "_fstack_watched"


@contextmanager
def watch(model: BaseAIModel, spec: ModelSpec) -> Iterator[Reply]:
    """Note why the model stopped while `model` answers inside this block. llmfy keeps only
    the text of an answer, so the SDK method it sends through is wrapped, once per client.
    A model without a client we know (a test's fake) leaves the reason unknown."""
    reply = Reply()
    _wrap(getattr(model, "client", None), spec)
    token = _reply.set(reply)
    try:
        yield reply
    finally:
        _reply.reset(token)


def _wrap(client: Any, spec: ModelSpec) -> None:
    try:
        if spec.kind == "openai" and spec.protocol == "responses":
            owner, name, read = client.responses, "create", _responses_finish
        elif spec.kind == "openai":
            owner, name, read = client.chat.completions, "create", _chat_finish
        elif spec.kind == "anthropic":
            owner, name, read = client.messages, "create", _anthropic_finish
        elif spec.kind == "bedrock":
            owner, name, read = client, "converse", _bedrock_finish
        elif spec.kind == "google":
            owner, name, read = client.models, "generate_content", _google_finish
        else:
            return
        send = getattr(owner, name)
    except AttributeError:
        return
    if getattr(send, _WATCHED, False):
        return

    def sent(*args: Any, **kwargs: Any) -> Any:
        response = send(*args, **kwargs)
        if (reply := _reply.get()) is not None:
            try:
                reply.finish_reason = finish_reason(read(response))
            except Exception:  # noqa: BLE001 — an unfamiliar shape must not fail a billed answer
                reply.finish_reason = None
        return response

    setattr(sent, _WATCHED, True)
    setattr(owner, name, sent)


def _openai(spec: ModelSpec) -> BaseAIModel:
    key = spec.secret.get("api_key") or "not-needed"  # local servers (Ollama, vLLM) accept any key
    base_url = spec.base_url or None
    model: Any
    if spec.protocol == "responses":
        model = llmfy.OpenAIResponsesModel(
            model=spec.model,
            config=llmfy.OpenAIResponsesConfig(
                temperature=spec.temperature,
                top_p=None,
                max_output_tokens=spec.max_tokens,
                reasoning=llmfy.OpenAIResponsesReasoningConfig(
                    enabled=spec.effort is not None, effort=spec.effort
                ),
            ),
            api_key=key,
            base_url=base_url,
        )
    else:
        model = llmfy.OpenAIChatModel(
            model=spec.model,
            config=llmfy.OpenAIChatConfig(
                temperature=spec.temperature,
                top_p=None,
                max_tokens=spec.max_tokens,
                thinking=llmfy.OpenAIChatThinkingConfig(
                    enabled=spec.effort is not None, effort=spec.effort
                ),
            ),
            api_key=key,
            base_url=base_url,
        )
    model.client = model.client.with_options(timeout=spec.timeout, max_retries=0)
    return model


def _required_key(spec: ModelSpec) -> str:
    """The provider's own key. Never None: the SDKs would fall back to the host's env key."""
    key = spec.secret.get("api_key")
    if not key:
        raise ValueError("Enter an API key for this provider.")
    return key


def _claude_thinking(spec: ModelSpec) -> Any:
    """Claude's adaptive thinking at `spec.effort` (sent as `output_config.effort`)."""
    if spec.effort is None:
        return llmfy.AnthropicMessagesThinkingConfig()
    return llmfy.AnthropicMessagesThinkingConfig(enabled=True, type="adaptive", effort=spec.effort)


def _bedrock_thinking(spec: ModelSpec) -> Any:
    """Effort on Bedrock: Nova's reasoning effort, or Claude's adaptive thinking. Other
    models there take none (the dashboard offers effort on Nova and Claude only)."""
    if spec.effort is None:
        return llmfy.BedrockConverseThinkingConfig()
    if "nova" in spec.model:
        return llmfy.BedrockConverseThinkingConfig(enabled=True, reasoning_effort=spec.effort)
    if "claude" in spec.model:
        return llmfy.BedrockConverseThinkingConfig(
            enabled=True, type="adaptive", effort=spec.effort
        )
    return llmfy.BedrockConverseThinkingConfig()


def _anthropic(spec: ModelSpec) -> BaseAIModel:
    key = _required_key(spec)
    model: Any = llmfy.AnthropicMessagesModel(
        model=spec.model,
        # The Messages API requires max_tokens; runs fill in the model's output limit.
        config=llmfy.AnthropicMessagesConfig(
            temperature=spec.temperature,
            max_tokens=spec.max_tokens or 4096,
            thinking=_claude_thinking(spec),
        ),
        api_key=key,
        base_url=spec.base_url or None,
    )
    model.client = model.client.with_options(timeout=spec.timeout, max_retries=0)
    return model


def _aws_client(spec: ModelSpec, service: str) -> Any:
    """boto3 client with our timeout and no retries; blank keys = default credential chain."""
    import boto3
    from botocore.config import Config

    return boto3.client(
        service,
        aws_access_key_id=spec.secret.get("aws_access_key_id") or None,
        aws_secret_access_key=spec.secret.get("aws_secret_access_key") or None,
        region_name=spec.region or "us-east-1",
        config=Config(
            connect_timeout=10,
            read_timeout=spec.timeout,
            retries={"total_max_attempts": 1},
        ),
    )


class _BedrockModel(llmfy.BedrockConverseModel):
    """llmfy 0.11 reads every `reasoningContent` block as `reasoningText`, but Converse also
    sends reasoning as `redactedContent` (OpenAI's models on Bedrock, e.g. gpt-oss and
    gpt-6-luna, encrypt it): llmfy then raised `KeyError: 'reasoningText'` on an answer
    the provider had already billed. Reasoning is never used here, so blocks without
    readable reasoning text are dropped before llmfy parses the reply."""

    def _BedrockConverseModel__parse_response(self, response: dict[str, Any]) -> Any:
        return super()._BedrockConverseModel__parse_response(readable(response))  # type: ignore[misc]


def readable(response: dict[str, Any]) -> dict[str, Any]:
    """A Converse response without the reasoning blocks llmfy can't read."""
    message = (response.get("output") or {}).get("message") or {}
    content = message.get("content")
    if not isinstance(content, list):
        return response
    kept = [block for block in content if not _unreadable_reasoning(block)]
    if len(kept) == len(content):
        return response
    output = {**response["output"], "message": {**message, "content": kept}}
    return {**response, "output": output}


def _unreadable_reasoning(block: object) -> bool:
    reasoning = block.get("reasoningContent") if isinstance(block, dict) else None
    if reasoning is None:
        return False
    text = reasoning.get("reasoningText") if isinstance(reasoning, dict) else None
    return not (isinstance(text, dict) and "text" in text)


def _bedrock(spec: ModelSpec) -> BaseAIModel:
    access = spec.secret.get("aws_access_key_id") or None
    secret = spec.secret.get("aws_secret_access_key") or None
    region = spec.region or "us-east-1"
    model: Any = _BedrockModel(
        model=spec.model,
        # Newer Claude models reject temperature + top_p together.
        config=llmfy.BedrockConverseConfig(
            temperature=spec.temperature,
            top_p=None,
            max_tokens=spec.max_tokens,
            thinking=_bedrock_thinking(spec),
        ),
        aws_access_key_id=access,
        aws_secret_access_key=secret,
        aws_bedrock_region=region,
    )
    model.client.close()
    model.client = _aws_client(spec, "bedrock-runtime")
    return model


def _google(spec: ModelSpec) -> BaseAIModel:
    from google import genai
    from google.genai import types

    key = _required_key(spec)
    config = llmfy.GoogleAIGenerateConfig(
        max_tokens=spec.max_tokens,
        # Gemini 3 names its thinking levels (the dashboard offers effort on those only).
        thinking=llmfy.GoogleAIGenerateThinkingConfig(
            enabled=spec.effort is not None, level=spec.effort.upper() if spec.effort else None
        ),
    )
    # llmfy types temperature as float (default 0.7); None reaches the SDK as
    # "unset", which leaves the model's own default in place.
    config.temperature = spec.temperature  # type: ignore[assignment]
    model: Any = llmfy.GoogleAIGenerateModel(model=spec.model, config=config, api_key=key)
    model.client = genai.Client(
        api_key=key,
        http_options=types.HttpOptions(timeout=int(spec.timeout * 1000)),
    )
    return model


TRANSCRIBE, SPEECH = "transcribe", "speech"
MEDIA = (TRANSCRIBE, SPEECH)
# Media models by name, in a catalog that lists every model (OpenAI-style, Gemini). Live
# and realtime models only answer over a streaming session, which nothing here opens.
_LIVE = re.compile(r"realtime|live", re.IGNORECASE)
_MEDIA_NAMES = {
    TRANSCRIBE: re.compile(r"whisper|transcri", re.IGNORECASE),
    SPEECH: re.compile(r"tts", re.IGNORECASE),
}


@dataclass(frozen=True)
class Listing:
    text: list[str]
    media: dict[str, list[str]]


def model_ids(spec: ModelSpec, deployments: Sequence[str] = ()) -> list[str]:
    return model_listing(spec, deployments).text


def model_listing(spec: ModelSpec, deployments: Sequence[str] = ()) -> Listing:
    """The models the endpoint serves, sorted. Lists only: never generates anything.

    Uses the same clients as generation (timeout, retries off), so the stored
    key only ever goes to the endpoint it was saved for. A Foundry resource can't
    list its deployments, so its `deployments` (typed in) come back once the key works:
    which of them hear or speak nobody can tell, so its media lists stay empty and the
    pages take a typed deployment name.
    """
    listing = replace(spec, model=spec.model or "list-models")  # SDK wrappers want a name
    media: dict[str, list[str]] = {}
    if foundry := foundry_root(spec.kind, spec.base_url):
        _check_foundry_key(spec, foundry)
        ids = list(deployments)
    elif spec.kind == "openai" and (workers_ai := WORKERS_AI_URL.match(spec.base_url)):
        ids = _workers_ai_model_ids(spec, workers_ai.group(1))
    elif spec.kind == "openai":
        listed = [m.id for m in _openai(listing).client.models.list()]  # type: ignore[attr-defined]
        ids = [i for i in listed if not _NOT_TEXT.search(i)]
        media = {cap: _named(listed, cap) for cap in MEDIA}
    elif spec.kind == "anthropic":
        ids = [m.id for m in _anthropic(listing).client.models.list(limit=1000)]  # type: ignore[attr-defined]
    elif spec.kind == "google":
        ids, media = _google_listing(_google(listing).client.models.list())  # type: ignore[attr-defined]
    elif spec.kind == "bedrock":
        ids = _bedrock_model_ids(spec)
    else:
        raise ValueError(f"Unsupported provider kind: {spec.kind}")
    return Listing(_tidy(ids), {cap: _tidy(media.get(cap, [])) for cap in MEDIA})


def _tidy(ids: Sequence[str]) -> list[str]:
    return sorted({i for i in ids if 0 < len(i) <= 200})[:MAX_MODELS]


def _named(ids: Sequence[str], capability: str) -> list[str]:
    pattern = _MEDIA_NAMES[capability]
    return [i for i in ids if pattern.search(i) and not _LIVE.search(i)]


def _google_listing(models: Any) -> tuple[list[str], dict[str, list[str]]]:
    """Gemini's text models, and its media ones by name. Any text model also hears audio,
    so transcription lists them too, besides models named for it."""
    text: list[str] = []
    every: list[str] = []
    for model in models:
        name = (model.name or "").removeprefix("models/")
        actions = model.supported_actions or []
        if "generateContent" in actions:
            every.append(name)
            if not _NOT_TEXT.search(name):
                text.append(name)
    media = {cap: _named(every, cap) for cap in MEDIA}
    media[TRANSCRIBE] = [*text, *media[TRANSCRIBE]]
    return text, media


def _bedrock_model_ids(spec: ModelSpec) -> list[str]:
    """Inference profiles (us.anthropic.…, needed by newer models) + on-demand models."""
    from botocore.exceptions import ClientError

    client = _aws_client(spec, "bedrock")
    ids: list[str] = []
    token: str | None = None
    try:
        for _ in range(20):
            more = {"nextToken": token} if token else {}
            page = client.list_inference_profiles(
                maxResults=1000, typeEquals="SYSTEM_DEFINED", **more
            )
            ids += [
                p["inferenceProfileId"]
                for p in page.get("inferenceProfileSummaries", [])
                if p.get("status") == "ACTIVE"
            ]
            token = page.get("nextToken")
            if not token:
                break
    except ClientError as exc:  # no bedrock:ListInferenceProfiles: on-demand models still list
        if exc.response.get("Error", {}).get("Code") != "AccessDeniedException":
            raise
    for summary in client.list_foundation_models(byOutputModality="TEXT")["modelSummaries"]:
        active = summary.get("modelLifecycle", {}).get("status", "ACTIVE") == "ACTIVE"
        if active and "ON_DEMAND" in summary.get("inferenceTypesSupported", []):
            ids.append(summary["modelId"])
    return ids


def _http_client(spec: ModelSpec) -> httpx.Client:
    return httpx.Client(timeout=spec.timeout)


def _workers_ai_model_ids(spec: ModelSpec, root: str) -> list[str]:
    """Text Generation models in the account's catalog (same host and account as runs)."""
    headers = {"Authorization": f"Bearer {_required_key(spec)}"}
    ids: list[str] = []
    with _http_client(spec) as http:
        for page in range(1, MAX_MODELS // _WORKERS_AI_PAGE + 1):
            response = http.get(
                f"{root}/models/search",
                params={"page": page, "per_page": _WORKERS_AI_PAGE},
                headers=headers,
            )
            try:
                body = response.json()
            except ValueError:
                body = None
            body = body if isinstance(body, dict) else {}
            if response.is_error or not body.get("success"):
                errors = "; ".join(
                    str(e.get("message", ""))
                    for e in body.get("errors") or []
                    if isinstance(e, dict)
                )
                raise _http_error(
                    "Workers AI", response.status_code, errors or response.reason_phrase
                )
            models = body.get("result") or []
            for m in models:
                task = str((m.get("task") or {}).get("name", "")).lower().replace("-", " ")
                if task == "text generation" and m.get("name"):
                    ids.append(m["name"])
            if len(models) < _WORKERS_AI_PAGE:
                break
    return ids


def _check_foundry_key(spec: ModelSpec, root: str) -> None:
    """One free request to the resource's OpenAI v1 model list (Claude's endpoint has no
    model list; the same resource key opens both). The list itself is the catalog the
    resource could deploy, not its deployments, so only the answer's status is used."""
    headers = {"api-key": _required_key(spec)}
    with _http_client(spec) as http:
        response = http.get(f"{root}/openai/v1/models", headers=headers)
    if response.is_error:
        try:
            body = response.json()
        except ValueError:
            body = None
        error = body.get("error") if isinstance(body, dict) else None
        detail = error.get("message") if isinstance(error, dict) else None
        raise _http_error("Foundry", response.status_code, detail or response.reason_phrase)


def _http_error(service: str, status: int, detail: str) -> Exception:
    """The llmfy exception a generation failure would raise, so errors.py words it alike."""
    message = f"{service} answered {status}: {detail}"
    # A bad token is a 400 "Authentication failed" as well as a 401.
    if status in (401, 403) or "authentic" in detail.lower():
        return llmfy.AuthenticationException(message, status_code=status)
    if status == 429:
        return llmfy.RateLimitException(message, status_code=status)
    if status >= 500:
        return llmfy.ServiceUnavailableException(message, status_code=status)
    return llmfy.InvalidRequestException(message, status_code=status)


def usage_from(details: list[dict[str, Any]], kind: str) -> Usage:
    """Sum llmfy's per-request usage details into one normalised Usage.

    OpenAI/Google report input tokens *including* cache hits; Anthropic and
    Bedrock Converse report them separately — fold those back in.
    """
    totals = {"input": 0, "output": 0, "read": 0, "write": 0}
    for detail in details:
        totals["input"] += int(detail.get("input_tokens") or 0)
        totals["output"] += int(detail.get("output_tokens") or 0)
        totals["read"] += int(detail.get("cache_read_tokens") or 0)
        totals["write"] += int(detail.get("cache_write_tokens") or 0)
    input_tokens = totals["input"]
    if kind in ("anthropic", "bedrock"):
        input_tokens += totals["read"] + totals["write"]
    return Usage(input_tokens, totals["output"], totals["read"], totals["write"])


def secret_values(secret: dict[str, str]) -> tuple[str, ...]:
    return tuple(value for value in secret.values() if value)


# llmfy's image formats (Bedrock and Anthropic name them; the rest read a data URI).
IMAGE_FORMATS = {"image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp"}


@dataclass(frozen=True)
class ToolDefinition:
    """A function the model may call: its name, what it does, and its arguments as a JSON
    schema object (`{"type": "object", "properties": …, "required": […]}`)."""

    name: str
    description: str
    schema: dict[str, Any]


@dataclass(frozen=True)
class CalledTool:
    """A function call the model asked for. `id` is the provider's, kept to answer it."""

    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class Turn:
    """One message of a conversation sent to a model.

    user: `text` and any `images` (bytes, mime type); assistant: `text` and the `calls` it
    made; tool: the `result` of the assistant's call `call_id` (`name`)."""

    role: Literal["user", "assistant", "tool"]
    text: str = ""
    images: tuple[tuple[bytes, str], ...] = ()
    calls: tuple[CalledTool, ...] = ()
    call_id: str = ""
    name: str = ""
    result: str = ""


def tool_definitions(model: BaseAIModel, tools: Sequence[ToolDefinition]) -> list[dict[str, Any]]:
    """`tools` in the shape `model`'s llmfy backend sends them (llmfy's own @Tool output)."""
    from llmfy.llmfy_core.model_backend import ModelBackend

    backend = model.backend
    defined = []
    for tool in tools:
        schema = _plain_schema(tool.schema)
        if backend in (ModelBackend.OPENAI_CHAT, ModelBackend.OPENAI_RESPONSES):
            parameters = {**schema, "additionalProperties": False}
            defined.append(
                {"name": tool.name, "description": tool.description, "parameters": parameters}
            )
        elif backend == ModelBackend.ANTHROPIC_MESSAGES:
            defined.append(
                {"name": tool.name, "description": tool.description, "input_schema": schema}
            )
        elif backend == ModelBackend.BEDROCK_CONVERSE:
            defined.append(
                {
                    "name": tool.name,
                    "description": tool.description,
                    "inputSchema": {"json": schema},
                }
            )
        elif backend == ModelBackend.GOOGLE_GENERATE:
            defined.append(
                {"name": tool.name, "description": tool.description, "parameters": schema}
            )
        else:
            raise ValueError(f"Tools aren't supported for {backend}")
    return defined


def _plain_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """A JSON schema object every provider takes: properties of plain types, no titles,
    no $defs or additionalProperties (Gemini refuses them)."""
    properties = {}
    for name, prop in (schema.get("properties") or {}).items():
        kept = {k: v for k, v in prop.items() if k in ("type", "description", "enum", "items")}
        if "anyOf" in prop:  # Optional[X] → X
            first = next((p for p in prop["anyOf"] if p.get("type") != "null"), {})
            kept = {"type": first.get("type", "string"), **kept}
        kept.setdefault("type", "string")
        properties[name] = kept
    return {
        "type": "object",
        "properties": properties,
        "required": list(schema.get("required") or []),
    }


def image_content(model: BaseAIModel, data: bytes, mime: str) -> Any:
    """One image as llmfy content for `model`: bytes and a format for Bedrock and Anthropic,
    a data URI for the rest (Gemini reads its type from it; given bytes it says JPEG)."""
    import base64

    from llmfy import Content, ContentType
    from llmfy.llmfy_core.model_backend import ModelBackend

    if mime not in IMAGE_FORMATS:
        raise ValueError(f"Unsupported image type: {mime}")
    if model.backend in (ModelBackend.BEDROCK_CONVERSE, ModelBackend.ANTHROPIC_MESSAGES):
        return Content(type=ContentType.IMAGE, value=data, format=IMAGE_FORMATS[mime])
    encoded = base64.b64encode(data).decode("ascii")
    return Content(type=ContentType.IMAGE, value=f"data:{mime};base64,{encoded}")


def chat_messages(model: BaseAIModel, system: str, turns: Sequence[Turn]) -> list[dict[str, Any]]:
    """The conversation in `model`'s wire format, through llmfy's message builder: tool
    results answer the assistant message just before them (llmfy groups them per backend)."""
    from uuid import uuid4

    from llmfy import Content, ContentType
    from llmfy.llmfy_core.messages.message_buffer_builder import MessageBufferBuilder
    from llmfy.llmfy_core.messages.tool_call import ToolCall

    builder = MessageBufferBuilder()
    if system:
        builder.add_system_message(system)
    last_assistant_id = ""
    for turn in turns:
        if turn.role == "user":
            content: Any = turn.text
            if turn.images:
                content = [image_content(model, data, mime) for data, mime in turn.images]
                if turn.text:
                    content.insert(0, Content(type=ContentType.TEXT, value=turn.text))
            builder.add_user_message(str(uuid4()), content)
        elif turn.role == "assistant":
            last_assistant_id = str(uuid4())
            calls = [
                ToolCall(
                    tool_call_id=c.id,
                    request_call_id=last_assistant_id,
                    name=c.name,
                    arguments=c.arguments,
                )
                for c in turn.calls
            ]
            builder.add_assistant_message(last_assistant_id, turn.text or None, calls or None)
        elif turn.role == "tool":
            builder.add_tool_message(
                id=str(uuid4()),
                tool_call_id=turn.call_id,
                name=turn.name,
                result=turn.result,
                backend=model.backend,
                request_call_id=last_assistant_id,
            )
        else:
            raise ValueError(f"Unknown role: {turn.role}")
    return builder.get_messages(backend=model.backend)
