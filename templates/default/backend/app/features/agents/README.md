# Agents

An agent works on an input with tools until it answers. Its instructions are a prompt,
`agent-<name>`, that **New agent** creates and publishes with `{{input}}` as its user
message. Change the instructions in **Prompts**: a new version applies to sessions started
after it is active. Prompts lists the agent under its prompt, and the prompt can't be
deleted while the agent is there. An agent also names a provider, a model, the tools it may
call (`tools.registered()`: the core's and every feature's) and how many turns it gets.

People talk to an agent in sessions. A session keeps the prompt version, provider and
model it started with, and each input to it is a run, its next turn, which can carry
images. A run sees the session's completed turns before it (their inputs, model turns, tool
results and answers); a turn that failed or was cancelled is left out. A session takes its
next input only once its last turn finished (a session whose turn stopped part-way is
`stopped` until that turn is resumed or cancelled). The worker advances each run, so start
`uv run tasks.py worker`.

An agent's page lists its sessions; **Start session** opens a new one. A session's page
shows its facts (status, model, turns, tool calls, tokens, cost), a timeline of its model
turns, tool calls and waits for an approval, and three panes: the conversation, whose
messages are the session's next turns; the trace (each turn, its model turns, and each call
under them); and the picked span's details (an input and answer, a model turn's text,
calls, tokens and cost, with its request and response when `APP_LOG_LLM_PAYLOADS` keeps
them, a call's arguments and output). A retry or an edit of a reply that completed starts a
new session from that message; retrying one that failed goes on in the session. Stop cancels
a turn going, and so does another message, a retry or an edit; leaving the page or New chat
leaves it going.

Every model turn, tool call and approval is a step in the run's journal
(`trans_agent_steps`), and a model turn names the request it made (`call_id`). A run that
starts again replays its journal instead of asking the model again. A tool that changes
something waits for a person: `save_note` ships as the example. The run stops as
`waiting`, and **Approve** or **Reject** queues it to carry on. A job that lost its worker
shows `interrupted`. **Resume** runs it again, and only a model turn that was in flight is
asked again, which the provider may bill twice. From code, `POST /api/agents/{id}/sessions`
starts a session with its first input, `POST /api/agent-sessions/{id}/runs` sends the next
one, `GET /api/agent-sessions/{id}` reads a session with its turns, their journals and its
requests, `DELETE` deletes it with its runs (their calls stay in Usage), and
`GET /api/agent-runs/{id}` reads a run.

Roles: `agents.view` looks at agents and their sessions, `agents.edit` creates, changes and
deletes agents, and `agents.run` starts and continues sessions, approves or rejects calls,
and sends images with an input. Admin and Editor hold all three, and Viewer `agents.view`.

Agents is a feature: its code is in `backend/app/features/agents/` and
`frontend/src/features/agents/`, its tables come from revision 0016
(`backend/alembic/versions/agents/`), and its tests are in `backend/tests/agents/`.
