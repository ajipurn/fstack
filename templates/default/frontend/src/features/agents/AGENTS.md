# Agents: dashboard

The Agents pages' notes. The dashboard's rules are in `../../../AGENTS.md`, and the API's in
`backend/app/features/agents/AGENTS.md`.

- `module.ts` adds the pages at `/agents` (the list, an agent, a session and a run), its tab
  right after the Playground, and what opens them (`agents.view`). The tab's
  `useAgentsBranch` folds its sidebar row open to each agent, with its runs as badge, and to
  New agent (`/agents?new`) for `agents.edit`.
- Making, editing and deleting agents need `agents.edit`. Starting, continuing and deleting
  sessions, and approving, cancelling and resuming runs need `agents.run`. The pages hide
  what a role can't do (`useCan(...)`), but pui's AgentRun always draws approve and reject:
  the API's 403 says why. An agent's instructions are a prompt: changing them needs
  `prompts.edit`.
- Its keys and endpoints are its own (`hooks.ts`): `/agents`, `/agents/tools`,
  `/agents/{id}/sessions`, `/agent-sessions/{id}` and `/agent-runs/{id}`. The pages poll a
  session and a run while it is queued or running.
- A session's page is a `workbench` of three panes (`data-panes="3"` in `styles/layout.css`):
  the conversation, the trace and the picked span's details, under the session's facts and
  timeline (pui's AgentTimeline, fed by `session.ts`). It fills the window once the content
  area is wide enough, and its panes scroll inside.
- The conversation is pui's AiChat (`SessionChat.tsx`), whose messages are the session's runs,
  fed by `chat.ts`. `useChatAttach` in `lib/hooks.ts` is its `onAttach`.
- The trace (`SessionTrace.tsx`) is the session's turns and what happened in each, as a tree
  of spans to pick from: a `.trace-row` each (`styles/kit.css`), indented by depth.
- A run's page is pui's AgentRun, fed by `runs.ts`; `section.agent-run` in `styles/pui.css`
  gives it the column's width.
