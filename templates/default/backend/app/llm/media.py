"""Transcription, speech and images: what llmfy doesn't do, through the providers' own SDKs.

The one module besides backends.py that knows SDK specifics. `supports` says which
provider can do which; anything else is refused before a request goes out.
"""

from app.llm.backends import IMAGE, MEDIA, SPEECH, TRANSCRIBE, WORKERS_AI_URL, foundry_root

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
