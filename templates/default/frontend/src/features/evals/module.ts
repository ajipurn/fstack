import { IconClipboardCheck } from "@tabler/icons-react";
import { createElement } from "react";
import type { Module } from "../../app/modules";
import { useCan } from "../../app/session";
import type { Branch } from "../../app/sidebar";
import { glyph, Plus } from "../../ui/icons";
import { useEvals } from "./hooks";

const EvalIcon = glyph(IconClipboardCheck);

/** The Evals row folds open to each eval, with its runs as badge, and New eval for a role that
 *  may make one. */
function useEvalsBranch(): Branch {
  const evals = useEvals(useCan("evals.view")).data;
  const canAdd = useCan("evals.edit");
  return {
    count: evals?.length,
    items: (evals ?? []).map((item) => ({ href: `/evals/${item.id}`, label: item.name, badge: item.runs || undefined })),
    add: canAdd ? { href: "/evals?new", label: "New eval", icon: createElement(Plus) } : undefined,
  };
}

/** Evals' pages (the list, an eval, a run), its tab, and what opens them. */
export default {
  routes: [
    { path: "evals", lazy: async () => ({ Component: (await import("./EvalsPage")).EvalsPage }) },
    { path: "evals/:evalId", lazy: async () => ({ Component: (await import("./EvalPage")).EvalPage }) },
    { path: "evals/:evalId/runs/:runId", lazy: async () => ({ Component: (await import("./EvalRunPage")).EvalRunPage }) },
  ],
  tabs: [{ to: "/evals", label: "Evals", icon: createElement(EvalIcon), group: "Workspace", useBranch: useEvalsBranch }],
  access: { "/evals": ["evals.view"] },
} satisfies Module;
