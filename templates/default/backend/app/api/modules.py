"""Features' routers (app.core.discover): `create_app()` mounts the `router` of every feature's
`app/features/<f>/routes.py` (prefix `/api/<f>`), then of its `uploads.py`, after the routes
app/api/router.py registers, in feature order.

Every body is capped at app.main.MAX_BODY_BYTES (1 MiB) but under an uploads router's
prefix: the core's (app/api/routes/uploads.py, `/api/uploads`) and each feature's
(`/api/uploads/<x>`), which set MAX_BODY_BYTES of their own; the longest prefix that
matches a path decides. Their routes read the raw body in the endpoint, after `Actor`
(`_upload.receive`): a body declared as a parameter is read and parsed before the access
key is checked.
"""

from fastapi import FastAPI

from app.api.routes import uploads
from app.core.discover import parts


def mount(app: FastAPI) -> None:
    """Mount every feature's router, then its uploads', after the routes `app` has."""
    for module in (*parts("routes"), *parts("uploads")):
        app.include_router(module.router)


def body_limits() -> dict[str, int]:
    """{router prefix: MAX_BODY_BYTES} of the core's uploads and each feature's."""
    return {module.router.prefix: module.MAX_BODY_BYTES for module in (uploads, *parts("uploads"))}
