"""The per-model throttle: AIMD on 429s, shared by every thread (and asyncio task) of a process."""

import asyncio
import threading
import time

import pytest

from app.llm import throttle
from app.llm.throttle import Throttle


def never() -> bool:
    return False


def test_nothing_is_held_back_until_a_rate_limit() -> None:
    slots = Throttle(4)
    for _ in range(4):
        assert slots.acquire(never) is False
    assert slots.in_flight == 4 and slots.limit == 4


def test_a_rate_limit_halves_what_was_in_flight_once_per_burst(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    slots = Throttle(16)
    for _ in range(8):
        slots.acquire(never)
    slots.release("limited")  # 8 in flight when the provider said 429
    assert slots.limit == 4
    slots.release("limited")  # the same burst: no second cut
    assert slots.limit == 4
    later = time.monotonic() + throttle.BURST_SECONDS + 1
    monkeypatch.setattr(throttle.time, "monotonic", lambda: later)
    slots.release("limited")  # a new burst, 6 in flight: halves again
    assert slots.limit == 2
    for _ in range(5):
        slots.release("failed")  # other failures leave the allowance alone
    assert slots.limit == 2 and slots.in_flight == 0


def test_successes_grow_the_allowance_back_to_the_ceiling() -> None:
    slots = Throttle(4)
    slots.allowed = 1.0
    rounds = 0
    while slots.limit < 4:
        for _ in range(slots.limit):  # one round: as many successes as are allowed
            slots.acquire(never)
        for _ in range(slots.limit):
            slots.release("ok")
        rounds += 1
    assert rounds == 4  # about one more slot per round: 1 → 2 → 2.9 → 3.5 → 4
    for _ in range(50):
        slots.acquire(never)
        slots.release("ok")
    assert slots.allowed == 4.0  # never past the ceiling


def test_a_waiting_request_can_be_stopped() -> None:
    slots = Throttle(1)
    slots.acquire(never)
    started = time.monotonic()
    assert slots.acquire(lambda: time.monotonic() - started > 0.3) is True
    assert slots.in_flight == 1  # the stopped request took no slot


def busy(slots: Throttle, peak: list[int], lock: threading.Lock) -> None:
    slots.acquire(never)
    with lock:
        peak.append(slots.in_flight)
    time.sleep(0.02)
    slots.release("failed")  # keeps the allowance where it is


def test_threads_never_exceed_the_allowance() -> None:
    slots = Throttle(8)
    slots.allowed = 3.0
    peak: list[int] = []
    lock = threading.Lock()
    threads = [threading.Thread(target=busy, args=(slots, peak, lock)) for _ in range(12)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert len(peak) == 12 and max(peak) <= 3 and slots.in_flight == 0


def test_asyncio_tasks_share_it_through_their_threads() -> None:
    slots = Throttle(8)
    slots.allowed = 2.0
    peak: list[int] = []
    lock = threading.Lock()

    async def main() -> None:
        await asyncio.gather(*(asyncio.to_thread(busy, slots, peak, lock) for _ in range(10)))

    asyncio.run(main())
    assert len(peak) == 10 and max(peak) <= 2 and slots.in_flight == 0


def test_one_throttle_per_provider_model() -> None:
    first = throttle.for_model("provider-a", "model-x", 8)
    assert throttle.for_model("provider-a", "model-x", 99) is first
    assert throttle.for_model("provider-a", "model-y", 8) is not first
    assert throttle.for_model("provider-b", "model-x", 8) is not first
    assert first.ceiling == 8
