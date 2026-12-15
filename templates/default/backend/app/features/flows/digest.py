"""Digest, the flow fstack ships as an example: a summary of a text, then its headline and
key points asked side by side, joined into one digest in Python. Its prompts are
backend/prompts/flow-digest-*.md, which `seed` brings in."""

from typing import TYPE_CHECKING, TypedDict

from pydantic import Field

from app.features.flows.flow import Flow, Run
from app.schemas.models import Model

if TYPE_CHECKING:
    from llmfy import FlowEngine


class DigestInput(Model):
    text: str = Field(min_length=1, max_length=100_000, description="The text to digest")


class Digest(TypedDict, total=False):
    text: str
    summary: str
    headline: str
    points: str
    digest: str


def build(run: Run) -> "FlowEngine":
    from llmfy import END, START  # here, not at the top: see flow.py

    def summarize(state: Digest) -> Digest:
        return {"summary": run.ask("flow-digest-summary", {"text": state["text"]}).text}

    def headline(state: Digest) -> Digest:
        return {"headline": run.ask("flow-digest-headline", {"summary": state["summary"]}).text}

    def key_points(state: Digest) -> Digest:
        return {"points": run.ask("flow-digest-points", {"summary": state["summary"]}).text}

    def compose(state: Digest) -> Digest:
        return {"digest": f"# {state['headline']}\n\n{state['summary']}\n\n{state['points']}"}

    flow = run.engine(Digest)
    flow.add_node("summarize", summarize)
    flow.add_node("headline", headline)
    flow.add_node("key_points", key_points)
    flow.add_node("compose", compose)
    flow.add_edge(START, "summarize")
    # A fan-out goes from a node: from START, llmfy runs only the first target.
    flow.add_edge("summarize", ["headline", "key_points"])
    flow.add_edge("headline", "compose")
    flow.add_edge("key_points", "compose")  # compose waits for both
    flow.add_edge("compose", END)
    return flow


FLOW = Flow(
    name="digest",
    title="Digest",
    about="A summary of a text, then its headline and key points side by side, in one digest",
    input=DigestInput,
    prompts=("flow-digest-summary", "flow-digest-headline", "flow-digest-points"),
    build=build,
)
