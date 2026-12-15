import { createElement } from "react";
import type { Module } from "../../app/modules";
import { useCan } from "../../app/session";
import type { Branch } from "../../app/sidebar";
import { Persons, Plus } from "../../ui/icons";
import { useAgents } from "./hooks";
import "./agents.css";

/** The Agents row folds open to each agent, with its runs as badge, and New agent for a role
 *  that may make one. */
function useAgentsBranch(): Branch {
  const agents = useAgents(useCan("agents.view")).data;
  const canAdd = useCan("agents.edit");
  return {
    count: agents?.length,
    items: (agents ?? []).map((agent) => ({ href: `/agents/${agent.id}`, label: agent.name, badge: agent.runs || undefined })),
    add: canAdd ? { href: "/agents?new", label: "New agent", icon: createElement(Plus) } : undefined,
  };
}

/** Agents' pages (the list, an agent, a session, a run), its tab, and what opens them. */
export default {
  routes: [
    { path: "agents", lazy: async () => ({ Component: (await import("./AgentsPage")).AgentsPage }) },
    { path: "agents/:agentId", lazy: async () => ({ Component: (await import("./AgentDetailPage")).AgentDetailPage }) },
    { path: "agents/:agentId/sessions/:sessionId", lazy: async () => ({ Component: (await import("./SessionPage")).SessionPage }) },
    { path: "agents/:agentId/runs/:runId", lazy: async () => ({ Component: (await import("./AgentRunPage")).AgentRunPage }) },
  ],
  tabs: [{ to: "/agents", label: "Agents", icon: createElement(Persons), group: "Workspace", useBranch: useAgentsBranch }],
  access: { "/agents": ["agents.view"] },
} satisfies Module;
