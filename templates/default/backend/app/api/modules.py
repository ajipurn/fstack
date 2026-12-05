"""Modules' routers (app.core.discover): `create_app()` mounts every module in
app/api/routes with a `router` that the app doesn't serve yet, after the routes
app/api/router.py registers, in name order, under the router's own prefix (`/api/<m>`).

app/api/router.py stays as the project keeps it. A router registered there, or included by
one that is (with its prefix and dependencies), is served there only, never mounted twice.
So is a router that another module's router includes: it is reached through that one.
Helpers that are no router of their own go in a `_name.py` module, which is never picked up.

A routes module may set MAX_BODY_BYTES, the largest body the API takes under its router's
prefix (the default is app.main.MAX_BODY_BYTES, 1 MiB), for an import of a large file say.
Read such a body in the endpoint, after `Actor` (`await request.body()`): a body declared as
a parameter is read and parsed before the access key is checked.
"""

from collections.abc import Iterable
from types import ModuleType

from fastapi import APIRouter, FastAPI
from fastapi.routing import iter_route_contexts
from starlette.routing import BaseRoute

from app.core.discover import modules

PACKAGE = "app.api.routes"


def _routers() -> list[ModuleType]:
    return [m for m in modules(PACKAGE) if isinstance(getattr(m, "router", None), APIRouter)]


def _endpoints(routes: Iterable[BaseRoute]) -> set[int]:
    """The endpoints `routes` reach, through the routers they include too (by identity)."""
    return {
        id(getattr(context.original_route, "endpoint", context.original_route))
        for context in iter_route_contexts(list(routes))
    }


def unmounted(served: Iterable[BaseRoute]) -> list[ModuleType]:
    """The modules in app/api/routes whose router is still to mount after `served`, in name
    order: none of its endpoints is served already, and no other module's router includes
    it. A router's own routes tell the two apart: a parent that only includes another has
    none, so the parent is mounted and the router it includes isn't."""
    found = _routers()
    taken = _endpoints(served)
    reached = {module: _endpoints(module.router.routes) for module in found}
    picked = []
    for module in found:
        own = {id(route.endpoint) for route in module.router.routes if hasattr(route, "endpoint")}
        included = any(own & reached[other] for other in found if other is not module)
        if not reached[module] & taken and not included:
            picked.append(module)
    return picked


def mount(app: FastAPI) -> None:
    """Mount the modules' routers that `app` doesn't serve yet, after its routes."""
    for module in unmounted(app.routes):
        app.include_router(module.router)


def body_limits() -> dict[str, int]:
    """{router prefix: MAX_BODY_BYTES} of the routes modules that set one."""
    return {
        module.router.prefix: module.MAX_BODY_BYTES
        for module in _routers()
        if module.router.prefix and isinstance(getattr(module, "MAX_BODY_BYTES", None), int)
    }
