"""Model calls made while a request waits (a run, a Playground turn): on threads of
their own, never asyncio's default pool, so a long provider round-trip never holds a thread
an upload or other short work needs. A member may have MEMBER_CALLS of them going at once,
429 past that; the owner's key has no such limit. A call counts until its thread is done,
not until its request closes: a provider request already sent keeps its thread until it
returns. Per process, as app/llm/throttle.py is."""

import asyncio
import contextvars
import functools
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from app.core.exceptions import TooManyRequests

# Threads for model calls in this process; a call past them waits for one to come free.
THREADS = 32
# Model calls one member may have going at once, in this process.
MEMBER_CALLS = 4

_pool = ThreadPoolExecutor(max_workers=THREADS, thread_name_prefix="model-call")
_going: dict[str, int] = {}
_lock = threading.Lock()


def _finished(member_id: str) -> None:
    with _lock:
        left = _going.get(member_id, 0) - 1
        if left > 0:
            _going[member_id] = left
        else:
            _going.pop(member_id, None)


def start_call[T](
    actor: dict[str, Any], func: Callable[..., T], /, *args: Any, **kwargs: Any
) -> asyncio.Future[T]:
    """`func(*args, **kwargs)` on the model calls' threads, as `asyncio.to_thread` runs it,
    for the caller to await. TooManyRequests when `actor` is a member with MEMBER_CALLS going."""
    loop = asyncio.get_running_loop()
    member = actor.get("member")
    member_id = member["id"] if member else None
    if member_id is not None:
        with _lock:
            if _going.get(member_id, 0) >= MEMBER_CALLS:
                raise TooManyRequests(
                    f"You have {MEMBER_CALLS} model calls going. Try again once one has finished."
                )
            _going[member_id] = _going.get(member_id, 0) + 1
    call = functools.partial(contextvars.copy_context().run, func, *args, **kwargs)
    try:
        future = _pool.submit(call)
    except BaseException:
        if member_id is not None:
            _finished(member_id)
        raise
    if member_id is not None:
        # Added before wrap_future's own callback, so the count drops before the caller
        # sees the outcome.
        future.add_done_callback(lambda _: _finished(member_id))
    return asyncio.wrap_future(future, loop=loop)
