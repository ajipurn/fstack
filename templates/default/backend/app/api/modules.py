"""Features' routers (app.core.discover): `create_app()` mounts the `router` of every feature's
`app/features/<f>/routes.py` after the routes app/api/router.py registers, in feature order,
under the router's own prefix (`/api/<f>`).

A routes module may set MAX_BODY_BYTES, the largest body the API takes under its router's
prefix (the default is app.main.MAX_BODY_BYTES, 1 MiB), for an import of a large file say;
the core's uploads do. Read such a body in the endpoint, after `Actor` (`await
request.body()`): a body declared as a parameter is read and parsed before the access key
is checked.
"""

from fastapi import FastAPI

from app.api.routes import uploads
from app.core.discover import parts


def mount(app: FastAPI) -> None:
    """Mount every feature's router, after the routes `app` has."""
    for module in parts("routes"):
        app.include_router(module.router)


def body_limits() -> dict[str, int]:
    """{router prefix: MAX_BODY_BYTES} of the core's uploads, and of each feature's routes
    that set one."""
    return {
        module.router.prefix: module.MAX_BODY_BYTES
        for module in (uploads, *parts("routes"))
        if module.router.prefix and isinstance(getattr(module, "MAX_BODY_BYTES", None), int)
    }
