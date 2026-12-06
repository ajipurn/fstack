import { Chip, Dot } from "../../ui";
import { isMoving, runStatus } from "./runs";

/** A run's status; a pulsing dot while the worker carries it on. */
export function RunStatusChip({ status }: { status: string }) {
  const { label, tone } = runStatus(status);
  return (
    <Chip tone={tone}>
      {isMoving(status) && <Dot tone={tone} pulse />}
      {label}
    </Chip>
  );
}
