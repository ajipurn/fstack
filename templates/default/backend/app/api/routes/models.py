from typing import Any

from fastapi import APIRouter

from app.api.deps import DB, Actor, DatabaseUrl, allowed
from app.core.permissions import Permission
from app.db.session import transaction
from app.llm.backends import CATALOGS
from app.schemas.models import ManualPrice, PriceKeys
from app.services import audit, pricing

router = APIRouter(prefix="/api/models", tags=["models"])


@router.get("", dependencies=[allowed()])
def search(
    url: DatabaseUrl,
    _: Actor,
    catalog: str = "",
    q: str = "",
    limit: int = 100,
    deleted: bool = False,
) -> dict[str, Any]:
    # The page holds the whole catalog. With the return type pydantic writes its JSON, many
    # times faster than FastAPI's own encoder, which untyped routes go through. FastAPI checks
    # the answer on another thread, so the connection goes back before that.
    with transaction(url, write=False) as db:
        return {
            "summary": pricing.catalog_summary(db),
            "catalogs": pricing.list_catalogs(db),
            "models": pricing.search_models(db, catalog, q, limit, deleted),
        }


@router.post("/delete", dependencies=[allowed(Permission.MODELS_MANAGE)])
def delete_prices(body: PriceKeys, db: DB, actor: Actor):
    """No call is billed at a deleted model, and a sync keeps it deleted until restored."""
    pairs = body.pairs()
    deleted = pricing.delete_prices(db, pairs)
    audit.record(
        db, actor, "models.dev", "prices.deleted", {"models": [f"{c}/{m}" for c, m in pairs]}
    )
    return {"deleted": deleted}


@router.post("/restore", dependencies=[allowed(Permission.MODELS_MANAGE)])
def restore_prices(body: PriceKeys, db: DB, actor: Actor):
    pairs = body.pairs()
    restored = pricing.restore_prices(db, pairs)
    audit.record(
        db, actor, "models.dev", "prices.restored", {"models": [f"{c}/{m}" for c, m in pairs]}
    )
    return {"restored": restored}


@router.post("/sync", dependencies=[allowed(Permission.MODELS_MANAGE)])
def sync(url: DatabaseUrl, actor: Actor):
    data = pricing.fetch_catalog()  # download outside the transaction
    units = pricing.fetch_units(CATALOGS)
    with transaction(url) as db:
        result = pricing.sync_catalog(db, data, units=units)
        audit.record(db, actor, "models.dev", "prices.synced", result)
    return result


@router.put("/manual", dependencies=[allowed(Permission.MODELS_MANAGE)])
def manual_price(body: ManualPrice, db: DB, actor: Actor):
    pricing.set_manual_price(
        db,
        body.catalog_id,
        body.model_id,
        body.model_dump(include={"input", "output", "cache_read", "cache_write"}),
        body.name,
        body.unit_rates,
    )
    audit.record(db, actor, f"{body.catalog_id}/{body.model_id}", "prices.manual_set")
    return pricing.search_models(db, body.catalog_id, body.model_id, 1)
