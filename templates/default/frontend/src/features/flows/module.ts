import { IconArrowsSplit2 } from "@tabler/icons-react";
import { createElement } from "react";
import type { Module } from "../../app/modules";
import { useCan } from "../../app/session";
import type { Branch } from "../../app/sidebar";
import { glyph } from "../../ui/icons";
import { useFlows } from "./hooks";

const FlowIcon = glyph(IconArrowsSplit2);

/** The Flows row folds open to each flow, with its runs as badge. Flows are code: no add. */
function useFlowsBranch(): Branch {
  const flows = useFlows(useCan("flows.view")).data;
  return {
    count: flows?.length,
    items: (flows ?? []).map((flow) => ({ href: `/flows/${flow.name}`, label: flow.title, badge: flow.runs || undefined })),
  };
}

/** Flows' pages (the catalog, a flow, a run), its tab, and what opens them. */
export default {
  routes: [
    { path: "flows", lazy: async () => ({ Component: (await import("./FlowsPage")).FlowsPage }) },
    { path: "flows/:name", lazy: async () => ({ Component: (await import("./FlowPage")).FlowPage }) },
    { path: "flows/:name/runs/:runId", lazy: async () => ({ Component: (await import("./FlowRunPage")).FlowRunPage }) },
  ],
  tabs: [{ to: "/flows", label: "Flows", icon: createElement(FlowIcon), group: "Workspace", useBranch: useFlowsBranch }],
  access: { "/flows": ["flows.view"] },
} satisfies Module;
