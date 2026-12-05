"""Model prices from models.dev (USD per 1M tokens) and per-call cost.

`master_model_prices` holds only the catalogs in use: the first-party ones (the fallback
for gateways and "best match" providers) plus each provider's own. `uv run tasks.py
prices` (or the Models page) refreshes them; saving a provider brings in its catalog
when it isn't loaded yet. Rows with source='manual' are yours and never overwritten.
Cost is computed once, at call time, and stored on trans_llm_calls with the rates used —
history never re-prices.
"""

import math
import re
from dataclasses import asdict, dataclass
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.exceptions import ProviderError, Unprocessable
from app.core.utils import dumps, loads, stamp
from app.db.session import Connection
from app.llm.backends import Usage, default_catalog

FIRST_PARTY = ("openai", "anthropic", "google", "amazon-bedrock", "cloudflare-workers-ai")
RATE_KEYS = ("input", "output", "cache_read", "cache_write")
# USD per 1M tokens. A manual price (`ManualPrice`) allows the same; no model costs near it,
# and a bound keeps each cost, and the usage summary's SUM of them, finite.
MAX_RATE = 100_000.0
_BEDROCK_PROFILE = re.compile(r"^(?:us|eu|apac|au|ca|jp|global|us-gov)\.")


@dataclass(frozen=True)
class Rates:
    catalog_id: str
    model_id: str
    input: float | None
    output: float | None
    cache_read: float | None = None
    cache_write: float | None = None
    tiers: tuple[dict[str, Any], ...] = ()
    source: str = "models.dev"
    output_limit: int | None = None  # the model's max output tokens, when known

    @property
    def priced(self) -> bool:
        return self.input is not None and self.output is not None

    def snapshot(self) -> dict[str, Any]:
        data = asdict(self)
        data["tiers"] = list(self.tiers)
        return data


def _rates(row: dict[str, Any]) -> Rates:
    tiers = loads(row["tiers"], [])
    return Rates(
        catalog_id=row["catalog_id"],
        model_id=row["model_id"],
        input=row["input"],
        output=row["output"],
        cache_read=row["cache_read"],
        cache_write=row["cache_write"],
        tiers=tuple(t for t in tiers if isinstance(t, dict)) if isinstance(tiers, list) else (),
        source=row["source"],
        output_limit=row["output_limit"],
    )


def find_rates(db: Connection, catalog_id: str, model: str) -> Rates | None:
    """Exact match first, then progressively looser matches. None = unpriced."""
    candidates = [(catalog_id, model)]
    stripped = _BEDROCK_PROFILE.sub("", model)
    if stripped != model:
        candidates.append((catalog_id, stripped))
    for catalog, model_id in candidates:
        if not catalog:
            continue
        row = db.execute(
            "SELECT * FROM master_model_prices WHERE catalog_id=? AND model_id=?",
            (catalog, model_id),
        ).fetchone()
        if row and row["input"] is not None:
            return _rates(row)
    # Same model id published by a first-party catalog (e.g. a proxy serving gpt-5.4),
    # or the id after the vendor prefix ("openai/gpt-5.4" on OpenRouter-style gateways).
    names = {stripped, stripped.rsplit("/", 1)[-1]}
    rows = [
        row
        for name in names
        for row in db.execute(
            "SELECT * FROM master_model_prices WHERE model_id=? AND input IS NOT NULL", (name,)
        ).fetchall()
    ]
    rows.sort(key=lambda r: (r["catalog_id"] not in FIRST_PARTY, r["catalog_id"]))
    return _rates(rows[0]) if rows else None


def _tier(rates: Rates, input_tokens: int) -> dict[str, Any]:
    """The rates of the largest tier the call passes. A size that is not a finite
    non-negative number, or a rate `_rate` refuses, is ignored (a stored row may predate
    the sync's checks)."""
    chosen = {key: _rate(getattr(rates, key)) for key in RATE_KEYS}
    best = 0.0
    for tier in rates.tiers:
        bound = tier.get("tier")
        size = _number(bound.get("size")) if isinstance(bound, dict) else None
        if size is not None and input_tokens > size > best:
            best = size
            for key in RATE_KEYS:
                rate = _rate(tier.get(key))
                if rate is not None:
                    chosen[key] = rate
    return chosen


def cost_usd(rates: Rates | None, usage: Usage) -> float | None:
    """USD for one call, None = unpriced. Cache tokens bill at their own rate (input rate
    if unknown)."""
    if rates is None or not rates.priced:
        return None
    price = _tier(rates, usage.input_tokens)
    if price["input"] is None or price["output"] is None:
        return None
    per = 1_000_000
    read_rate = price["cache_read"] if price["cache_read"] is not None else price["input"]
    write_rate = price["cache_write"] if price["cache_write"] is not None else price["input"]
    uncached = max(0, usage.input_tokens - usage.cache_read_tokens - usage.cache_write_tokens)
    total = (
        uncached * price["input"]
        + usage.cache_read_tokens * read_rate
        + usage.cache_write_tokens * write_rate
        + usage.output_tokens * price["output"]
    ) / per
    # Unpriced rather than inf: MySQL refuses inf, and JSON responses can't carry it.
    return round(total, 10) if math.isfinite(total) else None


# ── models.dev sync ──────────────────────────────────────────────────────────


def fetch_catalog(url: str | None = None) -> dict[str, Any]:
    url = url or get_settings().models_dev_url
    try:
        response = httpx.get(url, timeout=httpx.Timeout(30, connect=10), follow_redirects=True)
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise ProviderError(f"Could not download prices from {url}: {exc}") from exc
    if not isinstance(data, dict):
        raise ProviderError("models.dev returned an unexpected payload.")
    return data


def _number(value: Any) -> float | None:
    """A finite, non-negative number from models.dev (a tier size, or a rate through
    `_rate`), else None."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    try:
        number = float(value)
    except OverflowError:  # an int too large for a float
        return None
    return number if math.isfinite(number) and number >= 0 else None


def _rate(value: Any) -> float | None:
    """A price per 1M tokens: what `_number` accepts, up to MAX_RATE."""
    number = _number(value)
    return number if number is not None and number <= MAX_RATE else None


def _tiers(raw: Any) -> list[dict[str, Any]]:
    """Context-size tiers, checked like the base rates: each kept tier has a whole-number
    size and only the rates `_rate` accepts. Anything else models.dev sends is dropped."""
    kept = []
    for tier in raw if isinstance(raw, list) else []:
        bound = tier.get("tier") if isinstance(tier, dict) else None
        size = bound.get("size") if isinstance(bound, dict) else None
        if isinstance(size, bool) or not isinstance(size, int) or _number(size) is None:
            continue
        rates = {k: number for k in RATE_KEYS if (number := _rate(tier.get(k))) is not None}
        if rates:
            kind = bound.get("type")
            shape = {"type": kind[:40], "size": size} if isinstance(kind, str) else {"size": size}
            kept.append({**rates, "tier": shape})
    return kept


def catalogs_in_use(db: Connection) -> set[str]:
    """First-party catalogs (find_rates falls back to them) and every provider's own."""
    used = set(FIRST_PARTY)
    for row in db.execute("SELECT kind, base_url, catalog_id FROM master_providers").fetchall():
        used.add(row["catalog_id"] or default_catalog(row["kind"], row["base_url"]))
    used.discard("")
    return used


def missing_catalogs(db: Connection) -> set[str]:
    """Catalogs in use that have no models.dev rows yet."""
    loaded = db.execute(
        "SELECT DISTINCT catalog_id FROM master_model_prices WHERE source='models.dev'"
    ).fetchall()
    return catalogs_in_use(db) - {row["catalog_id"] for row in loaded}


def catalog_rows(data: dict[str, Any], catalogs: set[str] | None = None) -> list[tuple[Any, ...]]:
    rows = []
    now = stamp()
    for catalog_id, provider in data.items():
        if catalogs is not None and catalog_id not in catalogs:
            continue
        models = provider.get("models") if isinstance(provider, dict) else None
        if not isinstance(models, dict):
            continue
        for model_id, model in models.items():
            if not isinstance(model, dict):
                continue
            cost = model.get("cost") if isinstance(model.get("cost"), dict) else {}
            limit = model.get("limit") if isinstance(model.get("limit"), dict) else {}
            tiers = _tiers(cost.get("tiers"))
            rows.append(
                (
                    str(catalog_id)[:80],
                    str(model_id)[:200],
                    str(model.get("name") or model_id)[:200],
                    _rate(cost.get("input")),
                    _rate(cost.get("output")),
                    _rate(cost.get("cache_read")),
                    _rate(cost.get("cache_write")),
                    dumps(tiers) if tiers else None,
                    int(limit["context"]) if isinstance(limit.get("context"), int) else None,
                    int(limit["output"]) if isinstance(limit.get("output"), int) else None,
                    1 if model.get("reasoning") else 0,
                    now,
                )
            )
    return rows


def sync_catalog(
    db: Connection, data: dict[str, Any], only: set[str] | None = None
) -> dict[str, int]:
    """Load models.dev rows for the catalogs in use, replacing the ones there; catalogs
    no provider uses any more are dropped. `only` loads just those catalogs and leaves
    the rest alone. Manual overrides are never touched."""
    rows = catalog_rows(data, catalogs_in_use(db) if only is None else only)
    if not rows and only is None:
        raise Unprocessable("The models.dev payload had none of the catalogs in use.")
    manual = {
        (r["catalog_id"], r["model_id"])
        for r in db.execute(
            "SELECT catalog_id, model_id FROM master_model_prices WHERE source='manual'"
        ).fetchall()
    }
    if only is None:
        db.execute("DELETE FROM master_model_prices WHERE source='models.dev'")
    elif only:
        db.execute(
            "DELETE FROM master_model_prices WHERE source='models.dev'"
            f" AND catalog_id IN ({','.join('?' * len(only))})",
            sorted(only),
        )
    fresh = [row for row in rows if (row[0], row[1]) not in manual]
    db.executemany(
        "INSERT INTO master_model_prices (catalog_id, model_id, name, input, output, cache_read,"
        " cache_write, tiers, context_limit, output_limit, reasoning, source, updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,'models.dev',?)",
        fresh,
    )
    return {
        "models": len(fresh),
        "catalogs": len({row[0] for row in fresh}),
        "manual_kept": len(manual),
    }


def set_manual_price(
    db: Connection, catalog_id: str, model_id: str, rates: dict[str, float | None], name: str = ""
) -> None:
    db.execute(
        "DELETE FROM master_model_prices WHERE catalog_id=? AND model_id=?", (catalog_id, model_id)
    )
    db.execute(
        "INSERT INTO master_model_prices (catalog_id, model_id, name, input, output, cache_read,"
        " cache_write, tiers, context_limit, output_limit, reasoning, source, updated_at)"
        " VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL,0,'manual',?)",
        (
            catalog_id,
            model_id,
            name or model_id,
            rates.get("input"),
            rates.get("output"),
            rates.get("cache_read"),
            rates.get("cache_write"),
            stamp(),
        ),
    )


def catalog_summary(db: Connection) -> dict[str, Any]:
    row = db.execute(
        "SELECT COUNT(*) AS models, COUNT(DISTINCT catalog_id) AS catalogs,"
        " MAX(updated_at) AS updated_at FROM master_model_prices"
    ).fetchone()
    return dict(row or {"models": 0, "catalogs": 0, "updated_at": None})


def list_catalogs(db: Connection) -> list[dict[str, Any]]:
    return [
        dict(r)
        for r in db.execute(
            "SELECT catalog_id, COUNT(*) AS models FROM master_model_prices"
            " GROUP BY catalog_id ORDER BY catalog_id"
        ).fetchall()
    ]


def search_models(
    db: Connection, catalog_id: str = "", query: str = "", limit: int = 100
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM master_model_prices WHERE 1=1"
    values: list[Any] = []
    if catalog_id:
        sql += " AND catalog_id=?"
        values.append(catalog_id)
    if query:
        sql += " AND (LOWER(model_id) LIKE ? OR LOWER(name) LIKE ?)"
        needle = f"%{query.lower()}%"
        values += [needle, needle]
    sql += " ORDER BY catalog_id, model_id LIMIT ?"
    values.append(max(1, min(limit, 500)))
    out = []
    for row in db.execute(sql, values).fetchall():
        item = dict(row)
        item["tiers"] = loads(item["tiers"], [])
        item["reasoning"] = bool(item["reasoning"])
        out.append(item)
    return out
