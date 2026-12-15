import { Chip, Dot, type Tone } from "../../ui";
import { isMoving } from "./hooks";
import type { FlowRunStatus } from "./types";

const RUN_STATUS: Record<FlowRunStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  interrupted: { label: "Interrupted", tone: "warn" },
};

/** A run's status, with a pulse while the worker moves it. A status this dashboard doesn't
 * know yet reads as it is. */
export function RunStatusChip({ status }: { status: FlowRunStatus }) {
  const { label, tone } = RUN_STATUS[status] ?? { label: status, tone: "neutral" };
  return (
    <Chip tone={tone}>
      {isMoving(status) && <Dot tone={tone} pulse />}
      {label}
    </Chip>
  );
}
