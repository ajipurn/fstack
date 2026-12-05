import pytest
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.llm.backends import Usage, usage_from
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


def test_sync_loads_only_catalogs_in_use(database: str) -> None:
    with transaction(database) as db:
        pricing.sync_catalog(db, {**MODELS_DEV, **GATEWAY})
    assert catalogs(database) == {"openai", "anthropic", "amazon-bedrock"}


def test_saving_a_provider_loads_its_catalog(
    client: TestClient, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pricing, "fetch_catalog", lambda url=None: {**MODELS_DEV, **GATEWAY})
    add_provider(client, name="Gateway", catalog_id="gateway-test")
    assert catalogs(database) == {"openai", "anthropic", "amazon-bedrock", "gateway-test"}
    with transaction(database) as db:
        assert pricing.find_rates(db, "gateway-test", "gpt-test-mini").input == 0.3

    # A full sync after the provider is gone drops its catalog.
    provider_id = client.get("/api/providers").json()[0]["id"]
    assert client.delete(f"/api/providers/{provider_id}").status_code == 204
    assert client.post("/api/models/sync").status_code == 200
    assert catalogs(database) == {"openai", "anthropic", "amazon-bedrock"}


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


def test_usage_normalisation_per_backend() -> None:
    details = [{"input_tokens": 100, "output_tokens": 10, "cache_read_tokens": 50}]
    # OpenAI/Google already include cached tokens in input_tokens
    assert usage_from(details, "openai").input_tokens == 100
    # Anthropic/Bedrock report them separately
    assert usage_from(details, "anthropic").input_tokens == 150
