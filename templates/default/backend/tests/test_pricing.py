import pytest
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.llm.backends import Usage
from app.services import pricing
from tests.conftest import MODELS_DEV, add_provider

GATEWAY = {
    "gateway-test": {
        "id": "gateway-test",
        "models": {"gpt-test-mini": {"id": "gpt-test-mini", "cost": {"input": 0.3, "output": 2.4}}},
    }
}


def catalogs(database: str) -> set[str]:
    with transaction(database) as db:
        return {row["catalog_id"] for row in pricing.list_catalogs(db)}


@pytest.fixture()
def priced(database: str) -> str:
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)
    return database


def test_sync_keeps_manual_overrides(priced: str) -> None:
    with transaction(priced) as db:
        pricing.set_manual_price(db, "openai", "gpt-test-mini", {"input": 9.0, "output": 9.0})
        result = pricing.sync_catalog(db, MODELS_DEV)
        rates = pricing.find_rates(db, "openai", "gpt-test-mini")
    assert result["manual_kept"] == 1
    assert rates and rates.source == "manual" and rates.input == 9.0


def test_a_sync_is_one_insert_on_mysql(mysql_database: str) -> None:
    """Not one a row: each would wait for the server while the old rows stay locked."""

    def inserts() -> int:
        return int(db.execute("SHOW SESSION STATUS LIKE 'Com_insert'").fetchone()["Value"])

    with transaction(mysql_database) as db:
        pricing.sync_catalog(db, MODELS_DEV)
        pricing.set_manual_price(db, "openai", "gpt-test-mini", {"input": 9.0, "output": 9.0})
        pricing.delete_prices(db, [("anthropic", "claude-test")])
        before = inserts()
        result = pricing.sync_catalog(db, MODELS_DEV)
        assert inserts() - before == 1
        assert result == {"models": 2, "catalogs": 2, "manual_kept": 1}
        manual = pricing.find_rates(db, "openai", "gpt-test-mini")
        fresh = pricing.find_rates(db, "amazon-bedrock", "anthropic.claude-test-v1:0")
        assert pricing.find_rates(db, "anthropic", "claude-test") is None
    assert manual and (manual.source, manual.input) == ("manual", 9.0)
    assert fresh and (fresh.source, fresh.input, fresh.output) == ("models.dev", 1.1, 5.5)


def test_sync_loads_only_the_providers_catalogs(database: str) -> None:
    with transaction(database) as db:
        pricing.sync_catalog(db, {**MODELS_DEV, **GATEWAY})
    assert catalogs(database) == {"openai", "anthropic", "amazon-bedrock"}


def test_saving_a_provider_loads_the_catalogs_not_loaded_yet(
    client: TestClient, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pricing, "fetch_catalog", lambda url=None: {**MODELS_DEV, **GATEWAY})
    add_provider(client)
    assert catalogs(database) == {"openai", "anthropic", "amazon-bedrock"}


def test_prices_come_only_from_the_providers_catalogs(client: TestClient) -> None:
    provider = {"name": "Gateway", "kind": "openai", "catalog_id": "gateway-test"}
    assert client.post("/api/providers", json=provider).status_code == 422
    price = {"catalog_id": "gateway-test", "model_id": "x", "input": 1.0, "output": 1.0}
    assert client.put("/api/models/manual", json=price).status_code == 422


def test_a_provider_saves_when_prices_cannot_download(client: TestClient, database: str) -> None:
    add_provider(client, catalog_id="openai")  # conftest keeps models.dev offline
    assert catalogs(database) == set()


def test_lookup_fallbacks(priced: str) -> None:
    with transaction(priced) as db:
        # Bedrock cross-region inference profile → base model id
        assert pricing.find_rates(db, "amazon-bedrock", "us.anthropic.claude-test-v1:0")
        # OpenAI-compatible gateway with no catalog → first-party price
        assert pricing.find_rates(db, "", "gpt-test-mini").catalog_id == "openai"
        # vendor/model style ids
        assert pricing.find_rates(db, "openrouter", "openai/gpt-test-mini")
        assert pricing.find_rates(db, "openai", "unknown-model") is None


def test_a_model_id_in_several_catalogs_is_billed_at_its_vendors_price(database: str) -> None:
    resold = {"models": {"gpt-test-mini": {"cost": {"input": 9.0, "output": 9.0}}}}
    with transaction(database) as db:
        pricing.sync_catalog(db, {**MODELS_DEV, "azure": resold})
        assert pricing.find_rates(db, "", "gpt-test-mini").catalog_id == "openai"
        assert pricing.find_rates(db, "azure", "gpt-test-mini").input == 9.0


def test_cost_bills_cache_and_tiers(priced: str) -> None:
    with transaction(priced) as db:
        mini = pricing.find_rates(db, "openai", "gpt-test-mini")
        claude = pricing.find_rates(db, "anthropic", "claude-test")
    # 1M input of which 400k cached, 100k output
    usage = Usage(input_tokens=1_000_000, output_tokens=100_000, cache_read_tokens=400_000)
    assert pricing.cost_usd(mini, usage) == pytest.approx(0.6 * 0.25 + 0.4 * 0.025 + 0.1 * 2.0)
    small = Usage(input_tokens=100_000, output_tokens=1000)
    big = Usage(input_tokens=300_000, output_tokens=1000)
    assert pricing.cost_usd(claude, small) == pytest.approx(0.1 * 1.0 + 0.001 * 5.0)
    assert pricing.cost_usd(claude, big) == pytest.approx(0.3 * 2.0 + 0.001 * 10.0)
    assert pricing.cost_usd(None, small) is None


def test_tiers_from_models_dev_are_checked_like_the_base_rates(database: str) -> None:
    tiers = [
        {"input": 3.0, "cache_read": float("inf"), "tier": {"size": 100_000}, "extra": [1]},
        # A text rate is dropped (cost math would repeat it); the valid one stays.
        {"input": "x" * 10_000, "output": 10.0, "tier": {"type": "context", "size": 200_000}},
        {"input": -1.0, "output": [9], "tier": {"size": 50_000}},  # no usable rate
        {"input": 7.0, "tier": {"size": "300000"}},
        {"input": 7.0, "tier": {"size": -5}},
        {"input": 7.0, "tier": {"size": True}},
        {"input": 7.0, "tier": {"size": 1.5}},
        {"input": 7.0, "tier": 300_000},
        {"input": 7.0},
        "not a tier",
    ]
    model = {"cost": {"input": 1.0, "output": 5.0, "tiers": tiers}}
    data = {"anthropic": {"models": {"claude-tiered": model, "broken": {"cost": "free"}}}}
    with transaction(database) as db:
        pricing.sync_catalog(db, data)
        rates = pricing.find_rates(db, "anthropic", "claude-tiered")
        assert pricing.find_rates(db, "anthropic", "broken") is None
    assert rates and rates.tiers == (
        {"input": 3.0, "tier": {"size": 100_000}},
        {"output": 10.0, "tier": {"type": "context", "size": 200_000}},
    )
    usage = Usage(input_tokens=300_000, output_tokens=1000)
    assert pricing.cost_usd(rates, usage) == pytest.approx(0.3 * 3.0 + 0.001 * 10.0)


def test_cost_ignores_stored_tier_values_that_are_not_rates() -> None:
    # A row saved before the sync checked tiers: only finite non-negative numbers count.
    rates = pricing.Rates(
        "c",
        "m",
        input=1.0,
        output=5.0,
        tiers=(
            {"input": "x" * 10_000, "output": -3.0, "tier": {"size": 1}},
            {"input": float("inf"), "output": float("nan"), "tier": {"size": 2}},
            {"input": 9.0, "tier": {"size": "3"}},
            {"input": 9.0, "tier": {"size": float("inf")}},
            {"input": 9.0, "tier": {"size": 10**400}},
            {"input": 9.0, "tier": "big"},
            {"cache_read": 0.5, "tier": {"size": 10.0}},
        ),
    )
    usage = Usage(input_tokens=100_000, output_tokens=1000, cache_read_tokens=50_000)
    assert pricing.cost_usd(rates, usage) == pytest.approx(0.05 * 1.0 + 0.05 * 0.5 + 0.001 * 5.0)
    row = {k: None for k in ("input", "output", "cache_read", "cache_write", "output_limit")}
    row |= {"catalog_id": "c", "model_id": "m", "source": "models.dev", "tiers": '{"a": 1}'}
    assert pricing._rates(row).tiers == ()


def test_a_huge_rate_never_makes_the_cost_infinite(database: str) -> None:
    # 100k tokens at 1e308 USD per 1M is inf: MySQL refuses it, after the call is billed.
    tiers = [
        {"input": 1e308, "tier": {"size": 1}},  # no usable rate left: dropped
        {"output": 1e308, "cache_read": 0.5, "tier": {"size": 2}},
    ]
    huge_tier = {"cost": {"input": 1.0, "output": 5.0, "cache_write": 1e308, "tiers": tiers}}
    huge_base = {"cost": {"input": 1e308, "output": 5.0}}
    data = {"anthropic": {"models": {"huge-tier": huge_tier, "huge-base": huge_base}}}
    with transaction(database) as db:
        pricing.sync_catalog(db, data)
        assert pricing.find_rates(db, "anthropic", "huge-base") is None
        rates = pricing.find_rates(db, "anthropic", "huge-tier")
    assert rates and rates.cache_write is None
    assert rates.tiers == ({"cache_read": 0.5, "tier": {"size": 2}},)
    usage = Usage(input_tokens=100_000, output_tokens=1000)
    cached = Usage(input_tokens=100_000, output_tokens=1000, cache_read_tokens=50_000)
    assert pricing.cost_usd(rates, cached) == pytest.approx(0.05 * 1.0 + 0.05 * 0.5 + 0.001 * 5.0)

    # Rows stored before the sync bounded rates: a tier rate past MAX_RATE is ignored, a
    # base one leaves the model unpriced.
    tier = {"input": 1e308, "output": 1e308, "tier": {"size": 1}}
    stored = pricing.Rates("c", "m", input=1.0, output=5.0, tiers=(tier,))
    assert pricing.cost_usd(stored, usage) == pytest.approx(0.1 * 1.0 + 0.001 * 5.0)
    for base in ({"input": 1e308, "output": 5.0}, {"input": 1.0, "output": 1e308}):
        assert pricing.cost_usd(pricing.Rates("c", "m", **base), usage) is None
    # Rates within the bound, but a total no float holds: unpriced, never inf.
    bound = pricing.Rates("c", "m", input=pricing.MAX_RATE, output=pricing.MAX_RATE)
    assert pricing.cost_usd(bound, Usage(input_tokens=1_000_000, output_tokens=1)) == 100_000.1
    assert pricing.cost_usd(bound, Usage(input_tokens=10**305)) is None


# ── audio, image input and other units ───────────────────────────────────────

V2 = {
    "openai": {
        "whisper-1": {"cost": {"audio": {"input": {"unit": "minute", "price": 0.006}}}},
        "tts-1": {"cost": {"text": {"input": {"unit": "character", "price": 15}}}},
        "gpt-test-transcribe": {
            "cost": {
                "text": {"input": {"price": 2.5}, "output": {"price": 10}},
                "audio": {"input": {"price": 2.5}},
            }
        },
        "gpt-test-image": {
            "cost": {
                "text": {"input": {"price": 5, "cache": {"read": 1.25}}},
                "image": {"input": {"price": 8}, "output": {"price": 30}},
            }
        },
        "gpt-test-mini": {"cost": {"image": {"input": {"price": 0.5}}}},
        "per-second": {"cost": {"audio": {"input": {"unit": "second", "price": 0.0002}}}},
        "nothing": {"cost": {"web_search": {"price": 14}}},
        "broken": {"cost": {"audio": {"input": {"unit": "minute", "price": "free"}}}},
    },
    "not-in-use": {"whisper-1": {"cost": {"audio": {"input": {"unit": "minute", "price": 9}}}}},
}


@pytest.fixture()
def media_priced(database: str) -> str:
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV, units=V2)
    return database


def test_v2_adds_unit_rates_and_the_models_only_it_lists(media_priced: str) -> None:
    with transaction(media_priced) as db:
        whisper = pricing.find_rates(db, "openai", "whisper-1")
        tts = pricing.find_rates(db, "openai", "tts-1")
        image = pricing.find_rates(db, "openai", "gpt-test-image")
        mini = pricing.find_rates(db, "openai", "gpt-test-mini")
        seconds = pricing.find_rates(db, "openai", "per-second")
        assert pricing.find_rates(db, "openai", "nothing") is None
        assert pricing.find_rates(db, "openai", "broken") is None
        assert "not-in-use" not in {row["catalog_id"] for row in pricing.list_catalogs(db)}
    assert whisper and whisper.units == {"audio_minute": 0.006} and whisper.input is None
    assert tts and tts.units == {"characters": 15}
    assert image and (image.input, image.output, image.cache_read) == (5, None, 1.25)
    assert image.units == {"input_image": 8}
    # api.json's own token rates stay; v2 only adds what it lacked.
    assert mini and (mini.input, mini.output) == (0.25, 2.0) and mini.units == {"input_image": 0.5}
    assert seconds and seconds.units["audio_minute"] == pytest.approx(0.012)


def test_unit_costs(media_priced: str) -> None:
    with transaction(media_priced) as db:
        whisper = pricing.find_rates(db, "openai", "whisper-1")
        tts = pricing.find_rates(db, "openai", "tts-1")
        mini = pricing.find_rates(db, "openai", "gpt-test-mini")
        transcribe = pricing.find_rates(db, "openai", "gpt-test-transcribe")
    assert pricing.cost_usd(whisper, Usage(audio_seconds=90)) == pytest.approx(0.009)
    assert pricing.cost_usd(tts, Usage(characters=2000)) == pytest.approx(0.03)
    # Billed by a unit the rates lack: unpriced, never a partial sum.
    assert pricing.cost_usd(whisper, Usage(characters=10)) is None
    assert pricing.cost_usd(mini, Usage(audio_seconds=1)) is None
    assert pricing.cost_usd(whisper, Usage(input_tokens=10)) is None  # no token rates
    # Image and audio tokens at their own rate; without one, at the text rate of their side.
    usage = Usage(input_tokens=1_000_000, output_tokens=1_000_000, input_image_tokens=400_000)
    assert pricing.cost_usd(mini, usage) == pytest.approx(0.6 * 0.25 + 0.4 * 0.5 + 1 * 2.0)
    heard = Usage(input_tokens=1_000_000, output_tokens=0, input_audio_tokens=1_000_000)
    assert pricing.cost_usd(transcribe, heard) == pytest.approx(2.5)
    spoken = Usage(input_tokens=1_000_000, output_tokens=1_000_000, output_audio_tokens=1_000_000)
    assert pricing.cost_usd(mini, spoken) == pytest.approx(0.25 + 2.0)
    assert pricing.cost_usd(mini, Usage()) == 0  # priced, nothing billed


def test_usage_adds_up_and_reports_tokens_as_before() -> None:
    total = Usage(10, 5, input_audio_tokens=4, audio_seconds=1.5) + Usage(1, 1, characters=2)
    assert total == Usage(11, 6, input_audio_tokens=4, audio_seconds=1.5, characters=2)
    assert total.tokens() == {
        "input_tokens": 11,
        "output_tokens": 6,
        "cache_read_tokens": 0,
        "cache_write_tokens": 0,
        "total_tokens": 17,
    }
    assert total.detail() == {"input_audio_tokens": 4}


def test_a_manual_price_can_be_per_unit(client: TestClient, database: str) -> None:
    body = {"catalog_id": "openai", "model_id": "my-whisper", "units": {"audio_minute": 0.01}}
    saved = client.put("/api/models/manual", json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()[0]["unit_rates"] == {"audio_minute": 0.01}
    assert saved.json()[0]["input"] is None
    with transaction(database) as db:
        rates = pricing.find_rates(db, "openai", "my-whisper")
    assert pricing.cost_usd(rates, Usage(audio_seconds=60)) == pytest.approx(0.01)

    for wrong in (
        {"catalog_id": "openai", "model_id": "x"},  # no price at all
        {"catalog_id": "openai", "model_id": "x", "input": 1.0},  # input without output
        {"catalog_id": "openai", "model_id": "x", "units": {"audio_minute": -1}},
        {"catalog_id": "openai", "model_id": "x", "units": {"per_day": 1}},
    ):
        assert client.put("/api/models/manual", json=wrong).status_code == 422, wrong


def test_v2_downloads_are_best_effort(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    from app.services import pricing as real

    monkeypatch.undo()  # the real fetch_units, not the offline stand-in
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        if "openai" in request.url.path:
            return httpx.Response(200, json={"models": {"whisper-1": {"cost": {}}}})
        return httpx.Response(500)

    original = httpx.Client

    def client(*args, **kwargs):
        return original(*args, transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(httpx, "Client", client)
    found = real.fetch_units({"openai", "google"}, url="https://v2.test/{catalog}.json")
    assert found == {"openai": {"whisper-1": {"cost": {}}}}
    assert sorted(asked) == ["/google.json", "/openai.json"]
    assert real.fetch_units({"openai"}, url="") == {}


def test_a_providers_models_carry_the_facts_and_prices_they_are_billed_at(
    client: TestClient, priced: str
) -> None:
    listed = ["gpt-test-mini", "openai/claude-test", "made-up"]
    provider = add_provider(client, models=listed, catalog_id="openai")
    response = client.get(f"/api/providers/{provider['id']}/models")
    assert response.status_code == 200, response.text
    assert response.json() == [
        {
            "id": "gpt-test-mini",
            "name": "GPT Test Mini",
            "context": 400000,
            "input": 0.25,
            "output": 2.0,
            "reasoning": True,  # it takes a reasoning effort
        },
        # Not in its own catalog: billed at the first-party price, as find_rates does.
        {
            "id": "openai/claude-test",
            "name": "Claude Test",
            "context": 1000000,
            "input": 1.0,
            "output": 5.0,
            "reasoning": False,  # its catalog row says nothing of reasoning
        },
        {
            "id": "made-up",
            "name": None,
            "context": None,
            "input": None,
            "output": None,
            "reasoning": False,
        },
    ]
    with transaction(priced) as db:
        for model in listed:
            rates = pricing.find_rates(db, "openai", model)
            described = pricing.describe_models(db, "openai", [model])[0]
            assert (described["input"], described["output"]) == (
                (rates.input, rates.output) if rates else (None, None)
            )


def test_an_unknown_providers_models_are_not_found(client: TestClient) -> None:
    assert client.get("/api/providers/nope/models").status_code == 404


def test_a_deleted_model_bills_nothing_and_stays_deleted_through_a_sync(
    client: TestClient, database: str
) -> None:
    with transaction(database) as db:
        pricing.sync_catalog(db, MODELS_DEV)
    key = {"catalog_id": "anthropic", "model_id": "claude-test"}
    deleted = client.post("/api/models/delete", json={"models": [key]})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json() == {"deleted": 1}
    with transaction(database) as db:
        assert pricing.find_rates(db, "anthropic", "claude-test") is None
        pricing.sync_catalog(db, MODELS_DEV)
        assert pricing.find_rates(db, "anthropic", "claude-test") is None
    listed = client.get("/api/models").json()
    assert "claude-test" not in {m["model_id"] for m in listed["models"]}
    assert listed["summary"]["deleted"] == 1
    gone = client.get("/api/models", params={"deleted": True}).json()["models"]
    assert [m["model_id"] for m in gone] == ["claude-test"]

    restored = client.post("/api/models/restore", json={"models": [key]})
    assert restored.json() == {"restored": 1}
    with transaction(database) as db:
        rates = pricing.find_rates(db, "anthropic", "claude-test")
    assert rates and rates.input == 1.0
    assert client.get("/api/models").json()["summary"]["deleted"] == 0


def test_a_deleted_manual_price_does_not_bring_back_the_catalogs(priced: str) -> None:
    with transaction(priced) as db:
        pricing.set_manual_price(db, "openai", "gpt-test-mini", {"input": 9.0, "output": 9.0})
        assert pricing.delete_prices(db, [("openai", "gpt-test-mini")]) == 1
        assert pricing.delete_prices(db, [("openai", "gpt-test-mini")]) == 0  # deleted already
        pricing.sync_catalog(db, MODELS_DEV)
        assert pricing.find_rates(db, "openai", "gpt-test-mini") is None
        # A new manual price is a decision to bill it again.
        pricing.set_manual_price(db, "openai", "gpt-test-mini", {"input": 1.0, "output": 2.0})
        rates = pricing.find_rates(db, "openai", "gpt-test-mini")
    assert rates and rates.input == 1.0
