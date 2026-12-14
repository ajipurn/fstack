from fastapi import APIRouter

from app.api.deps import DB, Actor, allowed
from app.core.permissions import Permission
from app.schemas.models import SettingsUpdate
from app.services import settings

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("", dependencies=[allowed()])
def read_settings(db: DB, _: Actor):
    return settings.get_all(db)


@router.put("", dependencies=[allowed(Permission.SETTINGS_EDIT)])
def update_settings(body: SettingsUpdate, db: DB, actor: Actor):
    return settings.update(db, actor, body)
