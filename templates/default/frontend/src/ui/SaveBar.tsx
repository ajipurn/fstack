import { TriangleExclamation } from "./icons";
import { useEffect, type ReactNode } from "react";
import { Button } from "@/components/pui/button/button";
import { Morph } from "./Morph";
import { Dot } from "./surfaces";
import { useHideInert } from "./useHideInert";

/**
 * Unsaved changes: a bar that sticks to the bottom of the content column while the form above
 * it is `dirty`, saving (`pending`) or failed (`error`, said in place of the status). One Save
 * and one Discard for everything above it; ⌘S / Ctrl+S saves too. Put it last in the page, so
 * it rests under the form once scrolled to the end. Once saved or discarded, focus left on its
 * buttons goes back to the field it came from.
 */
export function SaveBar({
  dirty,
  pending,
  error,
  count,
  message,
  saveLabel = "Save changes",
  onSave,
  onDiscard,
}: {
  dirty: boolean;
  pending?: boolean;
  error?: ReactNode;
  /** How many changes, when the form can count them: "3 unsaved changes". */
  count?: number;
  /** Replaces "Unsaved changes". */
  message?: ReactNode;
  saveLabel?: string;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const failed = !!error && !pending;
  const show = dirty || !!pending || failed;
  const hide = useHideInert<HTMLDivElement>(show);

  useEffect(() => {
    if (!dirty || pending) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        onSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, pending, onSave]);

  let status: ReactNode;
  if (pending) status = "Saving…";
  else if (failed) status = error;
  else if (message !== undefined) status = message;
  else if (count !== undefined)
    status = (
      <>
        <Morph>{count}</Morph> unsaved {count === 1 ? "change" : "changes"}
      </>
    );
  else status = "Unsaved changes";

  return (
    <div {...hide} className="save-bar" data-show={show || undefined} data-error={failed || undefined}>
      <span className="save-bar-status" role="status">
        {failed ? <TriangleExclamation aria-hidden="true" /> : <Dot tone={pending ? "info" : "warn"} pulse={pending} />}
        <span className="min-w-0 truncate">{status}</span>
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="ghost" disabled={pending} onClick={onDiscard}>
          Discard
        </Button>
        <Button size="sm" variant="primary" loading={pending} disabled={!dirty && !failed} onClick={onSave}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
