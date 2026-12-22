import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { useDeleteRecordings } from "./hooks";
import type { Recording } from "./types";

/** Asks before deleting `recordings`, one or many, with their transcripts. A name left empty
 *  (a ticked row on another page) reads as "this recording". */
export function DeleteRecordingsDialog({
  recordings,
  open,
  onOpenChange,
  onDeleted,
}: {
  recordings: readonly Pick<Recording, "id" | "name">[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (ids: string[]) => void;
}) {
  const remove = useDeleteRecordings();
  const [only] = recordings;
  const one = recordings.length === 1;
  return (
    <ConfirmDialog
      size="sm"
      open={open}
      onOpenChange={onOpenChange}
      title={one ? `Delete ${only.name || "this recording"}?` : `Delete ${recordings.length} recordings?`}
      description={
        one
          ? "Its audio and transcripts go, and transcriptions still queued or running are cancelled. Their calls stay in Usage."
          : "Their audio and transcripts go, and transcriptions still queued or running are cancelled. Their calls stay in Usage."
      }
      confirmLabel={one ? "Delete recording" : `Delete ${recordings.length} recordings`}
      tone="danger"
      onConfirm={() => {
        if (!recordings.length) return;
        const ids = recordings.map((recording) => recording.id);
        return remove.mutateAsync(ids).then(() => onDeleted?.(ids));
      }}
    />
  );
}
