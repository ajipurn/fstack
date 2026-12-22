import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { useDeletePrompts } from "../../lib/hooks";
import type { PromptSummary } from "../../lib/types";

/** Asks before deleting `prompts`, one or many, with all their versions. Stays open, with the
 *  error, if a delete fails (something runs on it). */
export function DeletePromptsDialog({
  prompts,
  open,
  onOpenChange,
  onDeleted,
}: {
  prompts: readonly Pick<PromptSummary, "key" | "name">[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (keys: string[]) => void;
}) {
  const remove = useDeletePrompts();
  const [only] = prompts;
  const one = prompts.length === 1;
  return (
    <ConfirmDialog
      size="sm"
      open={open}
      onOpenChange={onOpenChange}
      title={one ? `Delete ${only.name}?` : `Delete ${prompts.length} prompts?`}
      description={
        one
          ? `Removes “${only.key}” and all its versions. Usage keeps the prompt key. If backend/prompts/${only.key}.md still exists, a seed brings it back.`
          : "Removes them and all their versions. Usage keeps their prompt keys. One that still has a file in backend/prompts comes back with a seed."
      }
      confirmLabel={one ? "Delete prompt" : `Delete ${prompts.length} prompts`}
      tone="danger"
      onConfirm={() => {
        const keys = prompts.map((prompt) => prompt.key);
        return remove.mutateAsync(keys).then(() => onDeleted?.(keys));
      }}
    />
  );
}
