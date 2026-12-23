# Flows: backend

Flows are multi-step model work in code: each flow is an llmfy FlowEngine (steps in order,
side by side and joined, by condition, retried) whose nodes ask prompts. These are its own
rules; the project's are in `../../../../AGENTS.md`, and the pages' notes in
`frontend/src/features/flows/AGENTS.md`.

## Where it lives

- `flow.py`: what a flow's code touches. `Flow` (a catalog entry) and `Run` (one run,
  handed to the flow's `build`: `ask` and `engine`). `engine.py`: `Checkpoints`, llmfy's
  checkpointer on trans_flow_checkpoints, and the FlowEngine `Run.engine` makes.
- `graph.py`: a flow's nodes and edges, for the pages' diagram, read from its `build`.
- `catalog.py`: `FLOWS`, the flows there are. `digest.py`: the example, Digest.
- `routes.py`: the catalog, a flow's graph, runs and a run under `/api/flows`. `service.py`: what the
  routes and the job do. `handlers.py`: the `flow.run` job. `prompts.py`: the flows that
  ask each prompt, for Prompts. `permissions.py`: `FlowPermission`, `flows.view` and
  `flows.run`. `schemas.py`: the request body.
- `tables.py`: `trans_flow_runs` and `trans_flow_checkpoints`, made by revisions 0018 and
  0021 (`backend/alembic/versions/flows/`).
- The prompts Digest asks: `backend/prompts/flow-digest-*.md`, which `seed` brings in.
- Tests in `backend/tests/flows/`. Nothing outside these files and
  `frontend/src/features/flows/` imports it.

## Rules

- llmfy is here for its FlowEngine only. Never use its models (`OpenAIChatModel` and the
  rest): every model call is `run.ask(...)`, which is `runs.run_prompt` on the run's
  provider and model, as its job. Usage counts the calls under the job, and they stop when
  the job is cancelled or loses its lease.
- `import llmfy` loads every provider SDK it finds (some 90 MB, and a second or two), and the
  app loads one only when it calls it: take `START` and `END` from `flow.py`, import
  anything else of llmfy's inside a flow's `build`, and `engine.py` only inside functions.
  `test_the_api_and_the_worker_start_without_llmfy` fails otherwise.
- A flow's `build` only adds nodes and edges, on what `run.engine` gives it: the API calls it
  too, to draw the flow (`graph.read`), with an engine that only notes them and a run that
  refuses to ask. A `build` that does more, or that uses more of FlowEngine than
  `add_node`, `add_edge`, `add_conditional_edges`, `register_type` and `build`, still runs,
  but its page has no diagram (the API logs why). One that imports llmfy loads it in the API
  the first time it is drawn. When llmfy gains a way to add edges, `graph.Notes` and
  `engine.Engine` need it too (`test_a_flow_is_drawn_as_llmfy_runs_it`).
- A run keeps its graph (`graph`): its flow's as it was queued, then that of the engine it
  runs on, written by the job each time it starts, so its diagram is what ran, whatever the
  code is now. `current_nodes` are the nodes running, written by the lease holder as each
  starts and finishes, and then where the run failed or stopped. Only the page reads them:
  a write as a node starts that fails is logged, and the run goes on.
- An error fails the node whose doing it was: `Engine` and `Checkpoints` name the node in the
  ones llmfy raises without (a condition's, a result that can't be saved), and
  `Checkpoints.failed_at` finds a reducer's.
- A flow's nodes are plain functions of the state that return their updates. `run.engine`
  runs each in a thread, so a fan-out's branches ask side by side. An async node runs on
  the event loop, and a blocking call in it holds up every other branch.
- Fan out from a node, never from START: llmfy 0.14 accepts `add_edge(START, ["a", "b"])`
  and runs only `a`.
- A node's `RetryPolicy` runs it again on what its `retry_on` lists (every exception by
  default). `run_prompt` already retries the failures a provider never processed, and
  never a timeout, which may be billed: give `retry_on` your own code's exceptions.
- Each attempt at a run is one llmfy session (`invoke_id`), and its checkpoints are
  written by the job's lease holder only: a job that lost its lease stops before its next
  node. llmfy never resumes a session itself (it resumes a fan-out with a failed branch at
  one branch, and ends without the other). Resume requeues the run's job instead, and the
  new attempt runs the flow from START, replaying each node that finished before with what
  it returned then (`Checkpoints.node`, by node, in the order they finished). A node that
  was running runs again, so keep its writes idempotent; its model call may be billed
  twice. A flow must decide the same way on the same state for its replay to hold, and a
  dynamic fan-out (`Send`) runs all its branches again.
- A node that fails leaves the run `failed` and its job failed, in one transaction, so
  Resume can requeue it. **Run again** on that job, in the list of jobs, does the same as
  Resume. A job that stops part-way shows how (interrupted, cancelled); a cancelled run is
  final.
- Take the job's row before the run's in a transaction that writes both (`cancel`, `resume`,
  `delete`, `_close`): in two orders they could wait for each other, and MySQL fails one.
  `tests/flows/test_locks.py` runs when `TEST_DATABASE_URL` names a MySQL server.
- Deleting a run takes its checkpoints (their foreign key cascades); its model calls stay
  in Usage.
