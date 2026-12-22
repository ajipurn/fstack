import { memo } from "react";
import { TextShimmer } from "../../lib/text-shimmer";
import { ChangeReview } from "./change-review";
import { DrawnCheck, Icon, MarkIcon } from "./icons";
import { useCollapse } from "./motion";
import { Reveal } from "./reveal";
import { Swap } from "./swap";
import type { RunStep } from "./types";
import styles from "./agent-run.module.css";

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** The words a step shows: running shows verb + target, waiting shows Review + doneTarget, done shows doneVerb + doneTarget. */
function stepLabel(step: RunStep) {
  if (step.status === "running") return { verb: step.verb, target: step.target };
  if (step.status === "waiting") return { verb: "Review", target: step.doneTarget };
  if (step.status === "rejected") return { verb: "Sent back", target: undefined };
  return { verb: step.doneVerb, target: step.doneTarget };
}

interface StepRowProps {
  step: RunStep;
  baseId: string;
  open: boolean;
  /** False once the row is leaving the list. */
  present: boolean;
  onToggle: (id: string) => void;
  onExited: (id: string) => void;
  onApprove: () => void;
  onReject: (reason: string) => void;
}

/** One step. Finished steps keep their object, so the row skips rendering while only the live step changes. */
export const StepRow = memo(function StepRow({ step, baseId, open, present, onToggle, onExited, onApprove, onReject }: StepRowProps) {
  const li = useCollapse<HTMLLIElement>(present, { appear: true, onClosed: () => onExited(step.id) });
  const headId = `${baseId}-step-${step.id}`;
  const detailsId = `${headId}-details`;
  const waiting = step.status === "waiting";
  const expanded = waiting || open;
  const { verb, target } = stepLabel(step);
  const reason = step.change?.outcome?.decision === "rejected" ? step.change.outcome.reason : null;

  const head = (
    <>
      <span className={styles.stepIcon}>{step.icon ?? <MarkIcon mark={step.mark} brandClass={styles.brandMark} />}</span>
      <span className={styles.stepLabel}>
        <Swap swapKey={`${step.status}:${verb}`} className={styles.verb}>
          {step.status === "running" ? <TextShimmer>{verb}</TextShimmer> : verb}
        </Swap>
        {reason !== null ? (
          <span className={styles.target}>
            <q>{reason}</q>
          </span>
        ) : (
          target && <span className={styles.target}>{target}</span>
        )}
        {step.status === "running" && step.progress && (
          <span className={styles.count}>
            <span className={styles.countValue} style={{ minWidth: `${String(step.progress.total).length}ch` }}>
              {step.progress.value}
            </span>{" "}
            of {step.progress.total}
          </span>
        )}
      </span>
      <span className={styles.stepTime}>{step.status === "done" && step.elapsedMs !== undefined ? seconds(step.elapsedMs) : null}</span>
      <span className={styles.stepState} aria-hidden="true">
        {step.status === "done" && <DrawnCheck className={styles.checkPath} />}
        {step.status === "rejected" && <Icon name="cornerUpLeft" size={14} stroke={2} />}
      </span>
      <span className={styles.chevronSlot} aria-hidden="true">
        {!waiting && <Icon name="chevronDown" className={styles.chevron} />}
      </span>
    </>
  );

  return (
    <li ref={li} className={styles.step} data-status={step.status}>
      {waiting ? (
        <div id={headId} className={styles.stepHead} tabIndex={-1}>
          {head}
        </div>
      ) : (
        <button
          type="button"
          id={headId}
          className={styles.stepHead}
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          onClick={() => onToggle(step.id)}
        >
          {head}
        </button>
      )}
      <Reveal id={detailsId} open={expanded} className={styles.collapse}>
        <div className={styles.stepBody}>
          <StepBody step={step} waiting={waiting} onApprove={onApprove} onReject={onReject} />
        </div>
      </Reveal>
    </li>
  );
});

function StepBody({ step, waiting, onApprove, onReject }: { step: RunStep; waiting: boolean; onApprove: () => void; onReject: (reason: string) => void }) {
  if (step.change) return <ChangeReview change={step.change} waiting={waiting} onApprove={onApprove} onReject={onReject} />;
  if (!step.io && !step.text) return null;
  return (
    <div className={styles.details}>
      {step.text && <p className={styles.thought}>{step.text}</p>}
      {step.io && (
        <div className={styles.io}>
          <code className={styles.ioInput}>{step.io.input}</code>
          <div className={styles.ioOutput}>
            {step.io.output.map((line, i) => (
              <code key={i}>{line}</code>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
