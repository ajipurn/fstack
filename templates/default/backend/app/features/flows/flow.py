"""What a flow's code touches: `Flow`, the catalog's entry, and `Run`, one run of it.

A flow's `build(run)` makes its llmfy FlowEngine with `run.engine(State)`, adds its nodes
and edges, and returns it (built or not). Each node is a plain function of the state that
returns its updates, and asks a model with `run.ask(prompt_key, variables)`.

    def build(run: Run) -> "FlowEngine":
        flow = run.engine(State)
        flow.add_node("summarize", lambda s: {"summary": run.ask("x", {"text": s["text"]}).text})
        flow.add_edge(START, "summarize")
        flow.add_edge("summarize", END)
        return flow

START and END are this module's. Import anything else of llmfy's (RetryPolicy, Send) inside
`build`: `import llmfy` loads every provider SDK it finds, and the API, which reads the
catalog as it starts, otherwise loads one only when it calls it. `build` only adds nodes and
edges, since the API calls it too, to draw the flow (graph.py).

Every model call goes through `runs.run_prompt`, never through llmfy's models.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel

from app.services import runs
from app.workers.handlers import JobContext

if TYPE_CHECKING:
    from llmfy import FlowEngine

    from app.features.flows.engine import Checkpoints

START, END = "__start__", "__end__"  # llmfy's, here so that a flow needn't import it
STOPPED = "Run stopped."


@dataclass(frozen=True)
class Run:
    """One run of a flow, handed to its `build`."""

    run_id: str
    provider: str  # a provider's id
    model: str
    job: JobContext  # the job carrying the run: its id, user, lease and database
    checkpoints: "Checkpoints"

    def ask(
        self, prompt_key: str, variables: dict[str, Any] | None = None, **options: Any
    ) -> runs.RunResult:
        """Run a prompt (`runs.run_prompt`) on the run's provider and model, or on the
        `provider` and `model` that `options` name, with run_prompt's other options
        (`output`, `temperature`, `retries`…). It runs as the run's job, so Usage counts it
        under the job, and stops when the job does."""
        return runs.run_prompt(
            prompt_key,
            variables,
            **{"provider": self.provider, "model": self.model, **options},
            database_url=self.job.database_url,
            source="job",
            user_id=self.job.user_id,
            job_id=self.job.job_id,
            stop=self.job.lost,
        )

    def engine(self, state: type, **options: Any) -> "FlowEngine":
        """A FlowEngine on `state` (llmfy's: a TypedDict, its reducers in `Annotated`) whose
        checkpoints are the run's. `options` are FlowEngine's (`max_steps`, `types`). Its
        nodes are plain functions of the state that return their updates: each runs in a
        thread, so a fan-out's branches run side by side. Hooks are the run's own."""
        from app.features.flows.engine import Engine

        return Engine(self.checkpoints, state, **options)


@dataclass(frozen=True)
class Flow:
    """A flow in catalog.FLOWS."""

    name: str  # in its URL (/flows/<name>): lowercase letters, digits and dashes, unique
    title: str
    about: str
    input: type[BaseModel]  # a run's input; its JSON dump is the starting state
    prompts: tuple[str, ...]  # the prompts it asks: Prompts lists the flow under each
    build: Callable[[Run], "FlowEngine"]
