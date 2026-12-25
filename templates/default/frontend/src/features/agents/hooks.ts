/** Agents' query/mutation hooks. One place for their keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, del, get, getPage, post, put } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import { pause } from "./chat";
import type {
  Agent,
  AgentCreate,
  AgentRunDetail,
  AgentRunStatus,
  AgentSession,
  AgentSessionStatus,
  AgentSessionSummary,
  AgentSettings,
  AgentSummary,
  AgentTool,
} from "./types";

const agentKeys = {
  agents: ["agents"] as const,
  agent: (id: string) => ["agents", id] as const,
  agentSessions: (id: string) => ["agents", id, "sessions"] as const,
  agentSession: (id: string) => ["agent-session", id] as const,
  agentTools: ["agent-tools"] as const,
  agentRun: (id: string) => ["agent-run", id] as const,
};

// ── reads ───────────────────────────────────────────────────────────────────

// The worker moves a queued or running run (and its session) on; nothing else changes it.
const moving = (status: AgentRunStatus | AgentSessionStatus | undefined) => status === "queued" || status === "running";

export const useAgents = (enabled = true) =>
  useQuery({ queryKey: agentKeys.agents, queryFn: () => get<AgentSummary[]>("/agents"), enabled });
export const useAgentTools = () =>
  useQuery({ queryKey: agentKeys.agentTools, queryFn: () => get<AgentTool[]>("/agents/tools"), staleTime: Infinity });
export const useAgent = (id: string) =>
  useQuery({ queryKey: agentKeys.agent(id), queryFn: () => get<Agent>(`/agents/${encodeURIComponent(id)}`), enabled: !!id });
/** A page of an agent's sessions, newest first, and how many it has. Polled while one moves. */
export const useAgentSessions = (agentId: string, page: { limit: number; offset: number } = { limit: 50, offset: 0 }) =>
  useQuery({
    queryKey: [...agentKeys.agentSessions(agentId), page],
    queryFn: () =>
      getPage<AgentSessionSummary>(
        `/agents/${encodeURIComponent(agentId)}/sessions?${new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) })}`,
      ),
    enabled: !!agentId,
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.items.some((session) => moving(session.status)) ? 1500 : false),
  });
/** Deleted, maybe while its page was open. */
export const isGone = (error: Error | null) => error instanceof ApiError && error.status === 404;

/** Polled while its last turn is queued or running, through an outage too. */
export const useAgentSession = (sessionId: string | null) =>
  useQuery({
    queryKey: agentKeys.agentSession(sessionId ?? ""),
    queryFn: () => get<AgentSession>(`/agent-sessions/${encodeURIComponent(sessionId ?? "")}`),
    enabled: !!sessionId,
    retry: (failures, error) => !isGone(error) && failures < 2,
    refetchInterval: ({ state: { data, error } }) => (!isGone(error) && moving(data?.status) ? 1500 : false),
  });
/** Polled while queued or running. A waiting run stays as it is until a person decides. */
export const useAgentRun = (runId: string) =>
  useQuery({
    queryKey: agentKeys.agentRun(runId),
    queryFn: () => get<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}`),
    enabled: !!runId,
    refetchInterval: (query) => (moving(query.state.data?.status) ? 1500 : false),
  });

// ── writes ──────────────────────────────────────────────────────────────────

const setAgent = (agent: Agent) => {
  queryClient.setQueryData(agentKeys.agent(agent.id), agent);
  void queryClient.invalidateQueries({ queryKey: agentKeys.agents, exact: true });
};

export function useCreateAgent() {
  return useMutation({
    mutationFn: (body: AgentCreate) => post<Agent>("/agents", body),
    onSuccess: (agent) => {
      setAgent(agent);
      void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true }); // its instructions are a new prompt
      notify.success(`Created ${agent.name}`);
    },
  });
}

/** Silent: the form's SaveBar says what went wrong. A conflict (409: someone saved first)
 * reloads the agent, so Discard starts again from what is saved now. */
export function useSaveAgent(id: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: AgentSettings & { revision: number }) => put<Agent>(`/agents/${encodeURIComponent(id)}`, body),
    onSuccess: (agent) => {
      setAgent(agent);
      notify.success(`Saved ${agent.name}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void queryClient.invalidateQueries({ queryKey: agentKeys.agent(id), exact: true });
    },
  });
}

/** Delete these agents. Their runs stay (Usage keeps their calls); their prompts stay in
 * Prompts. The list reloads either way, so one that failed part-way shows what is left. */
export function useDeleteAgents() {
  return useMutation({
    mutationFn: (ids: readonly string[]) => Promise.all(ids.map((id) => del(`/agents/${encodeURIComponent(id)}`))),
    onSuccess: (_, ids) => {
      for (const id of ids) queryClient.removeQueries({ queryKey: agentKeys.agent(id) });
      notify.success(ids.length === 1 ? "Agent deleted" : `Deleted ${ids.length} agents`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: agentKeys.agents, exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true }); // their prompts can go now
    },
  });
}

/** A run of `sessionId` moved: its session, the agent's sessions and the jobs reload. */
const moved = (agentId: string, sessionId: string) => {
  void queryClient.invalidateQueries({ queryKey: agentKeys.agentSession(sessionId) });
  void queryClient.invalidateQueries({ queryKey: agentKeys.agentSessions(agentId) });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

/** A new run was queued: what `moved` reloads, and the agents' run counts. */
const queued = (agentId: string, sessionId: string) => {
  moved(agentId, sessionId);
  void queryClient.invalidateQueries({ queryKey: agentKeys.agents, exact: true });
};

const setRun = (run: AgentRunDetail) => {
  queryClient.setQueryData(agentKeys.agentRun(run.id), run);
  moved(run.agent_id, run.session_id);
};

type Input = { input: string; attachments: string[] };

/** Start a session on an input and its images (ids from `useAttach`); the worker carries
 * its first turn on (`runs[0]`). */
export function useStartAgentSession(agentId: string) {
  return useMutation({
    mutationFn: (body: Input) => post<AgentSession>(`/agents/${encodeURIComponent(agentId)}/sessions`, body),
    onSuccess: (session) => queued(agentId, session.id),
  });
}

/** Delete sessions with their runs; their calls stay in Usage. A turn still going is
 *  cancelled. The list reloads either way, so one that failed part-way shows what is left. */
export function useDeleteAgentSessions(agentId: string) {
  return useMutation({
    mutationFn: (sessionIds: readonly string[]) => Promise.all(sessionIds.map((id) => del(`/agent-sessions/${encodeURIComponent(id)}`))),
    onSuccess: (_, sessionIds) => {
      for (const id of sessionIds) queryClient.removeQueries({ queryKey: agentKeys.agentSession(id) });
      notify.success(sessionIds.length === 1 ? "Session deleted" : `Deleted ${sessionIds.length} sessions`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: agentKeys.agentSessions(agentId) });
      void queryClient.invalidateQueries({ queryKey: agentKeys.agents, exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
    },
  });
}

// ── the agent page's chat: plain requests, for AiChat's `respond` ───────────────

/** Start a session on the chat's first message and its images. Not aborted with the
 * reply: the chat cancels the run it makes instead. */
export async function startSession(agentId: string, body: Input) {
  const session = await post<AgentSession>(`/agents/${encodeURIComponent(agentId)}/sessions`, body);
  queryClient.setQueryData(agentKeys.agentSession(session.id), session);
  queued(agentId, session.id);
  return session;
}

/** Queue the session's next turn on a chat message; 409 while its last one hasn't finished. */
export async function sendToSession(sessionId: string, body: Input) {
  const run = await post<AgentRunDetail>(`/agent-sessions/${encodeURIComponent(sessionId)}/runs`, body);
  queryClient.setQueryData(agentKeys.agentRun(run.id), run);
  queued(run.agent_id, run.session_id);
  return run;
}

/** A run as it stands now (its session polls on its own while a run moves). In an outage it
 * asks until the API answers: the run goes on meanwhile. Only the API's own no (4xx) rejects. */
export async function readRun(runId: string, signal: AbortSignal) {
  for (;;) {
    try {
      const run = await get<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}`, signal);
      queryClient.setQueryData(agentKeys.agentRun(run.id), run);
      return run;
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status >= 400 && error.status < 500)) throw error;
      await pause(1500, signal);
    }
  }
}

/** A decision names the call it answers, the `approval_label` the person saw: once the run
 * waits on another call, the API answers 409 instead of deciding that one. */
export type Decision = { approval_label: string } & ({ decision: "approved" } | { decision: "rejected"; reason: string });

export const decideRun = (runId: string, body: Decision) =>
  post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/decision`, body).then(setRun);

export const cancelRun = (runId: string) => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/cancel`).then(setRun);

// Decide, resume and cancel answer 409 when the run has moved on (another tab, the worker):
// the error says so, and the run reloads to show where it is.
const reloadRun = (runId: string) => void queryClient.invalidateQueries({ queryKey: agentKeys.agentRun(runId) });

/** A rejection's `reason` reaches the agent with the news that the call didn't run. */
export function useDecideAgentRun(runId: string) {
  return useMutation({
    mutationFn: (body: Decision) => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/decision`, body),
    onSuccess: setRun,
    onError: () => reloadRun(runId),
  });
}

export function useResumeAgentRun(runId: string) {
  return useMutation({
    mutationFn: () => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/resume`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Queued again");
    },
    onError: () => reloadRun(runId),
  });
}

export function useCancelAgentRun(runId: string) {
  return useMutation({
    mutationFn: () => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/cancel`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Run cancelled");
    },
    onError: () => reloadRun(runId),
  });
}
