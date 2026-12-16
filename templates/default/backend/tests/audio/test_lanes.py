"""Audio's lanes: threads of their own, and one piece of a person's work on them at a time."""

import asyncio
import threading
from collections.abc import Callable

import pytest

from app.core.exceptions import Cancelled
from app.features.audio.lanes import Lane, person


class Asking:
    """What a lane asks of a request: whether it was closed."""

    def __init__(self) -> None:
        self.closed = False

    async def is_disconnected(self) -> bool:
        return self.closed


def member(member_id: str) -> dict:
    """A member's actor: every bearer key's `id` is "api", whoever holds it."""
    return {"id": "api", "member": {"id": member_id, "name": member_id}}


async def until(condition: Callable[[], bool]) -> None:
    for _ in range(1000):
        if condition():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("It never happened.")


class Work:
    """Records what ran, and on which threads; "a1" holds its thread until `gate` is set."""

    def __init__(self) -> None:
        self.gate = threading.Event()
        self.ran: list[str] = []
        self.threads: set[str] = set()

    def __call__(self, name: str) -> str:
        self.ran.append(name)
        self.threads.add(threading.current_thread().name.rsplit("_", 1)[0])
        if name == "a1":
            self.gate.wait(10)
        return name


def test_a_person_is_their_member_and_the_owner_is_one_person() -> None:
    assert person(member("m-1")) == "m-1"
    assert person({"id": "dashboard", "member": {"id": "m-1", "name": "x"}}) == "m-1"
    assert person({"id": "dashboard", "member": None}) == person({"id": "api", "member": None})


def test_a_persons_next_work_waits_until_their_last_ends_even_once_its_request_went() -> None:
    lane = Lane(2, "lane-test")
    work = Work()

    async def main() -> None:
        first = asyncio.ensure_future(lane.run(Asking(), member("a"), work, "a1"))
        await until(lambda: work.ran == ["a1"])
        second = asyncio.ensure_future(lane.run(Asking(), member("a"), work, "a2"))
        # Someone else takes the other thread meanwhile.
        assert await asyncio.wait_for(lane.run(Asking(), member("b"), work, "b1"), 10) == "b1"
        first.cancel()  # its request went away; its work still runs, and still holds a's turn
        await asyncio.sleep(0.6)
        assert work.ran == ["a1", "b1"] and not second.done()
        work.gate.set()
        assert await asyncio.wait_for(second, 10) == "a2"

    asyncio.run(main())
    assert work.ran == ["a1", "b1", "a2"]
    assert work.threads == {"lane-test"}


def test_a_request_closed_while_it_waits_for_its_turn_starts_nothing() -> None:
    lane = Lane(2, "lane-test")
    work = Work()

    async def main() -> None:
        first = asyncio.ensure_future(lane.run(Asking(), member("a"), work, "a1"))
        await until(lambda: work.ran == ["a1"])
        closing = Asking()
        waiting = asyncio.ensure_future(lane.run(closing, member("a"), work, "a2"))
        await asyncio.sleep(0.05)
        closing.closed = True
        with pytest.raises(Cancelled):
            await asyncio.wait_for(waiting, 10)
        work.gate.set()
        assert await asyncio.wait_for(first, 10) == "a1"
        # The turn came back: a's next runs at once.
        assert await asyncio.wait_for(lane.run(Asking(), member("a"), work, "a3"), 10) == "a3"

    asyncio.run(main())
    assert work.ran == ["a1", "a3"]
