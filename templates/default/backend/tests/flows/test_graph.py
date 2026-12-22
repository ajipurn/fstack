"""A flow's graph, and what a run's drawing reads: the graph it ran on, and the nodes it is
at."""

import asyncio
import operator
import threading
import time
from dataclasses import replace
from typing import Annotated, Any, TypedDict

import pytest
from fastapi.testclient import TestClient

from app.features.flows import catalog, digest, graph
from app.features.flows.engine import Checkpoints
from app.features.flows.flow import END, START, Flow, Run
from app.workers import worker
from app.workers.handlers import JobContext
from tests.flows.test_flows import Asked, detail, failing, nodes, start
from tests.flows.test_flows import asked as asked
from tests.flows.test_flows import provider as provider


class Draft(TypedDict, total=False):
    text: str
    tries: int
    kind: str


class Counted(TypedDict, total=False):
    text: str
    total: Annotated[int, operator.add]  # fails on a state that has no total yet


def build_review(run: Run) -> Any:
    """Conditions of both kinds, one that loops back, and llmfy's own names."""
    from llmfy import RetryPolicy

    flow = run.engine(Draft, max_steps=20)
    flow.add_node("write", lambda s: {"tries": s.get("tries", 0) + 1}, retry=RetryPolicy())
    flow.add_node("review", lambda s: {})
    flow.add_node("short", lambda s: {"kind": "short"})
    flow.add_node("long", lambda s: {"kind": "long"})
    flow.add_edge(START, "write")
    flow.add_edge("write", "review")
    flow.add_conditional_edges("review", lambda s: s["tries"] > 1, {True: "short", False: "write"})
    flow.add_conditional_edges("short", lambda s: "long", ["long", END])
    flow.add_edge("long", END)
    return flow.build()


REVIEW = replace(digest.FLOW, name="review", title="Review", build=build_review)


def edge(source: str, target: str, when: str | None = None) -> dict[str, str | None]:
    return {"source": source, "target": target, "when": when}


def build_overridden(run: Run) -> Any:
    """What llmfy accepts but doesn't run: a second start, and a condition given again."""
    flow = run.engine(Draft)
    for name in ("a", "b", "c"):
        flow.add_node(name, lambda s: {})
    flow.add_edge(START, ["a", "b"])
    flow.add_conditional_edges("a", lambda s: "b", ["b", END])
    flow.add_conditional_edges("a", lambda s: "c", ["c", END])
    flow.add_edge("b", END)
    flow.add_edge("c", END)
    return flow


OVERRIDDEN = replace(digest.FLOW, name="overridden", build=build_overridden)


def as_llmfy_runs_it(flow: Flow) -> dict[str, Any]:
    """The graph llmfy compiles from the engine a run of `flow` really runs on."""
    job = JobContext("", "", None, lambda: False)
    engine = flow.build(Run("", "", "", job, Checkpoints("", job, [])))
    engine.build()
    edges = []
    for source, one in engine._engine_loop.graph.outgoing.items():
        if one.condition is None:
            targets = one.targets[:1] if source == START else one.targets
            edges += [edge(source, target) for target in targets]
        else:
            answers = one.target_map or {target: target for target in one.targets}
            edges += [edge(source, target, str(answer)) for answer, target in answers.items()]
    drawn = {"nodes": [name for name in engine.nodes if name not in (START, END)], "edges": edges}
    # What a run keeps is the same.
    assert ordered(engine.notes.graph()) == ordered(drawn)
    return drawn


def ordered(drawn: Any) -> dict[str, Any]:
    return {**drawn, "edges": sorted(drawn["edges"], key=str)}


@pytest.mark.parametrize("flow", [*catalog.FLOWS, REVIEW, OVERRIDDEN], ids=lambda flow: flow.name)
def test_a_flow_is_drawn_as_llmfy_runs_it(flow: Flow) -> None:
    assert ordered(graph.read(flow)) == ordered(as_llmfy_runs_it(flow))


def test_start_and_end_are_llmfys() -> None:
    import llmfy

    assert (llmfy.START, llmfy.END) == (START, END)


def test_a_flow_shows_its_nodes_and_edges(client: TestClient) -> None:
    assert client.get("/api/flows/digest/graph").json() == {
        "nodes": ["summarize", "headline", "key_points", "compose"],
        "edges": [
            edge(START, "summarize"),
            edge("summarize", "headline"),
            edge("summarize", "key_points"),
            edge("headline", "compose"),
            edge("key_points", "compose"),
            edge("compose", END),
        ],
    }
    assert client.get("/api/flows/nope/graph").status_code == 404


def test_a_condition_says_what_takes_each_edge() -> None:
    drawn = graph.read(REVIEW)
    assert drawn is not None
    assert [e for e in drawn["edges"] if e["when"] is not None] == [
        edge("review", "short", "True"),
        edge("review", "write", "False"),
        edge("short", "long", "long"),
        edge("short", END, END),
    ]


def asks_while_building(run: Run) -> Any:
    run.ask("flow-digest-summary", {"text": "x"})
    return digest.build(run)


def names_a_missing_node(run: Run) -> Any:
    flow = digest.build(run)
    flow.add_edge("compose", "nowhere")
    return flow


@pytest.mark.parametrize("build", [asks_while_building, names_a_missing_node])
def test_a_flow_that_cant_be_drawn_still_runs_to_its_outcome(
    client: TestClient,
    provider: dict,
    asked: Asked,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
    build: Any,
) -> None:
    monkeypatch.setattr(catalog, "FLOWS", (replace(digest.FLOW, build=build),))
    response = client.get("/api/flows/digest/graph")
    assert response.status_code == 200 and response.json() is None
    assert asked.calls == []  # drawing a flow asks no model
    run = start(client, provider)
    assert run["graph"] is None
    worker.process_one(database)
    ended = detail(client, run)
    if build is asks_while_building:  # drawn from the engine it ran on
        assert ended["status"] == "completed" and len(ended["graph"]["nodes"]) == 4
    else:
        assert ended["status"] == "failed" and "nowhere" in ended["error"]
        assert ended["graph"] is None


def test_a_run_keeps_the_graph_it_ran_on(
    client: TestClient,
    provider: dict,
    asked: Asked,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    drawn = client.get("/api/flows/digest/graph").json()
    asked.before = failing("flow-digest-summary")
    run = start(client, provider)
    assert run["graph"] == drawn and run["current_nodes"] == []
    worker.process_one(database)
    monkeypatch.setattr(catalog, "FLOWS", (replace(REVIEW, name="digest"),))
    assert detail(client, run)["graph"] == drawn
    # Resumed, it runs the code there is now.
    resumed = client.post(f"/api/flows/runs/{run['id']}/resume").json()
    assert resumed["graph"] == drawn
    worker.process_one(database)
    assert detail(client, run)["graph"]["nodes"] == ["write", "review", "short", "long"]


def test_a_flow_built_for_its_run_is_drawn_as_that_run_had_it(
    client: TestClient, provider: dict, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def build(run: Run) -> Any:
        flow = run.engine(Draft)
        flow.add_node("write", lambda s: {})
        flow.add_edge(START, "write")
        if run.model.startswith("gpt-"):
            flow.add_node("review", lambda s: {})
            flow.add_edge("write", "review")
            flow.add_edge("review", END)
        else:
            flow.add_edge("write", END)
        return flow

    done = run_on(monkeypatch, client, provider, database, build)
    assert nodes(done) == done["graph"]["nodes"] == ["write", "review"]


def test_a_run_says_which_nodes_it_is_at(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    """Both branches while they run, the one that failed after that, none once it is done."""
    both = threading.Barrier(2, timeout=5)
    seen: list[list[str]] = []
    fail = failing("flow-digest-points")
    run = start(client, provider)

    def before(key: str, variables: dict | None) -> None:
        if key == "flow-digest-summary":
            seen.append(detail(client, run)["current_nodes"])
            return
        if both.wait() == 0:
            seen.append(detail(client, run)["current_nodes"])
        both.wait()
        fail(key, variables)

    asked.before = before
    worker.process_one(database)
    assert seen == [["summarize"], ["headline", "key_points"]]
    failed = detail(client, run)
    assert failed["status"] == "failed" and failed["current_nodes"] == ["key_points"]

    asked.before = lambda key, variables: None
    client.post(f"/api/flows/runs/{run['id']}/resume")
    worker.process_one(database)
    done = detail(client, run)
    assert done["status"] == "completed" and done["current_nodes"] == []


def run_on(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, provider: dict, database: str, build: Any
) -> dict:
    """A run of a flow with this `build`, once the worker is done with it."""
    monkeypatch.setattr(catalog, "FLOWS", (replace(digest.FLOW, build=build),))
    run = start(client, provider)
    worker.process_one(database)
    return detail(client, run)


@pytest.mark.parametrize(
    ("returned", "condition", "error"),
    [
        ({}, lambda s: s["nope"], "Node 'bad': its condition failed: 'nope'"),
        ({}, lambda s: "maybe", "its condition failed: 'maybe' is none of"),
        ({"total": 1}, None, "NoneType"),  # llmfy adds it to the state, and names no node
        ({"text": {("a", "b"): 1}}, None, "Node 'bad': its result couldn't be saved"),
    ],
    ids=["condition raises", "condition answers no target", "reducer raises", "can't be saved"],
)
def test_a_run_failed_at_the_node_whose_doing_it_was(
    client: TestClient,
    provider: dict,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
    returned: dict,
    condition: Any,
    error: str,
) -> None:
    """Not at `slow`, which runs beside it."""
    running = threading.Event()

    def slow(_: Any) -> dict:
        running.set()
        time.sleep(0.4)
        return {}

    def bad(_: Any) -> dict:
        assert running.wait(5)
        return returned

    def build(run: Run) -> Any:
        flow = run.engine(Counted)
        flow.add_node("split", lambda s: {})
        flow.add_node("slow", slow)
        flow.add_node("bad", bad)
        flow.add_edge(START, "split")
        flow.add_edge("split", ["slow", "bad"])
        flow.add_edge("slow", END)
        if condition:
            flow.add_conditional_edges("bad", condition, {"yes": END, "no": END})
        else:
            flow.add_edge("bad", END)
        return flow

    failed = run_on(monkeypatch, client, provider, database, build)
    assert failed["status"] == "failed" and error in failed["error"]
    assert failed["current_nodes"] == ["bad"]


def test_a_branch_that_finished_is_not_running_nor_is_a_replayed_one(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    seen: list[list[str]] = []

    def before(key: str, _: dict | None) -> None:
        if key == "flow-digest-points":
            seen.append(once(lambda: "headline" in nodes(detail(client, run)), client, run))
            if len(seen) == 1:
                raise RuntimeError("Not yet.")

    asked.before = before
    worker.process_one(database)
    client.post(f"/api/flows/runs/{run['id']}/resume")
    worker.process_one(database)
    assert detail(client, run)["status"] == "completed"
    assert seen == [["key_points"], ["key_points"]]


def once(ready: Any, client: TestClient, run: dict) -> list[str]:
    """The nodes the run is at, once `ready()`."""
    until = time.monotonic() + 5
    while not ready():
        assert time.monotonic() < until
        time.sleep(0.01)
    return detail(client, run)["current_nodes"]


def test_a_node_two_branches_run_is_running_until_both_are_done(
    client: TestClient, provider: dict, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    both = threading.Barrier(2, timeout=5)
    seen: list[list[str]] = []

    def fix(_: Any) -> dict:
        if both.wait() == 0:
            [run] = client.get("/api/flows/runs").json()
            seen.append(once(lambda: "fix" in nodes(detail(client, run)), client, run))
        return {}

    def build(run: Run) -> Any:
        flow = run.engine(Draft)
        for name in ("draft", "legal", "style"):
            flow.add_node(name, lambda s: {})
        flow.add_node("fix", fix)
        flow.add_edge(START, "draft")
        flow.add_edge("draft", ["legal", "style"])
        for name in ("legal", "style"):
            flow.add_conditional_edges(name, lambda s: "fix", ["fix", END])
        flow.add_edge("fix", END)
        return flow

    done = run_on(monkeypatch, client, provider, database, build)
    assert done["status"] == "completed", done["error"]
    assert nodes(done).count("fix") == 2 and seen == [["fix"]]


def test_a_dynamic_fan_out_is_done_once_all_its_branches_are(
    client: TestClient, provider: dict, database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[list[str]] = []

    def join(_: Any) -> dict:
        [run] = client.get("/api/flows/runs").json()
        seen.append(detail(client, run)["current_nodes"])
        return {}

    def build(run: Run) -> Any:
        from llmfy import Send

        flow = run.engine(Draft)
        flow.add_node("split", lambda s: {})
        flow.add_node("part", lambda s: {})
        flow.add_node("join", join)
        flow.add_edge(START, "split")
        flow.add_conditional_edges("split", lambda s: [Send("part", s), Send("part", s)], ["part"])
        flow.add_edge("part", "join")
        flow.add_edge("join", END)
        return flow

    done = run_on(monkeypatch, client, provider, database, build)
    assert done["status"] == "completed", done["error"]
    assert seen == [["join"]]


def test_a_job_that_lost_its_lease_doesnt_say_where_the_run_is(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    seen: list[list[str]] = []

    def before(key: str, _: dict | None) -> None:
        if key == "flow-digest-summary":
            old = JobContext(run["job_id"], database, None, lambda: False, lease_token="an old one")
            asyncio.run(Checkpoints(run["id"], old, []).starting("compose", {}))
            seen.append(detail(client, run)["current_nodes"])

    asked.before = before
    worker.process_one(database)
    assert seen == [["summarize"]]


def test_a_run_goes_on_when_where_it_is_cant_be_written(
    client: TestClient,
    provider: dict,
    asked: Asked,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    write, failures = Checkpoints._write_current, ["the database is away"]

    def failing_once(self: Checkpoints, db: Any) -> None:
        if failures:
            raise RuntimeError(failures.pop())
        write(self, db)

    monkeypatch.setattr(Checkpoints, "_write_current", failing_once)
    run = start(client, provider)
    worker.process_one(database)
    assert detail(client, run)["status"] == "completed" and not failures


def test_a_stopped_run_stays_at_the_nodes_it_was_running(
    client: TestClient, provider: dict, asked: Asked, database: str
) -> None:
    run = start(client, provider)
    asked.before = lambda key, _: client.post(f"/api/flows/runs/{run['id']}/cancel")
    worker.process_one(database)
    stopped = detail(client, run)
    assert stopped["status"] == "cancelled" and stopped["checkpoints"] == []
    assert stopped["current_nodes"] == ["summarize"]
