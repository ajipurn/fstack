# Flows

A flow is multi-step model work in code: an llmfy FlowEngine whose nodes ask prompts, one
after another, side by side and joined, or by a condition. `app/features/flows/catalog.py`
lists the flows; Digest ships as the example. It summarizes a text, asks for a headline and
key points of the summary side by side, and joins them into one digest in Python. Its
prompts are `backend/prompts/flow-digest-*.md`: `uv run tasks.py seed` brings them into
Prompts, which lists Digest under each and keeps them while it asks them.

A flow of your own is a `Flow` in `FLOWS`: a name (its URL), a title, what it does, the
pydantic model of its input, the prompts it asks, and `build(run)`, which makes its engine
with `run.engine(State)` and asks a prompt with `run.ask(key, variables)`
(`runs.run_prompt` on the run's provider and model). `digest.py` shows each part.

**Flows** lists the flows and their latest runs. A flow's page draws its steps, with a dashed
line where a condition decides. Below it are a form for its input and the provider and model
to run it on, and its runs. The diagram is read from the flow's code: change the code to
change it. Each run is a job, so start `uv run tasks.py worker`.

A run's page shows its status, input and output, the diagram with how each node stands
(done, running, failed), each node as it finished (what it returned, and its try), its model
calls with their tokens and cost, and any error. A node that fails leaves the run failed.
**Resume** runs it again: the nodes that finished give what they gave before, without asking
the model again, and the rest run. **Cancel** stops a run before its next node (a model call
already sent finishes). **Delete** removes a run and its checkpoints; their calls stay in
Usage.

From code, `GET /api/flows` lists the flows with their input's JSON schema, and
`GET /api/flows/{name}/graph` answers a flow's nodes and edges. `POST /api/flows/{name}/runs`
runs one (`{"input": {…}, "provider_id": …, "model": …}`, 422 when the flow's input model
refuses it), `GET /api/flows/runs?flow=` lists runs, and `GET /api/flows/runs/{id}` reads one
with its checkpoints and calls. `POST …/cancel`, `POST …/resume` and `DELETE` do what the
page's buttons do.

Roles: `flows.view` looks at flows and their runs, and `flows.run` runs them and cancels,
resumes and deletes runs. With Members and roles, Admin, Editor and Viewer don't hold them
until you tick them in Configure → Roles.

Flows is a feature: its code is in `backend/app/features/flows/` and
`frontend/src/features/flows/`, its tables come from revisions 0018 and 0021
(`backend/alembic/versions/flows/`), and its tests are in `backend/tests/flows/`. It needs
`llmfy`, for its FlowEngine only.
