"use client";

import "../../lib/pui-foundation.css";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, IconButton } from "../../button/button";
import { TextShimmer } from "../../lib/text-shimmer";
import { Tooltip } from "../../tooltip/tooltip";
import { Icon, type IconName } from "./icons";
import { useCollapse } from "./motion";
import { Result, type PrState } from "./result";
import { Reveal } from "./reveal";
import { StepRow } from "./step-row";
import { Swap } from "./swap";
import type { AgentRunModel, AgentRunState, ProposedChange, PullRequest, RunResult, RunStatus, RunStep } from "./types";
import styles from "./agent-run.module.css";

export type * from "./types";

export interface AgentRunProps {
  /** What the agent was asked to do, shown as the card title. */
  task: string;
  /** The model doing the work. The mark is decorative; the name is read out. */
  model: AgentRunModel;
  /** The run as your agent runtime reports it; the card renders exactly what you pass. */
  run: AgentRunState;
  /** Starts the run. While the run is idle, the card shows a Start run button that calls it. */
  onStart?: () => void;
  /** The person approved the waiting change. Move the step to done in `run` to continue. */
  onApprove?: (change: ProposedChange) => void;
  /** The person sent the waiting change back with a note. Mark the step rejected in `run`. */
  onReject?: (change: ProposedChange, reason: string) => void;
  /** Opens a pull request for the result. Pending until it settles; resolve the pull request to show it, throw to report a failure. Without it the result has no pull request button. */
  onOpenPullRequest?: (result: RunResult) => Promise<PullRequest | void> | PullRequest | void;
  /** Starts the task over. Without it the card has no restart or Run again button. */
  onRestart?: () => void;
  className?: string;
}

const STATUS: Record<RunStatus, { icon: IconName; label: string }> = {
  idle: { icon: "circle", label: "Ready" },
  working: { icon: "loader", label: "Working" },
  waiting: { icon: "hand", label: "Waiting for you" },
  done: { icon: "circleCheck", label: "Done" },
  stopped: { icon: "circleMinus", label: "Stopped" },
  failed: { icon: "circleAlert", label: "Failed" },
};

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const roundSeconds = (ms: number) => Math.round(ms / 1000);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the polite live region says for a state. */
function announcement(state: AgentRunState) {
  const last = state.steps.at(-1);
  switch (state.status) {
    case "working":
      return last?.status === "running" ? [last.verb, last.target].filter(Boolean).join(" ") : "";
    case "waiting":
      return `Waiting for you. Review the changes to ${plural(last?.change?.files.length ?? 0, "file")}, then approve or reject.`;
    case "done": {
      const tests = state.result?.tests;
      return `Done in ${roundSeconds(state.elapsedMs)}s.${tests ? ` ${tests.passed} of ${tests.total} tests passed.` : ""}`;
    }
    case "stopped":
      return "Stopped. No files were written.";
    case "failed":
      return `Failed. ${state.result?.summary ?? ""}`.trim();
    default:
      return "";
  }
}

type Row = { step: RunStep; present: boolean };

/** Keeps rows that left the list rendered while they collapse out, at the place they held. */
function useRows(steps: RunStep[]) {
  const [rows, setRows] = useState<Row[]>(() => steps.map((step) => ({ step, present: true })));
  const [seen, setSeen] = useState(steps);
  let out = rows;
  if (seen !== steps) {
    const next = new Map(steps.map((s) => [s.id, s]));
    out = rows.map((r) => {
      const step = next.get(r.step.id);
      next.delete(r.step.id);
      return step ? { step, present: true } : r.present ? { step: r.step, present: false } : r;
    });
    for (const step of next.values()) out.push({ step, present: true });
    setSeen(steps);
    setRows(out);
  }
  const exited = useCallback((id: string) => setRows((cur) => cur.filter((r) => r.present || r.step.id !== id)), []);
  return [out, exited] as const;
}

/**
 * One card that follows an AI coding agent through a task: steps stream in, tool steps open in place, the agent
 * stops on a diff for approval, and the run ends in a folded step line and a result.
 */
export function AgentRun({ task, model, run: state, onStart, onApprove, onReject, onOpenPullRequest, onRestart, className }: AgentRunProps) {
  const id = useId();
  const [rows, exited] = useRows(state.steps);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const [showSteps, setShowSteps] = useState(false);
  const focusStep = useRef<string | null>(null);

  const finished = state.status === "done" || state.status === "stopped" || state.status === "failed";
  // A run that ended without its result: stopped by someone, or failed on an error.
  const ended = state.status === "stopped" || state.status === "failed" ? state.status : undefined;
  // A pull request belongs to one finished run: each time the run starts over, the button starts back at idle.
  const [round, setRound] = useState(0);
  const [wasFinished, setWasFinished] = useState(finished);
  if (wasFinished !== finished) {
    setWasFinished(finished);
    if (!finished) setRound(round + 1);
  }
  const [pr, setPr] = useState<{ round: number; state: PrState }>({ round: 0, state: { status: "idle" } });
  const prState: PrState = pr.round === round ? pr.state : { status: "idle" };
  const listOpen = !finished || showSteps;
  const listRef = useCollapse<HTMLDivElement>(listOpen);

  const restart = () => {
    setOpenIds(new Set());
    setShowSteps(false);
    onRestart?.();
  };

  // Row callbacks stay stable so memoized rows only re-render when their own step changes.
  const latest = useRef({ steps: state.steps, onApprove, onReject });
  latest.current = { steps: state.steps, onApprove, onReject };
  const approve = useCallback(() => {
    const { steps, onApprove } = latest.current;
    const step = steps.find((s) => s.status === "waiting");
    if (!step?.change) return;
    focusStep.current = step.id;
    onApprove?.(step.change);
  }, []);
  const reject = useCallback((reason: string) => {
    const { steps, onReject } = latest.current;
    const step = steps.find((s) => s.status === "waiting");
    if (!step?.change) return;
    focusStep.current = step.id;
    onReject?.(step.change, reason);
  }, []);

  useEffect(() => {
    const step = focusStep.current;
    if (!step) return;
    focusStep.current = null;
    document.getElementById(`${id}-step-${step}`)?.focus();
  }, [state, id]);

  const toggle = useCallback((stepId: string) => {
    setOpenIds((cur) => {
      const next = new Set(cur);
      if (!next.delete(stepId)) next.add(stepId);
      return next;
    });
  }, []);

  const openPullRequest = async () => {
    const result = state.result;
    if (!result || !onOpenPullRequest) return;
    const at = round;
    // A pull request that settles after the run started over is dropped.
    const settle = (next: PrState) => setPr((cur) => (cur.round === at ? { round: at, state: next } : cur));
    setPr({ round: at, state: { status: "opening" } });
    try {
      const opened = await onOpenPullRequest(result);
      settle(opened ? { status: "opened", pr: opened } : { status: "idle" });
    } catch {
      settle({ status: "failed" });
    }
  };

  const prAnnouncement = prState.status === "opened" ? `Pull request #${prState.pr.number} opened.` : prState.status === "failed" ? "Could not open the pull request." : "";

  const status = STATUS[state.status];
  const time = clock(state.elapsedMs);
  const stepsId = `${id}-steps`;

  return (
    <section className={className ? `${styles.root} ${className}` : styles.root} aria-labelledby={`${id}-task`}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h3 id={`${id}-task`} className={styles.task}>
            {task}
          </h3>
          {onRestart && (
            <Tooltip content="Restart run">
              <IconButton type="button" variant="ghost" size="sm" className={styles.iconButton} aria-label="Restart run" onClick={restart}>
                <Icon name="rotate" />
              </IconButton>
            </Tooltip>
          )}
        </div>
        <div className={styles.metaRow}>
          <span className={styles.model}>
            {model.mark && <span className={styles.modelMark}>{model.mark}</span>}
            {model.name}
          </span>
          <span className={styles.statusLine}>
            <span className={styles.status} data-status={state.status}>
              <Swap swapKey={state.status}>
                <Icon name={status.icon} size={14} stroke={2} className={state.status === "working" ? `${styles.statusIcon} ${styles.spin}` : styles.statusIcon} />
                {state.status === "working" ? <TextShimmer>{status.label}</TextShimmer> : status.label}
              </Swap>
            </span>
            <span className={styles.timer} role="timer" aria-label={`Worked for ${time}`}>
              {time}
            </span>
          </span>
        </div>
      </header>
      <div className={styles.stepsArea}>
        <Reveal open={finished} className={styles.collapse}>
          <button type="button" className={styles.fold} aria-expanded={showSteps} aria-controls={stepsId} onClick={() => setShowSteps((v) => !v)}>
            <Icon name="listChecks" className={styles.stepIcon} />
            <span>
              {plural(state.steps.length, "step")} · {roundSeconds(state.elapsedMs)}s
            </span>
            <Icon name="chevronDown" className={styles.chevron} />
          </button>
        </Reveal>
        <div ref={listRef} id={stepsId} className={styles.listWrap} inert={!listOpen || undefined}>
          <ol className={styles.steps} aria-label="Steps">
            {rows.map(({ step, present }) => (
              <StepRow
                key={step.id}
                step={step}
                baseId={id}
                open={openIds.has(step.id)}
                present={present}
                onToggle={toggle}
                onExited={exited}
                onApprove={approve}
                onReject={reject}
              />
            ))}
          </ol>
        </div>
        {state.status === "idle" && onStart && (
          <div className={styles.startRow}>
            <Button type="button" variant="secondary" size="sm" onClick={() => onStart()}>
              <Icon name="play" />
              Start run
            </Button>
          </div>
        )}
      </div>
      <Reveal open={finished && !!state.result} className={styles.collapse} role="region" aria-label={ended ? `Run ${ended}` : "Result"}>
        {state.result && (
          <Result
            result={state.result}
            ended={ended}
            pr={prState}
            onOpenPullRequest={onOpenPullRequest && openPullRequest}
            onRunAgain={onRestart && restart}
          />
        )}
      </Reveal>
      <p className={styles.srOnly} aria-live="polite">
        {announcement(state)}
      </p>
      <p className={styles.srOnly} aria-live="polite">
        {prAnnouncement}
      </p>
    </section>
  );
}
