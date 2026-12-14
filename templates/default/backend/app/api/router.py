from fastapi import APIRouter

from app.api.routes import (
    auth,
    files,
    health,
    jobs,
    members,
    models,
    playground,
    prompts,
    providers,
    roles,
    runs,
    settings,
    uploads,
    usage,
)

api_router = APIRouter()
# Registration order is matching order: keep specific paths ahead of generic ones.
for module in (
    health,
    auth,
    providers,
    prompts,
    runs,
    playground,
    models,
    usage,
    jobs,
    settings,
    roles,
    members,
    uploads,
    files,
):
    api_router.include_router(module.router)
