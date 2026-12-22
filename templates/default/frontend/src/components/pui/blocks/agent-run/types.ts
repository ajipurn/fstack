import type { ReactNode } from "react";

/** The icon on a step. think, read, search, edit, terminal and review are line icons; the rest are brand marks. */
export type StepMark = "think" | "read" | "search" | "edit" | "terminal" | "review" | "npm" | "typescript" | "github";

/** One row of a unified diff. `old` and `new` are line numbers in the old and new file. */
export interface DiffLine {
  type: "add" | "del" | "ctx";
  old?: number;
  new?: number;
  text: string;
}

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  lines: DiffLine[];
}

export type ChangeOutcome = { decision: "approved" } | { decision: "rejected"; reason: string };

/** A change the agent wants to write, waiting for a person to approve or send it back. */
export interface ProposedChange {
  id: string;
  summary: string;
  files: ChangedFile[];
  outcome?: ChangeOutcome;
}

/** A tool call's input line and output lines, shown in mono when the step opens. */
export interface StepIO {
  input: string;
  output: string[];
}

export type StepStatus = "running" | "waiting" | "done" | "rejected";

export interface RunStep {
  id: string;
  mark: StepMark;
  /** Your own icon, in place of the mark's. */
  icon?: ReactNode;
  verb: string;
  doneVerb: string;
  target?: string;
  doneTarget?: string;
  status: StepStatus;
  /** Time the step took, shown once it finishes. */
  elapsedMs?: number;
  progress?: { value: number; total: number };
  io?: StepIO;
  text?: string;
  change?: ProposedChange;
}

export interface ResultFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface RunResult {
  summary: string;
  files: ResultFile[];
  tests?: { passed: number; total: number };
  checks?: string[];
}

/**
 * "stopped": a person or the app stopped the run. "failed": the run ended in an error, such as the provider rejecting
 * the request or a tool crashing; `result.summary` says why.
 */
export type RunStatus = "idle" | "working" | "waiting" | "done" | "stopped" | "failed";

export interface AgentRunState {
  status: RunStatus;
  /** Time the agent worked; waiting for a person does not count. */
  elapsedMs: number;
  steps: RunStep[];
  result?: RunResult;
}

export interface PullRequest {
  number: number;
  url: string;
}

/** The model doing the work. The mark is decorative; the name is read out. */
export interface AgentRunModel {
  name: string;
  mark?: ReactNode;
}
