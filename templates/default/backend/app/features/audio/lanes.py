"""Where audio's slow work runs: a decode of an upload, and speech. Each has threads of its
own, never asyncio's default executor, which the playground, runs and Flows wait on; and
each person has one piece of it on them at a time, so no one holds every thread. A
person's turn lasts until their work ends, which may be after the request that started it
has gone (a decode isn't stopped part-way): sending more requests and closing them takes
no more than the one thread.
"""

import asyncio
import contextvars
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from fastapi import Request

from app.core.exceptions import Cancelled

# How often a request waiting for its person's turn looks whether it was closed.
POLL_SECONDS = 0.25


def person(actor: dict[str, Any]) -> str:
    """Who acts: their member's id, or "" for the owner's key. (`actor["id"]` says only how
    they signed in, the same for everyone who did it that way.)"""
    member = actor.get("member")
    return member["id"] if member else ""


class Lane:
    """`workers` threads for one kind of audio work, and whose work is on them."""

    def __init__(self, workers: int, name: str) -> None:
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix=name)
        self._lock = threading.Lock()
        self._busy: set[str] = set()

    def _take(self, who: str) -> bool:
        with self._lock:
            if who in self._busy:
                return False
            self._busy.add(who)
            return True

    def _free(self, who: str) -> None:
        with self._lock:
            self._busy.discard(who)

    async def run[T](
        self,
        request: Request,
        actor: dict[str, Any],
        func: Callable[..., T],
        /,
        *args: Any,
        **kwargs: Any,
    ) -> T:
        """`func(*args, **kwargs)` on the lane's threads, once the actor's earlier work on
        them has ended. A request closed while it waits starts nothing (Cancelled)."""
        who = person(actor)
        while not self._take(who):
            if await request.is_disconnected():
                raise Cancelled("The request was closed.")
            await asyncio.sleep(POLL_SECONDS)
        try:
            work = self._pool.submit(contextvars.copy_context().run, func, *args, **kwargs)
        except BaseException:
            self._free(who)
            raise
        work.add_done_callback(lambda _: self._free(who))
        return await asyncio.wrap_future(work)


# A decode is slow and works the CPU: two at a time. Speech mostly waits on its provider.
DECODING = Lane(2, "audio-decode")
SPEAKING = Lane(4, "audio-speech")
