"""Model prices from models.dev (USD per 1M tokens, and per unit for audio and speech)
and per-call cost.

`master_model_prices` holds only the catalogs of the providers the dashboard connects
(backends.CATALOGS: OpenAI, Anthropic, Google, Amazon Bedrock, Microsoft Foundry's
"azure", Cloudflare Workers AI). `uv run tasks.py prices` (or the Models page) refreshes
them; saving a provider brings in the ones not loaded yet. Rows with source='manual' are
yours and never overwritten. A row deleted on the Models page (`deleted_at` set) bills no
call and stays deleted through every sync until it is restored.
Cost is computed once, at call time, and stored on trans_llm_calls with the rates used —
history never re-prices.

models.dev's api.json has token prices; its per-provider v2 catalog (APP_MODELS_DEV_V2_URL)
adds what api.json leaves out: audio and image tokens' own rates and prices per unit (a
minute of audio heard, 1M characters spoken). Those land in `unit_rates`; a model only v2
lists (whisper-1, tts-1) gets a row of its own. v2 is fetched
on a best-effort basis: without it those calls stay unpriced until a manual price is set.
"""

import math
import re
from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.exceptions import ProviderError, Unprocessable
from app.core.utils import dumps, loads, stamp
from app.db.session import Connection
from app.llm.backends import CATALOGS, Usage

_PREFERENCE = {catalog: rank for rank, catalog in enumerate(CATALOGS)}
RATE_KEYS = ("input", "output", "cache_read", "cache_write")
# unit_rates: audio tokens and the image tokens sent (USD per 1M, else the text rate of
# their side), and USD per minute of audio heard, per 1M characters spoken.
TOKEN_UNIT_KEYS = ("input_audio", "output_audio", "input_image")
UNIT_KEYS = (*TOKEN_UNIT_KEYS, "audio_minute", "characters")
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
    units: dict[str, float] = field(default_factory=dict)  # UNIT_KEYS → rate

    @property
    def priced(self) -> bool:
        return self.input is not None and self.output is not None

    @property
    def known(self) -> bool:
        return self.priced or bool(self.units)

    def snapshot(self) -> dict[str, Any]:
        data = asdict(self)
        data["tiers"] = list(self.tiers)
        return data


def unit_rates(raw: Any) -> dict[str, float]:
    data = loads(raw, {}) if isinstance(raw, str) else raw
    if not isinstance(data, dict):
        return {}
    return {key: rate for key in UNIT_KEYS if (rate := _rate(data.get(key))) is not None}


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
        units=unit_rates(row.get("unit_rates")),
    )


def find_rates(db: Connection, catalog_id: str, model: str) -> Rates | None:
    """Exact match first, then progressively looser matches. None = unpriced."""
    row = find_price_row(db, catalog_id, model)
    return _rates(row) if row else None


def _priced(row: Any) -> bool:
    return row["input"] is not None or bool(unit_rates(row["unit_rates"]))


def find_price_row(db: Connection, catalog_id: str, model: str) -> dict[str, Any] | None:
    """The catalog row a call to `model` through `catalog_id` is billed at (find_rates)."""
    candidates = [(catalog_id, model)]
    stripped = _BEDROCK_PROFILE.sub("", model)
    if stripped != model:
        candidates.append((catalog_id, stripped))
    for catalog, model_id in candidates:
        if not catalog:
            continue
        row = db.execute(
            "SELECT * FROM master_model_prices WHERE catalog_id=? AND model_id=?"
            " AND deleted_at IS NULL",
            (catalog, model_id),
        ).fetchone()
        if row and _priced(row):
            return dict(row)
    # Same model id published by another catalog (e.g. a proxy serving gpt-5.4), or the id
    # after the vendor prefix ("openai/gpt-5.4" on OpenRouter-style gateways).
    names = {stripped, stripped.rsplit("/", 1)[-1]}
    rows = [
        row
        for name in names
        for row in db.execute(
            "SELECT * FROM master_model_prices WHERE model_id=? AND deleted_at IS NULL"
            " AND (input IS NOT NULL OR unit_rates IS NOT NULL)",
            (name,),
        ).fetchall()
        if _priced(row)
    ]
    rows.sort(key=lambda r: (_PREFERENCE.get(r["catalog_id"], len(CATALOGS)), r["catalog_id"]))
    return dict(rows[0]) if rows else None


def describe_models(db: Connection, catalog_id: str, models: Sequence[str]) -> list[dict[str, Any]]:
    """Each model as the dashboard's model picker shows it: the name and context window its
    catalog row gives, and the prices its calls are billed at (per 1M tokens, the matching
    find_rates does, so the picker never calls a priced model unpriced). None = unknown."""
    own = {}
    if catalog_id:
        sql = "SELECT * FROM master_model_prices WHERE catalog_id=? AND deleted_at IS NULL"
        own = {row["model_id"]: dict(row) for row in db.execute(sql, (catalog_id,)).fetchall()}
    out = []
    for model in models:
        row = own.get(model)
        billed = row if row and _priced(row) else find_price_row(db, catalog_id, model)
        facts = row or billed
        out.append(
            {
                "id": model,
                "name": facts["name"] if facts else None,
                "context": facts["context_limit"] if facts else None,
                "input": billed["input"] if billed else None,
                "output": billed["output"] if billed else None,
                "reasoning": bool(facts["reasoning"]) if facts else False,
            }
        )
    return out


def billed_rates(rates: Rates | None, input_tokens: int) -> dict[str, float | None] | None:
    """The per-1M token rates a call of `input_tokens` is billed at (its tier's), as a
    reply's stats show them; None when its text tokens are unpriced."""
    if rates is None or not rates.priced:
        return None
    price = _tier(rates, input_tokens)
    return {"input": price["input"], "output": price["output"], "cache_read": price["cache_read"]}


def reasons(db: Connection, catalog_id: str, model: str) -> bool:
    """Whether the catalog says `model` reasons (describe_models' `reasoning`)."""
    [described] = describe_models(db, catalog_id, [model])
    return bool(described["reasoning"])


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
    if unknown), audio and image tokens at theirs (the text rate of their side if unknown).
    Whatever else a call is billed by (seconds of audio, characters) needs its unit
    rate: one the call used and the rates lack leaves the whole call unpriced, since a
    partial sum would read as the whole cost."""
    if rates is None or not rates.known:
        return None
    units = rates.units
    tokens = usage.input_tokens or usage.output_tokens
    total = 0.0
    if tokens:
        if not rates.priced:
            return None
        price = _tier(rates, usage.input_tokens)
        if price["input"] is None or price["output"] is None:
            return None
        read_rate = price["cache_read"] if price["cache_read"] is not None else price["input"]
        write_rate = price["cache_write"] if price["cache_write"] is not None else price["input"]
        cached = usage.cache_read_tokens + usage.cache_write_tokens
        media_in = usage.input_audio_tokens + usage.input_image_tokens
        text_in = max(0, usage.input_tokens - cached - media_in)
        text_out = max(0, usage.output_tokens - usage.output_audio_tokens)
        total += (
            text_in * price["input"]
            + usage.cache_read_tokens * read_rate
            + usage.cache_write_tokens * write_rate
            + usage.input_audio_tokens * units.get("input_audio", price["input"])
            + usage.input_image_tokens * units.get("input_image", price["input"])
            + text_out * price["output"]
            + usage.output_audio_tokens * units.get("output_audio", price["output"])
        ) / 1_000_000
    for used, key, per in (
        (usage.audio_seconds, "audio_minute", 60.0),
        (usage.characters, "characters", 1_000_000.0),
    ):
        if used:
            if key not in units:
                return None
            total += used / per * units[key]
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


def fetch_units(catalogs: Iterable[str], url: str | None = None) -> dict[str, dict[str, Any]]:
    """models.dev's v2 catalog of each of `catalogs` (catalog id → its models), for the
    prices api.json leaves out. Best effort: a catalog that can't be read is left out."""
    template = get_settings().models_dev_v2_url if url is None else url
    if not template or "{catalog}" not in template:
        return {}
    found: dict[str, dict[str, Any]] = {}
    with httpx.Client(timeout=httpx.Timeout(30, connect=10), follow_redirects=True) as http:
        for catalog in sorted(catalogs):
            try:
                response = http.get(template.replace("{catalog}", catalog))
                response.raise_for_status()
                data = response.json()
            except (httpx.HTTPError, ValueError):
                continue
            models = data.get("models") if isinstance(data, dict) else None
            if isinstance(models, dict):
                found[catalog] = models
    return found


def _v2_units(cost: Any) -> tuple[dict[str, float], dict[str, float]]:
    """A v2 model's `cost` → (token rates per 1M for text: input, output, cache_read;
    unit_rates). v2 prices each modality and side: `{"audio": {"input": {"price": 2.5}}}`
    per 1M tokens, or with a `unit` (minute, second, character: per 1M)."""
    text: dict[str, float] = {}
    units: dict[str, float] = {}
    if not isinstance(cost, dict):
        return text, units
    for modality in ("text", "audio", "image"):
        sides = cost.get(modality)
        if not isinstance(sides, dict):
            continue
        for side in ("input", "output"):
            entry = sides.get(side)
            if not isinstance(entry, dict) or (price := _rate(entry.get("price"))) is None:
                continue
            unit = entry.get("unit")
            if unit is None:
                if modality == "text":
                    text[side] = price
                    cache = entry.get("cache")
                    read = _rate(cache.get("read")) if isinstance(cache, dict) else None
                    if side == "input" and read is not None:
                        text["cache_read"] = read
                elif (key := f"{side}_{modality}") in TOKEN_UNIT_KEYS:
                    units[key] = price
            elif modality == "audio" and side == "input" and unit in ("minute", "second"):
                per_minute = price * 60 if unit == "second" else price
                if (rate := _rate(per_minute)) is not None:
                    units["audio_minute"] = rate
            elif modality == "text" and side == "input" and unit == "character":
                units["characters"] = price
    return text, units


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


def _whole(value: Any) -> int | None:
    return int(value) if isinstance(value, int) and not isinstance(value, bool) else None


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


def missing_catalogs(db: Connection) -> set[str]:
    """CATALOGS that have no models.dev rows yet."""
    loaded = db.execute(
        "SELECT DISTINCT catalog_id FROM master_model_prices WHERE source='models.dev'"
    ).fetchall()
    return set(CATALOGS) - {row["catalog_id"] for row in loaded}


def catalog_rows(
    data: dict[str, Any],
    catalogs: set[str] | None = None,
    units: dict[str, dict[str, Any]] | None = None,
) -> list[tuple[Any, ...]]:
    """master_model_prices rows from api.json (`data`), with what each catalog's v2 models
    (`units`, from fetch_units) add: unit rates, and rows for models only v2 lists."""
    rows: dict[tuple[str, str], dict[str, Any]] = {}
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
            audio = {
                key: rate
                for key in ("input_audio", "output_audio")
                if (rate := _rate(cost.get(key))) is not None
            }
            key = (str(catalog_id)[:80], str(model_id)[:200])
            rows[key] = {
                "name": str(model.get("name") or model_id)[:200],
                "input": _rate(cost.get("input")),
                "output": _rate(cost.get("output")),
                "cache_read": _rate(cost.get("cache_read")),
                "cache_write": _rate(cost.get("cache_write")),
                "tiers": dumps(tiers) if tiers else None,
                "units": audio,
                "context_limit": _whole(limit.get("context")),
                "output_limit": _whole(limit.get("output")),
                "reasoning": 1 if model.get("reasoning") else 0,
            }
    for catalog_id, models in (units or {}).items():
        if catalogs is not None and catalog_id not in catalogs:
            continue
        for model_id, model in models.items():
            if not isinstance(model, dict):
                continue
            text, extra = _v2_units(model.get("cost"))
            key = (str(catalog_id)[:80], str(model_id)[:200])
            row = rows.get(key)
            if row is None:
                if not extra and not text:
                    continue
                row = rows[key] = {
                    "name": str(model.get("name") or model_id)[:200],
                    "input": None,
                    "output": None,
                    "cache_read": None,
                    "cache_write": None,
                    "tiers": None,
                    "units": {},
                    "context_limit": None,
                    "output_limit": None,
                    "reasoning": 0,
                }
            for side, rate in text.items():  # api.json's own rate wins
                if row[side] is None:
                    row[side] = rate
            row["units"] = {**extra, **row["units"]}
    return [
        (
            catalog_id,
            model_id,
            row["name"],
            row["input"],
            row["output"],
            row["cache_read"],
            row["cache_write"],
            row["tiers"],
            dumps(row["units"]) if row["units"] else None,
            row["context_limit"],
            row["output_limit"],
            row["reasoning"],
            "models.dev",
            now,
        )
        for (catalog_id, model_id), row in rows.items()
    ]


def sync_catalog(
    db: Connection,
    data: dict[str, Any],
    only: set[str] | None = None,
    units: dict[str, dict[str, Any]] | None = None,
) -> dict[str, int]:
    """Replace every models.dev row with CATALOGS' rows from `data`. `only` loads just
    those catalogs and leaves the rest alone. `units` (fetch_units) adds v2's
    unit rates and models. Manual overrides are never touched, and a deleted model comes
    back deleted."""
    rows = catalog_rows(data, set(CATALOGS) if only is None else only, units)
    if not rows and only is None:
        raise Unprocessable("The models.dev payload had none of the providers' catalogs.")
    manual = {
        (r["catalog_id"], r["model_id"])
        for r in db.execute(
            "SELECT catalog_id, model_id FROM master_model_prices WHERE source='manual'"
        ).fetchall()
    }
    deleted = {
        (r["catalog_id"], r["model_id"]): r["deleted_at"]
        for r in db.execute(
            "SELECT catalog_id, model_id, deleted_at FROM master_model_prices"
            " WHERE source='models.dev' AND deleted_at IS NOT NULL"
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
    fresh = [
        (*row, deleted.get((row[0], row[1]))) for row in rows if (row[0], row[1]) not in manual
    ]
    db.executemany(
        "INSERT INTO master_model_prices (catalog_id, model_id, name, input, output, cache_read,"
        " cache_write, tiers, unit_rates, context_limit, output_limit, reasoning, source,"
        " updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        fresh,
    )
    return {
        "models": len(fresh),
        "catalogs": len({row[0] for row in fresh}),
        "manual_kept": len(manual),
    }


def set_manual_price(
    db: Connection,
    catalog_id: str,
    model_id: str,
    rates: dict[str, float | None],
    name: str = "",
    units: dict[str, float] | None = None,
) -> None:
    kept = unit_rates(units or {})
    db.execute(
        "DELETE FROM master_model_prices WHERE catalog_id=? AND model_id=?", (catalog_id, model_id)
    )
    db.execute(
        "INSERT INTO master_model_prices (catalog_id, model_id, name, input, output, cache_read,"
        " cache_write, tiers, unit_rates, context_limit, output_limit, reasoning, source,"
        " updated_at) VALUES (?,?,?,?,?,?,?,NULL,?,NULL,NULL,0,'manual',?)",
        (
            catalog_id,
            model_id,
            name or model_id,
            rates.get("input"),
            rates.get("output"),
            rates.get("cache_read"),
            rates.get("cache_write"),
            dumps(kept) if kept else None,
            stamp(),
        ),
    )


def catalog_summary(db: Connection) -> dict[str, Any]:
    row = db.execute(
        "SELECT COUNT(*) AS models, COUNT(DISTINCT catalog_id) AS catalogs,"
        " MAX(updated_at) AS updated_at FROM master_model_prices WHERE deleted_at IS NULL"
    ).fetchone()
    deleted = db.execute(
        "SELECT COUNT(*) AS n FROM master_model_prices WHERE deleted_at IS NOT NULL"
    ).fetchone()
    summary = dict(row or {"models": 0, "catalogs": 0, "updated_at": None})
    return {**summary, "deleted": deleted["n"] if deleted else 0}


def list_catalogs(db: Connection) -> list[dict[str, Any]]:
    return [
        dict(r)
        for r in db.execute(
            "SELECT catalog_id, COUNT(*) AS models FROM master_model_prices"
            " WHERE deleted_at IS NULL GROUP BY catalog_id ORDER BY catalog_id"
        ).fetchall()
    ]


def search_models(
    db: Connection, catalog_id: str = "", query: str = "", limit: int = 100, deleted: bool = False
) -> list[dict[str, Any]]:
    """The catalog's models, or with `deleted` the ones deleted on the Models page."""
    sql = f"SELECT * FROM master_model_prices WHERE deleted_at IS {'NOT ' if deleted else ''}NULL"
    values: list[Any] = []
    if catalog_id:
        sql += " AND catalog_id=?"
        values.append(catalog_id)
    if query:
        sql += " AND (LOWER(model_id) LIKE ? OR LOWER(name) LIKE ?)"
        needle = f"%{query.lower()}%"
        values += [needle, needle]
    sql += " ORDER BY catalog_id, model_id LIMIT ?"
    values.append(max(1, min(limit, 5000)))  # the Models page holds the whole catalog
    out = []
    for row in db.execute(sql, values).fetchall():
        item = dict(row)
        item["tiers"] = loads(item["tiers"], [])
        item["unit_rates"] = unit_rates(item["unit_rates"])
        item["reasoning"] = bool(item["reasoning"])
        out.append(item)
    return out


def delete_prices(db: Connection, models: Sequence[tuple[str, str]]) -> int:
    """Delete catalog models (`(catalog_id, model_id)`): no call is billed at them, and a
    sync keeps them deleted. Their rows stay, so restore_prices brings the prices back.
    Returns how many were deleted (one deleted already doesn't count)."""
    now = stamp()
    return sum(
        db.execute(
            "UPDATE master_model_prices SET deleted_at=?"
            " WHERE catalog_id=? AND model_id=? AND deleted_at IS NULL",
            (now, catalog_id, model_id),
        ).rowcount
        for catalog_id, model_id in models
    )


def restore_prices(db: Connection, models: Sequence[tuple[str, str]]) -> int:
    """Bring deleted catalog models back, prices and all. Returns how many came back."""
    return sum(
        db.execute(
            "UPDATE master_model_prices SET deleted_at=NULL"
            " WHERE catalog_id=? AND model_id=? AND deleted_at IS NOT NULL",
            (catalog_id, model_id),
        ).rowcount
        for catalog_id, model_id in models
    )
