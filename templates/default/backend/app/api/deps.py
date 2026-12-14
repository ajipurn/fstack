import secrets
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import Depends, Request, params

from app.core.exceptions import Forbidden, Unauthorized
from app.core.permissions import registry
from app.core.security import COOKIE
from app.db.session import Connection, transaction
from app.services import auth

SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


def get_database_url(request: Request) -> str:
    return request.app.state.database_url


def get_db(request: Request) -> Iterator[Connection]:
    """One transaction per request; services never commit."""
    with transaction(get_database_url(request), write=request.method not in SAFE_METHODS) as db:
        yield db


# scope="function": commit before the response goes out. The default ("request")
# commits after it is sent, so a client that refetches right after a write reads
# the old rows, and a failed commit would still have answered 2xx.
DB = Annotated[Connection, Depends(get_db, scope="function")]
DatabaseUrl = Annotated[str, Depends(get_database_url)]


def authenticate(request: Request) -> dict[str, Any]:
    """`Authorization: Bearer <key>` (scripts, other services) or the dashboard's session
    cookie + CSRF header, with the owner's key or a member's. Browsers never attach the
    bearer header on their own, so it needs no CSRF token. The actor's `member` and `role`
    (None for the owner) and `permissions` are read now, so a change to either applies to the
    member's next request."""
    url = get_database_url(request)
    header = request.headers.get("authorization")
    if header is not None:
        scheme, _, key = header.partition(" ")
        access = None
        if scheme.lower() == "bearer":
            with transaction(url, write=False) as db:
                access = auth.bearer(db, key.strip())
        if access is None:
            raise Unauthorized("Invalid access key.")
        return {**auth.API, **access}
    # Short read-only transaction: endpoints that call a model must not hold
    # a DB transaction open for the whole provider round-trip.
    with transaction(url, write=False) as db:
        session = auth.session_for(db, request.cookies.get(COOKIE, ""))
    if not session:
        raise Unauthorized("Please sign in.")
    if request.method not in SAFE_METHODS:
        sent = request.headers.get("x-csrf-token", "")
        if not secrets.compare_digest(sent, session["csrf_token"]):
            raise Forbidden("Your session expired. Reload the page.")
    return {**auth.DASHBOARD, **session}


Actor = Annotated[dict[str, Any], Depends(authenticate)]


@dataclass(frozen=True)
class Allowed:
    """A route's gate; see `allowed` and `attaching`."""

    named: frozenset[str] = frozenset()
    # Every permission whose Spec attaches, instead of `named` (`attaching`).
    attaches: bool = False

    @property
    def permissions(self) -> frozenset[str]:
        """What lets an actor through: any one of these. A gate that attaches reads the
        registry when asked, so it holds every feature's permission once they have loaded."""
        if self.attaches:
            return frozenset(spec.permission for spec in registry() if spec.attaches)
        return self.named

    def __call__(self, actor: Actor) -> None:
        permissions = self.permissions
        if permissions and not permissions & actor["permissions"]:
            wanted = [s.title for s in registry() if s.permission in permissions]
            raise Forbidden(f"Your role can't {' or '.join(t[0].lower() + t[1:] for t in wanted)}.")


def allowed(*permissions: str) -> params.Depends:
    """What a route needs, on its decorator: `dependencies=[allowed(Permission.X)]` (the
    core's, or a member of a feature's own StrEnum) lets an actor holding any one of them
    through, else 403; `allowed()` lets every signed-in key through. Every route that takes
    the access key declares one, from the registry (tests/test_permissions.py fails on one
    that doesn't), so a new route never opens to every role by accident."""
    return Depends(Allowed(frozenset(permissions)))


def attaching() -> params.Depends:
    """The gate of the routes that keep and remove the images sent to a model with a
    message: any permission whose Spec `attaches` lets an actor through, the Playground's and
    a feature's whose runs take images. A feature says so in its own Spec, so these core
    routes never name it."""
    return Depends(Allowed(attaches=True))


def signed_in(request: Request, db: Connection) -> bool:
    """Whether the request carries what `authenticate` accepts, for an open route that
    tells a signed-in caller more. Never raises: a wrong or expired credential is none."""
    header = request.headers.get("authorization")
    if header is not None:
        scheme, _, key = header.partition(" ")
        return scheme.lower() == "bearer" and auth.bearer(db, key.strip()) is not None
    return auth.session_for(db, request.cookies.get(COOKIE, "")) is not None
