import asyncio
import threading

from fastapi import APIRouter, Request

from app.api.deps import Actor, DatabaseUrl
from app.core.exceptions import Cancelled
from app.schemas.models import PlaygroundChat
from app.services import playground

router = APIRouter(prefix="/api/playground", tags=["playground"])


@router.get("/tools")
def list_tools(_: Actor):
    return playground.available()


@router.post("/chat")
async def chat(body: PlaygroundChat, request: Request, url: DatabaseUrl, actor: Actor):
    """One turn, in a thread outside any transaction. Closing the request (Stop) stops
    it: no new provider request or tool starts (one already sent finishes and is recorded)."""
    stop = threading.Event()
    source = "dashboard" if actor["id"] == "dashboard" else "api"
    work = asyncio.ensure_future(
        asyncio.to_thread(
            playground.chat_turn,
            body,
            database_url=url,
            source=source,
            user_id=actor["id"],
            stop=stop.is_set,
        )
    )
    work.add_done_callback(lambda done: done.cancelled() or done.exception())
    while True:
        finished, _ = await asyncio.wait({work}, timeout=0.25)
        if finished:
            return work.result()
        if await request.is_disconnected():
            stop.set()
            raise Cancelled("Run stopped.")
