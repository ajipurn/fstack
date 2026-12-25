import hashlib
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

# Private to Starlette, but FastAPI's router imports the same helper to match paths: the
# body limit must see the path exactly as routing will.
from starlette._utils import get_route_path
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.deps import SAFE_METHODS
from app.api.modules import body_limits, mount
from app.api.router import api_router
from app.core import permissions
from app.core.config import feature_settings, get_settings
from app.core.exceptions import AppError
from app.db.migrations import check_schema
from app.llm import output
from app.services import auth, prompts, tools
from app.workers import handlers

# The largest request body the API reads; a prompt write (two 100,000-character
# templates) fits with room to spare. Anything larger is refused before FastAPI buffers
# and JSON-parses it on the event loop, signed in or not.
MAX_BODY_BYTES = 1024 * 1024
# Signing in is the one body anyone may send without the access key (a test holds every
# other body route to an Actor). A real one is a key of at most 512 characters, so this
# is ample, and it keeps a body padded with unknown fields to a few thousand validation
# errors: FastAPI builds every one before the handler below sees them.
MAX_SIGN_IN_BYTES = 16 * 1024
SIGN_IN_PATHS = "/api/auth/"
TOO_LARGE = "Request is too large."
# A 422 lists at most this many issues, and the detail joins the same ones. This bounds
# the response, not the errors built before it: the body limits above do that.
MAX_ISSUES = 20


class BodyLimit:
    """Refuses a request body over MAX_BODY_BYTES (MAX_SIGN_IN_BYTES under
    /api/auth/, `limits` under their prefix) with 413: at once when its Content-Length
    says so, else as soon as the bytes received pass the limit.

    The path is the one the router matches on (get_route_path), and a prefix covers
    every spelling it routes to sign-in, such as a trailing %0A before Starlette 1.11.

    Plain ASGI for the same reason as OriginGuard: the client disconnect still
    reaches the endpoint."""

    def __init__(self, app: ASGIApp, limits: dict[str, int] | None = None) -> None:
        self.app = app
        # An uploads module's own MAX_BODY_BYTES (the core's, a feature's), by its router's
        # prefix (app/api/modules.py).
        self.limits = limits or {}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = get_route_path(scope)
        limit = MAX_SIGN_IN_BYTES if path.startswith(SIGN_IN_PATHS) else self.limit_for(path)
        try:
            declared = int(Headers(scope=scope).get("content-length", ""))
        except ValueError:
            declared = 0
        if declared > limit:
            refused = JSONResponse({"detail": TOO_LARGE}, status_code=413)
            await refused(scope, receive, send)
            return

        received = 0

        async def receive_limited() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    # FastAPI re-raises an HTTPException met while reading the body.
                    raise HTTPException(status_code=413, detail=TOO_LARGE)
            return message

        await self.app(scope, receive_limited, send)

    def limit_for(self, path: str) -> int:
        under = [prefix for prefix in self.limits if f"{path}/".startswith(f"{prefix}/")]
        return self.limits[max(under, key=len)] if under else MAX_BODY_BYTES


class OriginGuard:
    """Same-origin SPA behind the Vite proxy / reverse proxy: no CORS needed, so a
    write from any other origin is refused; every response is no-store + nosniff.

    Plain ASGI rather than @app.middleware("http"): that wrapper hides the client
    disconnect from endpoints, and a stopped run relies on seeing it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("Cache-Control", "no-store")
                headers["X-Content-Type-Options"] = "nosniff"
            await send(message)

        if scope["method"] not in SAFE_METHODS:
            origin = Headers(scope=scope).get("origin")
            if origin and origin not in get_settings().allowed_origins:
                refused = JSONResponse({"detail": "Origin is not allowed."}, status_code=403)
                await refused(scope, receive, send_with_headers)
                return
        await self.app(scope, receive, send_with_headers)


class Unchanged:
    """Answers a GET with 304 and no body when its JSON is what the client has already. The
    ETag is a hash of the body, and the dashboard sends it back (`request` in lib/api.ts): a
    page that waits for a run asks for the same long answer every 1.5 s.

    The route has run by then, so a 304 takes the same key and permissions as the body, and
    its headers (X-Total-Count) are of now. A stream, a file, and a route with an ETag or a
    Cache-Control of its own pass as they are."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "GET":
            await self.app(scope, receive, send)
            return

        held = Headers(scope=scope).get("if-none-match", "")
        start: Message | None = None

        async def send_changed(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                headers = Headers(raw=message["headers"])
                if (
                    message["status"] == 200
                    and headers.get("content-type") == "application/json"
                    and "etag" not in headers
                    and "cache-control" not in headers
                ):
                    start = message  # goes out with the body, which may turn it into a 304
                    return
            elif start is not None:
                head, start = start, None
                if not message.get("more_body"):
                    body = message.get("body", b"")
                    tag = f'"{hashlib.blake2b(body, digest_size=16).hexdigest()}"'
                    headers = MutableHeaders(scope=head)
                    headers["ETag"] = f"W/{tag}"  # weak, as nginx's gzip makes a strong one
                    if tag in held:
                        head["status"] = 304
                        del headers["Content-Length"]
                        message = {"type": "http.response.body"}
                await send(head)
            await send(message)

        await self.app(scope, receive, send_changed)


def create_app(database_url: str | None = None) -> FastAPI:
    settings = get_settings()
    # Features' settings, job kinds, outputs, tools, permissions, what runs on prompts and who
    # a key is (app/features/<f>/) load now: a broken feature stops the API as it starts, not
    # its first job, run or request.
    feature_settings()
    handlers.registered()
    output.registered()
    tools.registered()
    permissions.registry()
    prompts.finders()
    auth.keyring()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        get_settings().require_safe_runtime()
        check_schema(app.state.database_url)
        yield

    # Interactive docs + schema are a development aid; production doesn't publish its map.
    docs = settings.environment != "production"
    app = FastAPI(
        title=f"{settings.app_name} API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/api/docs" if docs else None,
        redoc_url=None,
        openapi_url="/api/openapi.json" if docs else None,
    )
    app.state.database_url = database_url or settings.database_url

    # Added first, so they run inside OriginGuard: a 413 and a 304 get the same headers.
    app.add_middleware(BodyLimit, limits=body_limits())
    app.add_middleware(Unchanged)
    app.add_middleware(OriginGuard)

    @app.exception_handler(AppError)
    async def app_error(_: Request, exc: AppError):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        issues = [
            {
                "field": ".".join(str(p) for p in err["loc"] if p not in ("body", "query")),
                "message": str(err["msg"]).removeprefix("Value error, "),
            }
            for err in exc.errors()[:MAX_ISSUES]
        ]
        detail = "; ".join(i["message"] for i in issues) or "Invalid request."
        return JSONResponse({"detail": detail, "issues": issues}, status_code=422)

    app.include_router(api_router)
    mount(app)  # features' routers (routes.py, then uploads.py), after every route above
    return app


app = create_app()
