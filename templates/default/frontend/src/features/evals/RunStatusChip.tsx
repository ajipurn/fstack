import { Chip, Dot, type Tone } from "../../ui";
import { isMoving } from "./hooks";
import type { AnswerBrief, EvalRunStatus } from "./types";

const RUN_STATUS: Record<EvalRunStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Incomplete", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  interrupted: { label: "Interrupted", tone: "warn" },
};

/** A run's status, with a pulse while the worker moves it. `failed` is a run some answers of
 *  which failed: the others count. A status this dashboard doesn't know yet reads as it is. */
export function RunStatusChip({ status }: { status: EvalRunStatus }) {
  const { label, tone } = RUN_STATUS[status] ?? { label: status, tone: "neutral" };
  return (
    <Chip tone={tone}>
      {isMoving(status) && <Dot tone={tone} pulse />}
      {label}
    </Chip>
  );
}

/** How an answer stands: passed, failed, or why it isn't graded. `moving`: its run still goes on. */
export function AnswerChip({ answer, moving }: { answer: Pick<AnswerBrief, "status" | "failed"> | null; moving: boolean }) {
  if (!answer) return <span className="text-xs text-faint">{moving ? "Waiting" : "Not asked"}</span>;
  if (answer.status === "error") return <Chip tone="warn">Error</Chip>;
  if (answer.failed === null) return <span className="text-xs text-faint">{moving ? "Grading" : "Not graded"}</span>;
  return answer.failed.length ? <Chip tone="danger">Failed</Chip> : <Chip tone="ok">Passed</Chip>;
}
