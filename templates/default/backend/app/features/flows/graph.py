"""A flow's graph, as the dashboard draws it: its nodes, and the edges between them.

The API reads it from the flow's `build`, handed a run that never runs and whose engine
only notes the nodes and edges it is given: no llmfy, no job and no model call. So the
drawing is always the code's, and the API doesn't load every provider SDK for it (a flow
whose `build` imports llmfy itself does load them, the first time its graph is read)."""

import logging
from collections.abc import Callable
from functools import cache
from typing import Any, TypedDict

from app.features.flows.flow import END, START, Flow, Run
from app.workers.handlers import JobContext

log = logging.getLogger(__name__)


class Edge(TypedDict):
    source: str
    target: str
    when: str | None  # what the source's condition returns to take it; None: always taken


class Graph(TypedDict):
    nodes: list[str]  # without START and END, which edges name
    edges: list[Edge]


class Notes:
    """The nodes and edges a `build` gives its engine, kept as llmfy runs them. It stands in
    for the engine when only the graph is wanted, and a run's own engine keeps one too."""

    def __init__(self) -> None:
        self._nodes: list[str] = []
        self._edges: dict[str, list[Edge]] = {}  # by source

    def add_node(self, name: str, *_: Any, **__: Any) -> None:
        if name not in self._nodes:
            self._nodes.append(name)

    def add_edge(self, source: str, target: str | list[str]) -> None:
        edges = self._edges.setdefault(source, [])
        for one in [target] if isinstance(target, str) else target:
            edges.append({"source": source, "target": one, "when": None})
        if source == START:
            del edges[1:]  # llmfy starts at the first alone

    def add_conditional_edges(
        self, source: str, condition_func: Callable, targets: list[str] | dict[Any, str]
    ) -> None:
        by_answer = targets if isinstance(targets, dict) else {name: name for name in targets}
        # A node has one condition: llmfy keeps the last it is given.
        self._edges[source] = [
            {"source": source, "target": target, "when": str(answer)}
            for answer, target in by_answer.items()
        ]

    def register_type(self, _: type) -> None:
        """What a state holds isn't drawn."""

    def build(self) -> "Notes":
        return self

    def graph(self) -> Graph:
        edges = [edge for leaving in self._edges.values() for edge in leaving]
        named = {name for edge in edges for name in (edge["source"], edge["target"])}
        if missing := named - {START, END, *self._nodes}:
            raise ValueError(f"An edge names {', '.join(sorted(missing))}, which is no node.")
        return {"nodes": self._nodes, "edges": edges}


class _Unrun(Run):
    """The run a `build` is handed when only its graph is wanted."""

    def ask(self, prompt_key: str, *_: Any, **__: Any) -> Any:
        raise RuntimeError(f"'{prompt_key}' is asked while the flow is built, not in a node.")

    def engine(self, state: type, **options: Any) -> Any:
        return Notes()


@cache
def _read(flow: Flow) -> Graph:
    nowhere = JobContext(job_id="", database_url="", user_id=None, lost=lambda: False)
    notes: Any = flow.build(_Unrun("", "", "", nowhere, checkpoints=None))
    return notes.graph()


def read(flow: Flow) -> Graph | None:
    """The flow's graph; None, with the reason in the log, for a flow whose `build` can't be
    read this way. It still runs, and a run is drawn from the engine it runs on."""
    try:
        return _read(flow)
    except Exception:
        log.exception("couldn't read the graph of the flow %s", flow.name)
        return None
