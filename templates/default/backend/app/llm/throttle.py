"""How many requests may be in flight to one provider model at once, learnt from its 429s.

Additive increase, multiplicative decrease (AIMD), as TCP does it: nothing is held back
until the provider rate-limits. Then the allowance drops to half of what was in flight
(once per burst: the other 429s of that burst answer the same overload) and grows back by
one per round of successful requests, up to the ceiling (`APP_LLM_MAX_IN_FLIGHT`). A
request waits for a free slot instead of sending into the limit, and can still be stopped
while it waits.

Per process and thread-safe: the worker's slots and the API's runs each call the model in
a thread of their own (asyncio tasks reach it through `asyncio.to_thread`), and all of
them share one allowance per (provider, model). Separate processes each learn their own.
"""

import threading
import time
from collections.abc import Callable
from typing import Literal

Outcome = Literal["ok", "limited", "failed"]

# 429s that arrive within this long of a cut answer the same burst: one cut for all of them.
BURST_SECONDS = 2.0
# How often a waiting request looks at its `stop`.
POLL_SECONDS = 0.25


class Throttle:
    def __init__(self, ceiling: int) -> None:
        self.ceiling = max(1, ceiling)
        self.allowed = float(self.ceiling)
        self.in_flight = 0
        self._cut_at = float("-inf")
        self._cond = threading.Condition()

    @property
    def limit(self) -> int:
        """Requests allowed in flight right now."""
        return max(1, int(self.allowed))

    def acquire(self, stop: Callable[[], bool]) -> bool:
        """Wait for a slot, waking to check `stop`. True = stopped, and no slot was taken."""
        with self._cond:
            while self.in_flight >= self.limit:
                if stop():
                    return True
                self._cond.wait(POLL_SECONDS)
            self.in_flight += 1
            return False

    def release(self, outcome: Outcome) -> None:
        """Give the slot back: `ok` grows the allowance a little, `limited` (a 429) halves it,
        `failed` (anything else) leaves it as it is."""
        with self._cond:
            if outcome == "limited":
                now = time.monotonic()
                if now - self._cut_at >= BURST_SECONDS:
                    self.allowed = max(1.0, min(self.allowed, self.in_flight) / 2)
                    self._cut_at = now
            elif outcome == "ok":
                self.allowed = min(float(self.ceiling), self.allowed + 1 / self.allowed)
            self.in_flight = max(0, self.in_flight - 1)
            self._cond.notify_all()


_throttles: dict[tuple[str, str], Throttle] = {}
_lock = threading.Lock()


def for_model(provider_id: str, model: str, ceiling: int) -> Throttle:
    """The process's throttle for this provider model, made at `ceiling` on first use."""
    with _lock:
        key = (provider_id, model)
        if key not in _throttles:
            _throttles[key] = Throttle(ceiling)
        return _throttles[key]
