import asyncio
import json
import logging
import queue
import threading
from collections.abc import AsyncIterator

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app.api.deps import Actor, DatabaseUrl, allowed
from app.core.exceptions import AppError, Cancelled
from app.core.permissions import Permission
from app.schemas.models import PlaygroundChat
from app.services import playground

router = APIRouter(prefix="/api/playground", tags=["playground"])
log = logging.getLogger(__name__)


@router.get("/tools", dependencies=[allowed(Permission.PLAYGROUND_USE)])
def list_tools(_: Actor):
    return playground.available()


@router.post("/chat", dependencies=[allowed(Permission.PLAYGROUND_USE)])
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


@router.post("/chat/stream", dependencies=[allowed(Permission.PLAYGROUND_USE)])
async def chat_stream(body: PlaygroundChat, request: Request, url: DatabaseUrl, actor: Actor):
    """The turn as it happens, one JSON object a line: `reasoning` and `text` pieces as the
    model writes them, `tool` as its calls run, then `done` with the reply `/chat` returns,
    or `error` with a safe message. Closing the request (Stop) stops the stream."""
    events: queue.Queue[dict | None] = queue.Queue()
    stop = threading.Event()
    source = "dashboard" if actor["id"] == "dashboard" else "api"

    def work() -> None:
        try:
            reply = playground.chat_turn(
                body,
                database_url=url,
                source=source,
                user_id=actor["id"],
                stop=stop.is_set,
                emit=events.put,
            )
            events.put({"type": "done", "reply": reply})
        except AppError as exc:
            events.put({"type": "error", "message": str(exc.detail), "status": exc.status_code})
        except Exception:
            log.exception("A streamed Playground turn failed")
            events.put({"type": "error", "message": "The turn failed.", "status": 500})
        finally:
            events.put(None)

    threading.Thread(target=work, name="playground-stream", daemon=True).start()

    async def lines() -> AsyncIterator[bytes]:
        try:
            while True:
                try:
                    event = await asyncio.to_thread(events.get, True, 0.25)
                except queue.Empty:
                    if await request.is_disconnected():
                        return
                    continue
                if event is None:
                    return
                yield (json.dumps(event, default=str) + "\n").encode()
        finally:
            stop.set()

    return StreamingResponse(lines(), media_type="application/x-ndjson")
