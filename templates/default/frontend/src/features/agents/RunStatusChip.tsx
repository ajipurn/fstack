import { Chip, Dot, type Tone } from "../../ui";
import { isMoving, runStatus } from "./runs";
import type { AgentSessionStatus } from "./types";

export function RunStatusChip({ status }: { status: string }) {
  const { label, tone } = runStatus(status);
  return (
    <Chip tone={tone}>
      {isMoving(status) && <Dot tone={tone} pulse />}
      {label}
    </Chip>
  );
}

const SESSION_STATUS: Record<AgentSessionStatus, { label: string; tone: Tone }> = {
  idle: { label: "Idle", tone: "neutral" },
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  waiting: { label: "Needs approval", tone: "warn" },
  stopped: { label: "Stopped", tone: "warn" },
};

/** A session's status: `idle` takes the next input; `stopped` waits for its turn to be
 * resumed or cancelled. A status this dashboard doesn't know yet reads as it is. */
export function SessionStatusChip({ status }: { status: string }) {
  const { label, tone } = SESSION_STATUS[status as AgentSessionStatus] ?? { label: status, tone: "neutral" };
  return (
    <Chip tone={tone}>
      {isMoving(status) && <Dot tone={tone} pulse />}
      {label}
    </Chip>
  );
}
