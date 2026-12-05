import type { RunStatus } from "../../lib/types";
import { Chip, Dot, type Tone } from "../../ui";

const STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  waiting: { label: "Needs approval", tone: "warn" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
};

/** A run's status as a chip; a run a worker holds pulses. */
export function RunStatusChip({ status }: { status: RunStatus }) {
  const { label, tone } = STATUS[status];
  return (
    <Chip tone={tone}>
      {status === "running" && <Dot tone="info" pulse />}
      {label}
    </Chip>
  );
}
