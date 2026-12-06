"""Transcription, speech and images: what llmfy doesn't do, through the providers' own SDKs.

The one module besides backends.py that knows SDK specifics. `supports` says which
provider can do which; anything else is refused before a request goes out. Clients are
built per call with our timeout and retries off, as backends.py builds them, and every
SDK failure comes back as a `client.CallFailed` that says whether it may be retried.
"""

import io
import re
import time
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.llm.backends import (
    IMAGE,
    MEDIA,
    SPEECH,
    TRANSCRIBE,
    WORKERS_AI_URL,
    ModelSpec,
    Usage,
    _required_key,
    foundry_root,
    secret_values,
)
from app.llm.client import CallFailed
from app.llm.errors import public_message, rate_limited, retry_after, retryable, unreachable

# Whisper models answer with word and segment times (verbose_json) and bill seconds of
# audio; the others (gpt-4o-transcribe…) answer with text alone and bill tokens.
_WHISPER = re.compile(r"whisper", re.IGNORECASE)
_TRANSCRIBE = "Transcribe this audio word for word. Answer with the transcript alone."
# Gemini speaks 16-bit mono PCM; its mime type names the rate (audio/L16;rate=24000).
_PCM_RATE = re.compile(r"rate=(\d+)")
GEMINI_PCM_RATE = 24_000

# Kind → the media capabilities its API has. "openai" covers OpenAI and the endpoints
# that speak its audio and image APIs (Microsoft Foundry's OpenAI v1, Groq, a gateway):
# a server without one of them answers that request with an error of its own.
_KINDS = {
    "openai": frozenset(MEDIA),
    "google": frozenset(MEDIA),
}
_LABEL = {TRANSCRIBE: "transcribe audio", SPEECH: "speak text", IMAGE: "make images"}


def supports(kind: str, base_url: str, capability: str) -> bool:
    return why_not(kind, base_url, capability) is None


def why_not(kind: str, base_url: str, capability: str) -> str | None:
    """Why a provider of this kind can't do `capability` here, or None when it can."""
    if capability not in MEDIA:
        raise ValueError(f"Unknown capability: {capability}")
    what = _LABEL[capability]
    if kind == "openai" and WORKERS_AI_URL.match(base_url):
        return f"Workers AI providers can't {what} here yet."
    if kind == "anthropic" and foundry_root(kind, base_url):
        return f"Foundry's Claude endpoint can't {what}: add the resource's OpenAI v1 endpoint."
    if capability not in _KINDS.get(kind, frozenset()):
        names = {"anthropic": "Anthropic", "bedrock": "Bedrock"}
        return f"{names.get(kind, kind)} providers can't {what} here yet."
    return None


def support(kind: str, base_url: str) -> dict[str, str | None]:
    """Each capability → None when this provider has it, else why not (for the pages)."""
    return {capability: why_not(kind, base_url, capability) for capability in MEDIA}


@dataclass(frozen=True)
class Transcription:
    text: str
    # [{text, start, end}], seconds from the start of the file; empty when the provider
    # gives no times.
    words: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    usage: Usage
    latency_ms: int


@dataclass(frozen=True)
class Speech:
    audio: bytes
    mime: str
    usage: Usage
    latency_ms: int


def transcribe(spec: ModelSpec, path: Path, mime: str, language: str | None) -> Transcription:
    """What is said in the audio file at `path`. `language` (ISO 639-1, e.g. "en") helps
    the model; None lets it tell."""
    _refuse(spec, TRANSCRIBE)
    started = time.monotonic()
    try:
        if spec.kind == "google":
            heard = _google_transcribe(spec, path, mime, language)
        else:
            heard = _openai_transcribe(spec, path, mime, language)
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        raise _failed(exc, spec, started) from exc
    return Transcription(*heard, latency_ms=_since(started))


def speak(spec: ModelSpec, text: str, voice: str, instructions: str | None) -> Speech:
    """`text` spoken in `voice`, as WAV. `instructions` say how (tone, pace, accent)."""
    _refuse(spec, SPEECH)
    started = time.monotonic()
    try:
        if spec.kind == "google":
            audio, usage = _google_speak(spec, text, voice, instructions)
        else:
            audio, usage = _openai_speak(spec, text, voice, instructions)
    except Exception as exc:  # noqa: BLE001 — every failure becomes a recorded CallFailed
        raise _failed(exc, spec, started) from exc
    return Speech(audio, "audio/wav", usage, _since(started))


def _refuse(spec: ModelSpec, capability: str) -> None:
    if reason := why_not(spec.kind, spec.base_url, capability):
        raise ValueError(reason)


def _since(started: float) -> int:
    return round((time.monotonic() - started) * 1000)


def _openai(spec: ModelSpec) -> Any:
    from openai import OpenAI

    key = spec.secret.get("api_key") or "not-needed"  # local servers accept any key
    client = OpenAI(api_key=key, base_url=spec.base_url or None)
    return client.with_options(timeout=spec.timeout, max_retries=0)


def _google(spec: ModelSpec) -> Any:
    from google import genai
    from google.genai import types

    return genai.Client(
        api_key=_required_key(spec),
        http_options=types.HttpOptions(timeout=int(spec.timeout * 1000)),
    )


def _openai_transcribe(
    spec: ModelSpec, path: Path, mime: str, language: str | None
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], Usage]:
    client = _openai(spec)
    options: dict[str, Any] = {"language": language} if language else {}
    with path.open("rb") as handle:
        upload = (path.name, handle, mime)
        if not _WHISPER.search(spec.model):
            answer = client.audio.transcriptions.create(
                model=spec.model, file=upload, response_format="json", **options
            )
            return answer.text.strip(), [], [], _token_usage(answer.usage)
        answer = client.audio.transcriptions.create(
            model=spec.model,
            file=upload,
            response_format="verbose_json",
            timestamp_granularities=["word", "segment"],
            **options,
        )
    seconds = answer.usage.seconds if answer.usage else answer.duration
    return (
        answer.text.strip(),
        _timed(answer.words, "word"),
        _timed(answer.segments, "text"),
        Usage(audio_seconds=float(seconds or 0)),
    )


def _timed(items: list[Any] | None, field: str) -> list[dict[str, Any]]:
    return [
        {"text": getattr(item, field).strip(), "start": float(item.start), "end": float(item.end)}
        for item in items or []
    ]


def _token_usage(usage: Any) -> Usage:
    """A transcription's usage: tokens (of which audio) or seconds, as the model bills."""
    if usage is None:
        return Usage()
    if usage.type == "duration":
        return Usage(audio_seconds=float(usage.seconds))
    details = usage.input_token_details
    return Usage(
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        input_audio_tokens=(details.audio_tokens or 0) if details else 0,
    )


def _openai_speak(
    spec: ModelSpec, text: str, voice: str, instructions: str | None
) -> tuple[bytes, Usage]:
    options = {"instructions": instructions} if instructions else {}
    response = _openai(spec).audio.speech.create(
        model=spec.model, voice=voice, input=text, response_format="wav", **options
    )
    return response.content, Usage(characters=len(text))


def _google_transcribe(
    spec: ModelSpec, path: Path, mime: str, language: str | None
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], Usage]:
    from google.genai import types

    ask = _TRANSCRIBE + (f" The speech is in {language}." if language else "")
    response = _google(spec).models.generate_content(
        model=spec.model,
        contents=[types.Part.from_bytes(data=path.read_bytes(), mime_type=mime), ask],
    )
    return (response.text or "").strip(), [], [], _gemini_usage(response.usage_metadata)


def _google_speak(
    spec: ModelSpec, text: str, voice: str, instructions: str | None
) -> tuple[bytes, Usage]:
    """Gemini's PCM, wrapped as WAV. An answer without audio gives a WAV without samples,
    which the caller can't decode."""
    from google.genai import types

    config = types.GenerateContentConfig(
        response_modalities=["AUDIO"],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            )
        ),
    )
    prompt = f"{instructions}: {text}" if instructions else text
    response = _google(spec).models.generate_content(
        model=spec.model, contents=prompt, config=config
    )
    content = response.candidates[0].content if response.candidates else None
    blobs = [p.inline_data for p in (content.parts if content else None) or [] if p.inline_data]
    pcm = b"".join(blob.data or b"" for blob in blobs)
    rate = _PCM_RATE.search(blobs[0].mime_type or "") if blobs else None
    usage = _gemini_usage(response.usage_metadata)
    return _wav(pcm, int(rate.group(1)) if rate else GEMINI_PCM_RATE), usage


def _wav(pcm: bytes, rate: int) -> bytes:
    """16-bit mono PCM as a WAV file."""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm)
    return buffer.getvalue()


def _gemini_usage(meta: Any) -> Usage:
    """Gemini's token counts; thinking tokens bill as output."""
    if meta is None:
        return Usage()

    def audio(details: Any) -> int:
        return sum(d.token_count or 0 for d in details or [] if d.modality == "AUDIO")

    return Usage(
        input_tokens=meta.prompt_token_count or 0,
        output_tokens=(meta.candidates_token_count or 0) + (meta.thoughts_token_count or 0),
        cache_read_tokens=meta.cached_content_token_count or 0,
        input_audio_tokens=audio(meta.prompt_tokens_details),
        output_audio_tokens=audio(meta.candidates_tokens_details),
    )


def _failed(exc: Exception, spec: ModelSpec, started: float) -> CallFailed:
    known = _as_llmfy(exc, spec.kind)
    return CallFailed(
        public_message(known, secret_values(spec.secret)),
        Usage(),
        _since(started),
        retryable=retryable(known),
        rate_limited=rate_limited(known),
        unreachable=unreachable(known),
        retry_after=retry_after(known),
    )


def _as_llmfy(exc: Exception, kind: str) -> BaseException:
    """An SDK error as the llmfy error llmfy raises for it in a text call, which is what
    app/llm/errors.py reads; anything else as it is."""
    from llmfy.exception.exception_handler import handle_google_error, handle_openai_error

    if kind == "google":
        from google.genai import errors

        known = handle_google_error(exc) if isinstance(exc, errors.APIError) else None
    else:
        import openai

        known = handle_openai_error(exc) if isinstance(exc, openai.APIError) else None
    if known is None:
        return exc
    known.__cause__ = exc
    return known
