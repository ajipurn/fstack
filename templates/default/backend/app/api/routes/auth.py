from typing import Any

from fastapi import APIRouter, Request, Response

from app.api.deps import DB, Actor, allowed
from app.core.config import get_settings
from app.core.exceptions import TooManyRequests, Unauthorized
from app.core.permissions import ordered
from app.core.security import COOKIE
from app.schemas.models import Login
from app.services import auth

router = APIRouter(prefix="/api/auth", tags=["auth"])


def whoami(via: str, csrf_token: str, access: dict[str, Any]) -> dict[str, Any]:
    """Who signed in: how, the member ({"id", "name", "email"}) and their role ({"id",
    "name"}), both null for the owner's key, and what they may do, in the registry's order.
    The dashboard shows and hides what it offers by this; the routes' gates decide."""
    return {
        "via": via,
        "csrf_token": csrf_token,
        "member": access["member"],
        "role": access["role"],
        "permissions": ordered(access["permissions"]),
    }


@router.post("/login")
def login(body: Login, request: Request, response: Response, db: DB):
    # Behind a proxy this is the real client only when uvicorn trusts that proxy
    # (FORWARDED_ALLOW_IPS, set in the Dockerfile).
    ip = request.client.host if request.client else ""
    result = auth.login(db, body.key, ip)
    if result == "locked":
        raise TooManyRequests("Too many attempts. Try again in 15 minutes.")
    if result == "invalid":
        # Commit the attempt row before failing: raise from a fresh scope.
        db.commit()
        raise Unauthorized("That access key is not valid.")
    response.set_cookie(
        COOKIE,
        result.token,
        max_age=result.max_age,
        httponly=True,
        samesite="strict",
        secure=get_settings().cookie_secure,
        path="/api",
    )
    return whoami("dashboard", result.csrf_token, result.access)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DB):
    auth.logout(db, request.cookies.get(COOKIE, ""))
    response.delete_cookie(COOKIE, path="/api")


@router.get("/me", dependencies=[allowed()])
def me(actor: Actor):
    return whoami(actor["id"], actor.get("csrf_token", ""), actor)
