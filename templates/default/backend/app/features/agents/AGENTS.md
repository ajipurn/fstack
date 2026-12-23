# Agents: backend

Agents work on an input with tools until they answer, in sessions people hold with them.
These are its own rules; the project's are in `../../../../AGENTS.md`, and the pages' notes in
`frontend/src/features/agents/AGENTS.md`.

## Where it lives

- `routes.py`: the agents under `/api/agents`, a session under `/api/agent-sessions` and a
  run under `/api/agent-runs`, on one router with the prefix `/api`.
- `service.py`: what the routes and the job do, and a run's and a session's usage (the
  `trans_llm_calls` rows whose `run_id` names their runs).
- `tables.py`: `master_agents`, `trans_agent_sessions`, `trans_agent_runs`,
  `trans_agent_steps` and `trans_agent_notes`, made by revision 0016
  (`backend/alembic/versions/agents/`), which adopts them in a database that has them.
- `handlers.py`: the `agent.run` job. `tools.py`: `save_note`. `prompts.py`: the agents that
  run on each prompt, for Prompts. `permissions.py`: `AgentPermission`, `agents.view`,
  `agents.edit` and `agents.run`. `schemas.py`: the request bodies.
- Tests in `backend/tests/agents/`. Nothing outside these folders and
  `frontend/src/features/agents/` imports it.

## Rules

- An agent's instructions are a prompt, `agent-<name>`, which creating the agent makes and
  publishes with `{{input}}` as its user message. Prompts lists the agent under it
  (`prompts.py`) and refuses to delete it while the agent is there.
- People talk to an agent in sessions (`trans_agent_sessions`): each input is a run, the
  session's next turn (`seq`), and it reads the session's completed turns before it,
  replayed from their journals. A session keeps the prompt version, provider and model it
  started with, and takes its next input only once its last turn finished.
- Runs run as `agent.run` jobs. A step of a run (model turn, tool call, approval) is written
  once per name, by the lease holder only (`INSERT … SELECT … FROM trans_jobs WHERE …
  lease_token=?`), and a run replays its journal before it asks the model anything.
- A tool that changes something (`read_only=False`) waits for a person: the run stops as
  `waiting`, the decision is a step of its own, and a new job carries on. Keep a tool that
  writes idempotent per `(run, step)`: `ToolContext.step` names the step, and `save_note`
  keeps one note per step.
- Take the job's row before the run's in a transaction that writes both (`cancel`, `_close`):
  in two orders they could wait for each other, and MySQL fails one. `tests/agents/test_mysql.py`
  has this and a run's whole way on MySQL, when `TEST_DATABASE_URL` names a server.
- A job that lost its lease is `interrupted` and never resumes by itself (its model turn may
  already be billed): Resume requeues it under its id.
- `agents.run` attaches (its `Spec`): a role that may run agents may send them images
  (`POST /api/uploads/attachments`), as the Playground's users may.
- Each model request is a row in `trans_llm_calls` under the agent's prompt, with the run's
  id in `run_id` (`runs.Recorder(run_id=…)`). Deleting a session takes its runs, their
  journals and notes; their requests stay in Usage.
