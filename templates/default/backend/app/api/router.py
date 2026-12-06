from fastapi import APIRouter

from app.api.routes import (
    auth,
    files,
    health,
    jobs,
    models,
    prompts,
    providers,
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
    models,
    usage,
    jobs,
    settings,
    uploads,
    files,
):
    api_router.include_router(module.router)
