"""How a run's flow runs: llmfy's checkpointer on trans_flow_checkpoints, and the FlowEngine
`Run.engine` makes. Only the `flow.run` job imports it: `import llmfy` loads every provider
SDK it finds, which the API otherwise loads only when it calls a provider."""

import asyncio
import inspect
import logging
from collections import Counter, defaultdict, deque
from collections.abc import Callable
from datetime import datetime
from typing import Any

from llmfy import BaseCheckpointer, FlowEngine, FlowEngineHooks, Send
from llmfy.exception.llmfy_exception import NodeExecutionException
from llmfy.flow_engine.checkpointer.base_checkpointer import Checkpoint, CheckpointMetadata

from app.core.exceptions import Cancelled
from app.core.utils import dumps, loads
from app.db.session import Connection, transaction
from app.features.flows.flow import STOPPED
from app.features.flows.graph import Notes
from app.workers.handlers import JobContext

log = logging.getLogger(__name__)

_REPLAYED = object()


class Checkpoints(BaseCheckpointer):
    """One attempt at a run (a job run of it): llmfy saves a checkpoint after each node
    that finishes, written to trans_flow_checkpoints by the job's lease holder only, so a
    job that lost its lease stops at its next node. The attempt is llmfy's session
    (`invoke_id`), new each time, so llmfy never resumes on its own: it resumes a fan-out
    whose branch failed at one branch, and finishes without the other. A resumed run
    replays instead: a node that finished in an earlier attempt gives what it returned
    then (`finished`, by node, in the order they finished), without being run again.

    A run keeps its checkpoints until it is deleted: `delete` and `clear_all` refuse."""

    def __init__(self, run_id: str, job: JobContext, finished: list[tuple[str, Any]]) -> None:
        self.run_id = run_id
        self.job = job
        self.done = 0  # nodes finished, replayed ones too: the job's progress
        self._earlier: defaultdict[str, deque[Any]] = defaultdict(deque)
        for node, updates in finished:
            self._earlier[node].append(updates)
        # What each node returned this attempt, until llmfy saves its checkpoint.
        self._returned: dict[str, Any] = {}
        # The nodes running now, as the run's row has them, and how many times each: two
        # branches can lead to one node, and a dynamic fan-out (Send) runs one many times.
        self._current: Counter[str] = Counter()
        self._writing = asyncio.Lock()  # side-by-side branches write that row in turn

    def node(self, name: str, func: Callable[[dict[str, Any]], Any]) -> Callable:
        """`func` as llmfy runs it: replayed when it finished before, else in a thread
        (or awaited, when it is async), so a fan-out's branches run side by side."""

        async def run_node(state: dict[str, Any]) -> Any:
            if self._earlier[name]:
                updates = self._earlier[name].popleft()
                self._returned[name] = _REPLAYED
            elif inspect.iscoroutinefunction(func):
                updates = self._returned[name] = await func(state) or {}
            else:
                updates = self._returned[name] = await asyncio.to_thread(func, state) or {}
            self.done += 1
            return updates

        return run_node

    async def starting(self, node: str, state: dict[str, Any]) -> None:
        """llmfy's on_node_start: a job that was cancelled or lost its lease stops here. A
        node that runs (not a replayed one) is among the run's current nodes until its
        checkpoint is saved."""
        if self.job.lost():
            raise Cancelled(STOPPED)
        self.job.progress(self.done, None, node)
        if self._earlier[node]:
            return
        async with self._writing:
            self._current[node] += 1
            await asyncio.to_thread(self._mark)

    def _mark(self) -> None:
        """Only the page reads it: a write that fails is no reason to fail the run."""
        try:
            with transaction(self.job.database_url) as db:
                self._write_current(db)
        except Exception:
            log.exception("couldn't write which nodes the run %s is at", self.run_id)

    def failed_at(self, error: Exception) -> list[str]:
        """The node a run failed at: the one `error` names, as most do, or else the one that
        returned last without a checkpoint, for an error in adding its updates to the state
        (a reducer's). None for an error of no node's."""
        node = getattr(error, "node_name", None) or next(reversed(self._returned), None)
        return [node] if node else []

    def _write_current(self, db: Connection) -> None:
        db.execute(
            "UPDATE trans_flow_runs SET current_nodes=? WHERE id=? AND EXISTS (SELECT 1"
            " FROM trans_jobs WHERE id=? AND status='running' AND lease_token=?)",
            (dumps(sorted(self._current)), self.run_id, self.job.job_id, self.job.lease_token),
        )

    async def save(self, checkpoint: Checkpoint) -> None:
        meta = checkpoint.metadata
        returned = self._returned.pop(meta.node, None)
        if returned is _REPLAYED:  # its checkpoint is an earlier attempt's
            return
        # A dynamic fan-out (Send) has one checkpoint for all its branches: none replays.
        updates = None if meta.dispatch_id else returned
        async with self._writing:
            # A dynamic fan-out's one checkpoint is of every time its node ran.
            self._current -= Counter(
                {meta.node: self._current[meta.node] if meta.dispatch_id else 1}
            )
            try:
                await asyncio.to_thread(self._write, checkpoint, updates)
            except Cancelled:
                raise
            except Exception as error:
                raise _failure(meta.node, "its result couldn't be saved", error) from error

    def _write(self, checkpoint: Checkpoint, updates: Any) -> None:
        meta = checkpoint.metadata
        with transaction(self.job.database_url) as db:
            written = db.execute(
                "INSERT INTO trans_flow_checkpoints (id, run_id, invoke_id, node, prev_node,"
                " step, updated_fields, attempt, dispatch_id, updates, state, created_at)"
                " SELECT ?,?,?,?,?,?,?,?,?,?,?,? FROM trans_jobs"
                " WHERE id=? AND status='running' AND lease_token=?",
                (
                    meta.checkpoint_id,
                    self.run_id,
                    meta.session_id,
                    meta.node,
                    meta.prev_node,
                    meta.step,
                    dumps(meta.updated_fields),
                    meta.attempt,
                    meta.dispatch_id,
                    None if updates is None else dumps(updates),
                    dumps(checkpoint.state),
                    meta.created_at.isoformat(timespec="milliseconds"),
                    self.job.job_id,
                    self.job.lease_token,
                ),
            ).rowcount
            if not written:
                raise Cancelled(
                    "The job was cancelled or interrupted; the checkpoint wasn't saved."
                )
            self._write_current(db)

    def _read(self, session_id: str, checkpoint_id: str | None, limit: int) -> list[Checkpoint]:
        """The attempt's checkpoints, newest first."""
        where = "run_id=? AND invoke_id=?" + (" AND id=?" if checkpoint_id else "")
        with transaction(self.job.database_url) as db:
            rows = db.execute(
                f"SELECT * FROM trans_flow_checkpoints WHERE {where}"
                " ORDER BY created_at DESC, step DESC LIMIT ?",
                (self.run_id, session_id, *([checkpoint_id] if checkpoint_id else []), limit),
            ).fetchall()
        return [
            Checkpoint(
                CheckpointMetadata(
                    checkpoint_id=row["id"],
                    session_id=row["invoke_id"],
                    run_id=row["invoke_id"],
                    created_at=datetime.fromisoformat(row["created_at"]),
                    node=row["node"],
                    prev_node=row["prev_node"],
                    step=row["step"],
                    updated_fields=loads(row["updated_fields"], []),
                    attempt=row["attempt"],
                    dispatch_id=row["dispatch_id"],
                ),
                loads(row["state"], {}),
            )
            for row in rows
        ]

    async def load(self, session_id: str, checkpoint_id: str | None = None) -> Checkpoint | None:
        found = await asyncio.to_thread(self._read, session_id, checkpoint_id, 1)
        return found[0] if found else None

    async def list(self, session_id: str, limit: int = 10) -> list[Checkpoint]:
        return await asyncio.to_thread(self._read, session_id, None, limit)

    async def delete(self, session_id: str, checkpoint_id: str | None = None) -> None:
        raise NotImplementedError("A run keeps its checkpoints: delete the run instead.")

    async def clear_all(self) -> None:
        raise NotImplementedError("A run keeps its checkpoints: delete the run instead.")


def _failure(node: str, what: str, error: Exception) -> NodeExecutionException:
    """An error of llmfy's that names its node, for one that llmfy raises without."""
    return NodeExecutionException(f"Node '{node}': {what}: {error}", node_name=node, attempt=1)


class Engine(FlowEngine):
    """A FlowEngine whose nodes run as `Checkpoints.node` runs them, and which knows its graph
    (`notes`). A condition that fails, or answers none of its targets, fails its node."""

    def __init__(self, checkpoints: Checkpoints, state: type, **options: Any) -> None:
        hooks = FlowEngineHooks(on_node_start=checkpoints.starting)
        super().__init__(state, checkpointer=checkpoints, hooks=hooks, **options)
        self._checkpoints = checkpoints
        self.notes = Notes()

    def add_node(self, name: str, func: Callable, **options: Any) -> None:
        super().add_node(name, self._checkpoints.node(name, func), **options)
        self.notes.add_node(name)

    def add_edge(self, source: str, target: str | list[str]) -> None:
        super().add_edge(source, target)
        self.notes.add_edge(source, target)

    def add_conditional_edges(
        self, source: str, condition_func: Callable, targets: list[str] | dict[Any, str]
    ) -> None:
        async def decide(state: dict[str, Any]) -> Any:
            try:
                answer = condition_func(state)
                if inspect.isawaitable(answer):
                    answer = await answer
                if not isinstance(answer, (Send, list)) and answer not in targets:
                    raise ValueError(f"{answer!r} is none of {', '.join(map(repr, targets))}")
            except Exception as error:
                raise _failure(source, "its condition failed", error) from error
            return answer

        super().add_conditional_edges(source, decide, targets)
        self.notes.add_conditional_edges(source, condition_func, targets)
