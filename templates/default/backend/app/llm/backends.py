"""Provider kind → its official SDK's client, and the types every provider adapter
(`app/llm/providers/`) speaks. Only this module, `providers/` and `media.py` know SDK
specifics.

Retries are owned by the application (an ambiguous failure may already be
billed), so every SDK client is built with retries off and our timeout.
"""

import re
from collections.abc import Iterator, Sequence
from dataclasses import astuple, dataclass, replace
from typing import Any, Literal, Protocol, get_args

import httpx

from app.llm import errors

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
    # Its catalog says it reasons: ask for its reasoning back where the API returns it on
    # request (a Responses summary, Gemini's thoughts), even at its default effort.
    reasons: bool = False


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


@dataclass(frozen=True)
class Answer:
    """One provider answer, whole: its text, the tool calls it asks for (unrun), what it
    was billed (`Usage`), why it stopped (the shared vocabulary below) and any reasoning
    text the provider returned (a summary or the model's thinking)."""

    text: str
    calls: tuple["CalledTool", ...]
    usage: "Usage"
    finish_reason: str | None
    reasoning: str = ""


@dataclass(frozen=True)
class Delta:
    """A piece of an answer while it streams: text, or reasoning text."""

    kind: Literal["text", "reasoning"]
    text: str


class Provider(Protocol):
    """One wire API (`app/llm/providers/`): a conversation in its format, sent whole or
    streamed. Failures raise `errors.ProviderFailure` (the SDK's error as its cause)."""

    spec: "ModelSpec"

    def messages(self, system: str, turns: Sequence["Turn"]) -> Any:
        """The conversation in the API's wire format."""
        ...

    def tools(self, tools: Sequence["ToolDefinition"]) -> list[dict[str, Any]]:
        """`tools` in the shape the API takes them."""
        ...

    def send(
        self, system: str, turns: Sequence["Turn"], tools: Sequence["ToolDefinition"] = ()
    ) -> Answer: ...

    def stream(
        self, system: str, turns: Sequence["Turn"], tools: Sequence["ToolDefinition"] = ()
    ) -> Iterator[Delta | Answer]:
        """The answer as it arrives: `Delta`s, then the whole `Answer` last."""
        ...


def goes_on(turns: Sequence["Turn"], tools: Sequence["ToolDefinition"]) -> bool:
    """Whether the next request will likely start with this one: a conversation past its
    first message, or one whose tools' results come back. Claude caches a prompt only when
    asked, and storing one costs a quarter more than reading it once, so a prompt sent once
    asks for nothing."""
    return bool(tools) or len(turns) > 1


def provider(spec: ModelSpec) -> Provider:
    if spec.kind == "openai" and spec.protocol == "responses":
        from app.llm.providers.openai_responses import Responses

        return Responses(spec)
    if spec.kind == "openai":
        from app.llm.providers.openai_chat import Chat

        return Chat(spec)
    if spec.kind == "anthropic":
        from app.llm.providers.anthropic import Messages

        return Messages(spec)
    if spec.kind == "bedrock":
        from app.llm.providers.bedrock import Converse

        return Converse(spec)
    if spec.kind == "google":
        from app.llm.providers.google import Gemini

        return Gemini(spec)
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


# SDK clients, one per request: retries off (the application owns them) and our timeout.
# Adapters reach them through this module, so a test can swap the transport.


def _openai(spec: ModelSpec) -> Any:
    import openai

    key = spec.secret.get("api_key") or "not-needed"  # local servers (Ollama, vLLM) accept any key
    return openai.OpenAI(
        api_key=key, base_url=spec.base_url or None, timeout=spec.timeout, max_retries=0
    )


def _anthropic(spec: ModelSpec) -> Any:
    import anthropic

    return anthropic.Anthropic(
        api_key=_required_key(spec),
        base_url=spec.base_url or None,
        timeout=spec.timeout,
        max_retries=0,
    )


def _bedrock(spec: ModelSpec) -> Any:
    return _aws_client(spec, "bedrock-runtime")


def _google(spec: ModelSpec) -> Any:
    from google import genai
    from google.genai import types

    return genai.Client(
        api_key=_required_key(spec),
        http_options=types.HttpOptions(timeout=int(spec.timeout * 1000)),
    )


def _required_key(spec: ModelSpec) -> str:
    """The provider's own key. Never None: the SDKs would fall back to the host's env key."""
    key = spec.secret.get("api_key")
    if not key:
        raise ValueError("Enter an API key for this provider.")
    return key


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
        listed = [m.id for m in _openai(listing).models.list()]
        ids = [i for i in listed if not _NOT_TEXT.search(i)]
        media = {cap: _named(listed, cap) for cap in MEDIA}
    elif spec.kind == "anthropic":
        ids = [m.id for m in _anthropic(listing).models.list(limit=1000)]
    elif spec.kind == "google":
        # Held while it lists: a genai.Client closes its HTTP client once it is let go.
        gemini = _google(listing)
        ids, media = _google_listing(gemini.models.list())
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
    """The failure a generation request answered alike would raise, so errors.py words it
    alike (a bad token is a 400 "Authentication failed" as well as a 401)."""
    return errors.by_status(f"{service} answered {status}: {detail}", status)


def secret_values(secret: dict[str, str]) -> tuple[str, ...]:
    return tuple(value for value in secret.values() if value)


# The image types every provider takes, with the format name Bedrock and Anthropic use.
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


def plain_schema(schema: dict[str, Any]) -> dict[str, Any]:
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


def data_uri(data: bytes, mime: str) -> str:
    """An image as a data URI (OpenAI's APIs take images this way)."""
    import base64

    if mime not in IMAGE_FORMATS:
        raise ValueError(f"Unsupported image type: {mime}")
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


def arguments(raw: str | None) -> dict[str, Any]:
    """A tool call's arguments sent as JSON text; text that isn't a JSON object gives none."""
    import json

    try:
        value = json.loads(raw or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}
