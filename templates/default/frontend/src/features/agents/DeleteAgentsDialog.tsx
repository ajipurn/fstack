import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { useDeleteAgents } from "./hooks";
import type { AgentSummary } from "./types";

/** Asks before deleting `agents`, one or many: a deleted agent can't be brought back.
 *  Stays open, with the error, if a delete fails. */
export function DeleteAgentsDialog({
  agents,
  open,
  onOpenChange,
  onDeleted,
}: {
  agents: readonly AgentSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (ids: string[]) => void;
}) {
  const remove = useDeleteAgents();
  const [only] = agents;
  const one = agents.length === 1;
  return (
    <ConfirmDialog
      size="sm"
      open={open}
      onOpenChange={onOpenChange}
      title={one ? `Delete ${only.name}?` : `Delete ${agents.length} agents?`}
      description={
        one
          ? `Its runs are kept, and their calls stay in Usage. Its instructions stay in Prompts as ${only.prompt_key}.`
          : "Their runs are kept, and their calls stay in Usage. Their instructions stay in Prompts."
      }
      confirmLabel={one ? "Delete agent" : `Delete ${agents.length} agents`}
      tone="danger"
      onConfirm={() => {
        const ids = agents.map((agent) => agent.id);
        return remove.mutateAsync(ids).then(() => onDeleted?.(ids));
      }}
    />
  );
}
