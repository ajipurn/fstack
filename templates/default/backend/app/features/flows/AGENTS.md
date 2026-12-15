# Flows: backend

Flows are multi-step model work in code: each flow is an llmfy FlowEngine (steps in order,
side by side and joined, by condition, retried) whose nodes ask prompts. These are its own
rules; the project's are in `../../../../AGENTS.md`, and the pages' notes in
`frontend/src/features/flows/AGENTS.md`.

## Where it lives

- `flow.py`: what a flow's code touches. `Flow` (a catalog entry) and `Run` (one run,
  handed to the flow's `build`: `ask` and `engine`). `engine.py`: `Checkpoints`, llmfy's
  checkpointer on trans_flow_checkpoints, and the FlowEngine `Run.engine` makes.
- `catalog.py`: `FLOWS`, the flows there are. `digest.py`: the example, Digest.
- `routes.py`: the catalog, runs and a run under `/api/flows`. `service.py`: what the
  routes and the job do. `handlers.py`: the `flow.run` job. `prompts.py`: the flows that
  ask each prompt, for Prompts. `permissions.py`: `FlowPermission`, `flows.view` and
  `flows.run`. `schemas.py`: the request body.
- `tables.py`: `trans_flow_runs` and `trans_flow_checkpoints`, made by revision 0018
  (`backend/alembic/versions/flows/`).
- The prompts Digest asks: `backend/prompts/flow-digest-*.md`, which `seed` brings in.
- Tests in `backend/tests/flows/`. Nothing outside these files and
  `frontend/src/features/flows/` imports it.

## Rules

- llmfy is here for its FlowEngine only. Never use its models (`OpenAIChatModel` and the
  rest): every model call is `run.ask(...)`, which is `runs.run_prompt` on the run's
  provider and model, as its job. Usage counts the calls under the job, and they stop when
  the job is cancelled or loses its lease.
- `import llmfy` loads every provider SDK it finds, and the app loads one only when it
  calls it: import llmfy inside a flow's `build` (digest.py does), and `engine.py` only
  inside functions. `test_the_api_and_the_worker_start_without_llmfy` fails otherwise.
- A flow's nodes are plain functions of the state that return their updates. `run.engine`
  runs each in a thread, so a fan-out's branches ask side by side. An async node runs on
  the event loop, and a blocking call in it holds up every other branch.
- Fan out from a node, never from START: llmfy 0.12 accepts `add_edge(START, ["a", "b"])`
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
  Resume can requeue it. A job that stops part-way shows how (interrupted, cancelled); a
  cancelled run is final.
- Deleting a run takes its checkpoints (their foreign key cascades); its model calls stay
  in Usage.
