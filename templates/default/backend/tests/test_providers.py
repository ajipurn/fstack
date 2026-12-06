import httpx
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.llm import backends
from app.services import pricing
from tests.conftest import MODELS_DEV, FakeOpenAI, add_provider


def test_test_connection_loads_and_caches_the_model_list(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    provider = add_provider(client, models=[])
    result = client.post(
        "/api/providers/probe",
        json={
            "provider_id": provider["id"],
            "name": provider["name"],
            "kind": "openai",
            "base_url": provider["base_url"],
        },
    ).json()
    # Sorted, embeddings dropped, and no completion was spent on it.
    assert result["ok"] and result["models"] == ["gpt-test-large", "gpt-test-mini"]
    assert fake_openai.requests == []
    saved = next(p for p in client.get("/api/providers").json() if p["id"] == provider["id"])
    assert saved["models"] == result["models"] and saved["last_test_ok"] is True
    # Refreshing the list isn't an edit: an editor opened before can still save.
    assert saved["revision"] == provider["revision"]


def test_a_draft_provider_lists_models_without_any_typed_in(
    client: TestClient, fake_openai: FakeOpenAI
) -> None:
    result = client.post(
        "/api/providers/probe",
        json={
            "name": "Draft",
            "kind": "openai",
            "base_url": "https://api.openai.test/v1",
            "api_key": "sk-test-abcdef123456",
        },
    ).json()
    assert result["ok"] and "2 models" in result["message"]


class FakeBedrock:
    def list_inference_profiles(self, **_: object) -> dict:
        return {
            "inferenceProfileSummaries": [
                {"inferenceProfileId": "us.anthropic.claude-test", "status": "ACTIVE"}
            ]
        }

    def list_foundation_models(self, **_: object) -> dict:
        return {
            "modelSummaries": [
                {"modelId": "amazon.nova-test-v1:0", "inferenceTypesSupported": ["ON_DEMAND"]},
                # Profile-only and retired models can't be called directly.
                {"modelId": "anthropic.claude-x", "inferenceTypesSupported": ["INFERENCE_PROFILE"]},
                {
                    "modelId": "old.model-v1",
                    "inferenceTypesSupported": ["ON_DEMAND"],
                    "modelLifecycle": {"status": "LEGACY"},
                },
            ]
        }


def test_bedrock_lists_inference_profiles_and_on_demand_models(monkeypatch) -> None:
    monkeypatch.setattr(backends, "_aws_client", lambda spec, service: FakeBedrock())
    spec = backends.ModelSpec(
        kind="bedrock",
        protocol="chat",
        model="",
        base_url="",
        region="us-east-1",
        secret={},
        temperature=None,
        max_tokens=16,
        timeout=5,
    )
    assert backends.model_ids(spec) == ["amazon.nova-test-v1:0", "us.anthropic.claude-test"]


# ── Cloudflare Workers AI ────────────────────────────────────────────────────

ACCOUNT = "0123456789abcdef0123456789abcdef"
WORKERS_AI = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/ai/v1"
CF_TOKEN = "cf-token-0123456789abcdef"


def http_calls(handler, monkeypatch) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    monkeypatch.setattr(
        backends,
        "_http_client",
        lambda spec: httpx.Client(transport=httpx.MockTransport(recording)),
    )
    return seen


def catalog_page(request: httpx.Request) -> httpx.Response:
    pages = {
        "1": [
            {"name": "@cf/meta/llama-test", "task": {"name": "Text Generation"}},
            {"name": "@cf/baai/bge-test", "task": {"name": "Text Embeddings"}},
        ],
        "2": [{"name": "@cf/qwen/qwen-test", "task": {"name": "Text Generation"}}],
    }
    result = pages.get(request.url.params["page"], [])
    return httpx.Response(200, json={"success": True, "errors": [], "result": result})


def test_workers_ai_lists_text_models_from_the_account_catalog(
    client: TestClient, monkeypatch
) -> None:
    monkeypatch.setattr(backends, "_WORKERS_AI_PAGE", 2)
    seen = http_calls(catalog_page, monkeypatch)
    body = {"name": "Workers AI", "kind": "openai", "base_url": WORKERS_AI, "api_key": CF_TOKEN}
    result = client.post("/api/providers/probe", json=body).json()
    assert result["ok"] and result["models"] == ["@cf/meta/llama-test", "@cf/qwen/qwen-test"]
    # Same host and account as the runs, and the page after a short one is never asked for.
    assert [str(r.url.copy_with(query=None)) for r in seen] == [
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/ai/models/search"
    ] * 2
    assert all(r.headers["authorization"] == f"Bearer {CF_TOKEN}" for r in seen)


def test_workers_ai_errors_are_shown_without_the_token(client: TestClient, monkeypatch) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        error = {"code": 10000, "message": "Authentication error"}
        return httpx.Response(401, json={"success": False, "errors": [error], "result": None})

    http_calls(refused, monkeypatch)
    body = {"name": "Workers AI", "kind": "openai", "base_url": WORKERS_AI, "api_key": CF_TOKEN}
    result = client.post("/api/providers/probe", json=body).json()
    assert result["ok"] is False and "401: Authentication error" in result["message"]
    assert result["message"].startswith("The provider rejected the credentials.")
    assert CF_TOKEN not in result["message"]

    keyless = client.post("/api/providers/probe", json={**body, "api_key": ""}).json()
    assert keyless["ok"] is False and "Enter an API key" in keyless["message"]


def test_workers_ai_needs_the_account_url(client: TestClient) -> None:
    body = {"name": "Workers AI", "kind": "openai", "api_key": CF_TOKEN}
    for url in (
        "https://api.cloudflare.com/client/v4/accounts//ai/v1",
        "https://api.cloudflare.com",
    ):
        response = client.post("/api/providers", json={**body, "base_url": url})
        assert response.status_code == 422 and "account id" in response.text


def test_workers_ai_prices_from_its_own_catalog_by_default(
    client: TestClient, database: str, monkeypatch
) -> None:
    cloudflare = {
        "cloudflare-workers-ai": {
            "id": "cloudflare-workers-ai",
            "models": {
                "@cf/meta/llama-test": {
                    "id": "@cf/meta/llama-test",
                    "cost": {"input": 0.3, "output": 0.6},
                }
            },
        }
    }
    monkeypatch.setattr(pricing, "fetch_catalog", lambda url=None: {**MODELS_DEV, **cloudflare})
    provider = add_provider(client, name="Workers AI", base_url=WORKERS_AI, catalog_id="")
    assert provider["catalog_id"] == "cloudflare-workers-ai"
    with transaction(database) as db:
        assert pricing.find_rates(db, "cloudflare-workers-ai", "@cf/meta/llama-test").input == 0.3


# ── Microsoft Foundry ────────────────────────────────────────────────────────

FOUNDRY = "https://contoso-ai.openai.azure.com/openai/v1"
FOUNDRY_CLAUDE = "https://contoso-ai.services.ai.azure.com/anthropic"
AZURE_KEY = "azure-key-0123456789abcdef"


def base_models(request: httpx.Request) -> httpx.Response:
    """The resource's catalog: what it could deploy, not its deployments."""
    return httpx.Response(200, json={"object": "list", "data": [{"id": "gpt-4o-base"}]})


def test_foundry_keeps_the_typed_deployments_once_the_key_works(
    client: TestClient, monkeypatch
) -> None:
    seen = http_calls(base_models, monkeypatch)
    body = {
        "name": "Foundry",
        "kind": "openai",
        "base_url": FOUNDRY,
        "api_key": AZURE_KEY,
        "models": ["gpt-5.4-mini", "DeepSeek-V3.1"],
    }
    result = client.post("/api/providers/probe", json=body).json()
    assert result["ok"] and result["models"] == ["DeepSeek-V3.1", "gpt-5.4-mini"]
    assert "2 deployments" in result["message"]
    assert [str(r.url) for r in seen] == [f"{FOUNDRY}/models"]
    assert seen[0].headers["api-key"] == AZURE_KEY

    none = client.post("/api/providers/probe", json={**body, "models": []}).json()
    assert none["ok"] and none["models"] == [] and "no deployments entered" in none["message"]


def test_claude_in_foundry_checks_the_key_on_its_own_resource(
    client: TestClient, monkeypatch
) -> None:
    seen = http_calls(base_models, monkeypatch)
    body = {
        "name": "Claude on Foundry",
        "kind": "anthropic",
        "base_url": FOUNDRY_CLAUDE,
        "api_key": AZURE_KEY,
        "models": ["claude-sonnet-5-5"],
    }
    result = client.post("/api/providers/probe", json=body).json()
    assert result["ok"] and result["models"] == ["claude-sonnet-5-5"]
    assert [str(r.url) for r in seen] == [
        "https://contoso-ai.services.ai.azure.com/openai/v1/models"
    ]


def test_foundry_errors_are_shown_without_the_key(client: TestClient, monkeypatch) -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        message = f"Access denied due to invalid subscription key {AZURE_KEY}."
        return httpx.Response(401, json={"error": {"code": "401", "message": message}})

    http_calls(refused, monkeypatch)
    body = {"name": "Foundry", "kind": "openai", "base_url": FOUNDRY, "api_key": AZURE_KEY}
    result = client.post("/api/providers/probe", json=body).json()
    assert result["ok"] is False and "Foundry answered 401: Access denied" in result["message"]
    assert result["message"].startswith("The provider rejected the credentials.")
    assert AZURE_KEY not in result["message"]

    keyless = client.post("/api/providers/probe", json={**body, "api_key": ""}).json()
    assert keyless["ok"] is False and "Enter an API key" in keyless["message"]


def test_foundry_needs_its_documented_urls(client: TestClient) -> None:
    for kind, url, hint in (
        ("openai", "https://contoso-ai.openai.azure.com", "openai.azure.com/openai/v1"),
        ("openai", "https://contoso-ai.openai.azure.com/openai/deployments/gpt", "/openai/v1"),
        ("openai", "https://contoso-ai.cognitiveservices.azure.com/openai/v1", "/openai/v1"),
        ("anthropic", "https://contoso-ai.services.ai.azure.com/anthropic/v1", "/anthropic"),
        ("anthropic", "https://contoso-ai.openai.azure.com/anthropic", "/anthropic"),
    ):
        body = {"name": "Foundry", "kind": kind, "base_url": url, "api_key": AZURE_KEY}
        response = client.post("/api/providers", json=body)
        assert response.status_code == 422 and hint in response.text, url
    services = "https://contoso-ai.services.ai.azure.com/openai/v1"
    assert add_provider(client, name="Foundry", base_url=services)["base_url"] == services


def test_foundry_runs_on_the_deployment_and_prices_from_azure(
    client: TestClient, database: str, fake_openai: FakeOpenAI, monkeypatch
) -> None:
    azure = {"azure": {"id": "azure", "models": {"gpt-5.4-mini": {"id": "gpt-5.4-mini"}}}}
    azure["azure"]["models"]["gpt-5.4-mini"]["cost"] = {"input": 0.4, "output": 1.6}
    monkeypatch.setattr(pricing, "fetch_catalog", lambda url=None: {**MODELS_DEV, **azure})
    provider = add_provider(
        client, name="Foundry", base_url=FOUNDRY, catalog_id="", models=["gpt-5.4-mini"]
    )
    assert provider["catalog_id"] == "azure"
    body = {
        "prompt_key": "rewrite",
        "variables": {"text": "hi", "tone": "calm"},
        "provider_id": "Foundry",
        "model": "gpt-5.4-mini",
    }
    response = client.post("/api/runs", json=body)
    assert response.status_code == 200, response.text
    assert fake_openai.requests[-1]["model"] == "gpt-5.4-mini"  # the deployment name
    with transaction(database) as db:
        assert pricing.find_rates(db, "azure", "gpt-5.4-mini").input == 0.4


# ── media model lists ────────────────────────────────────────────────────────


def test_a_test_lists_the_models_each_media_capability_can_use(
    client: TestClient, fake_openai: FakeOpenAI, monkeypatch
) -> None:
    monkeypatch.setattr(
        FakeOpenAI,
        "catalog",
        (
            "gpt-test-mini",
            "whisper-1",
            "gpt-test-transcribe",
            "tts-1",
            "gpt-test-mini-tts",
            "gpt-image-test",
            "dall-e-3",
            "gpt-realtime-whisper",
            "gpt-test-realtime",
        ),
    )
    provider = add_provider(client, models=[])
    assert provider["media_models"] == {"transcribe": [], "speech": [], "image": []}
    assert provider["media_support"] == {"transcribe": None, "speech": None, "image": None}
    result = client.post(
        "/api/providers/probe",
        json={
            "provider_id": provider["id"],
            "name": "OpenAI",
            "kind": "openai",
            "base_url": provider["base_url"],
        },
    ).json()
    assert result["models"] == ["gpt-test-mini"]
    assert result["media_models"] == {
        "transcribe": ["gpt-test-transcribe", "whisper-1"],
        "speech": ["gpt-test-mini-tts", "tts-1"],
        "image": ["dall-e-3", "gpt-image-test"],
    }
    saved = next(p for p in client.get("/api/providers").json() if p["id"] == provider["id"])
    assert saved["media_models"] == result["media_models"]


class GeminiModel:
    def __init__(self, name: str, *actions: str) -> None:
        self.name = f"models/{name}"
        self.supported_actions = list(actions)


def test_gemini_text_and_media_models_are_told_apart() -> None:
    text, media = backends._google_listing(
        [
            GeminiModel("gemini-test-flash", "generateContent"),
            GeminiModel("gemini-test-flash-tts", "generateContent"),
            GeminiModel("gemini-test-flash-image", "generateContent"),
            GeminiModel("gemini-test-transcribe", "generateContent"),
            GeminiModel("gemini-test-live", "bidiGenerateContent"),
            GeminiModel("imagen-test", "predict"),
            GeminiModel("text-embedding-test", "embedContent"),
        ]
    )
    assert text == ["gemini-test-flash"]
    assert media == {
        "transcribe": ["gemini-test-flash", "gemini-test-transcribe"],
        "speech": ["gemini-test-flash-tts"],
        "image": ["gemini-test-flash-image", "imagen-test"],
    }


def test_providers_say_which_media_they_can_do(client: TestClient) -> None:
    from app.llm import media

    assert media.supports("openai", "https://api.openai.com/v1", "image")
    assert media.supports("google", "", "speech")
    assert not media.supports("anthropic", "", "transcribe")
    assert "Bedrock" in (media.why_not("bedrock", "", "image") or "")
    assert "Workers AI" in (media.why_not("openai", WORKERS_AI, "speech") or "")
    assert "OpenAI v1" in (
        media.why_not("anthropic", "https://res.services.ai.azure.com/anthropic", "image") or ""
    )
    claude = add_provider(client, name="Claude", kind="anthropic", base_url="", catalog_id="")
    assert all(claude["media_support"].values())
