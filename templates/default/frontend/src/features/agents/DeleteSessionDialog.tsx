import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { useDeleteAgentSessions } from "./hooks";

/** Asks before deleting sessions, one or many: each goes with its runs and can't be brought
 *  back. Stays open, with the error, if a delete fails. */
export function DeleteSessionDialog({
  agentId,
  sessionIds,
  open,
  onOpenChange,
  onDeleted,
}: {
  agentId: string;
  sessionIds: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (ids: string[]) => void;
}) {
  const remove = useDeleteAgentSessions(agentId);
  const one = sessionIds.length === 1;
  return (
    <ConfirmDialog
      size="sm"
      open={open}
      onOpenChange={onOpenChange}
      title={one ? "Delete this session?" : `Delete ${sessionIds.length} sessions?`}
      description={
        one
          ? "Its turns, their journals and notes go with it; a turn still going is cancelled. Their calls stay in Usage."
          : "Their turns, journals and notes go with them; a turn still going is cancelled. Their calls stay in Usage."
      }
      confirmLabel={one ? "Delete session" : `Delete ${sessionIds.length} sessions`}
      tone="danger"
      onConfirm={() => {
        if (!sessionIds.length) return;
        const ids = [...sessionIds];
        return remove.mutateAsync(ids).then(() => onDeleted?.(ids));
      }}
    />
  );
}
