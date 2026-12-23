import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import type { Job, PromptVersion } from "../../lib/types";

/** What an answer has to be. `value` is the text it contains, the pattern it matches or the
 * criterion the judge holds it to; "equals", "fields", and "contains" without a value take
 * each case's expected answer. */
export type Check = { kind: "equals" | "contains" | "matches" | "fields" | "judge"; value: string };

/** A row of GET /evals. */
export type EvalSummary = {
  id: string;
  prompt_key: string;
  prompt_name: string | null;
  name: string;
  description: string;
  cases: number;
  runs: number;
  updated_at: string;
  last_run_at: string | null;
};

/** GET /evals/{id}, with its prompt's versions, newest first. */
export type Eval = {
  id: string;
  prompt_key: string;
  name: string;
  description: string;
  checks: Check[];
  revision: number;
  prompt: {
    name: string;
    active_version_id: string | null;
    versions: Pick<PromptVersion, "id" | "version" | "status" | "note" | "variables">[];
  };
};

export type EvalWrite = { name: string; description: string; checks: Check[] };

/** A case. In GET /evals/{id}/cases each text is only its first 200 characters. */
export type EvalCase = {
  id: string;
  position: number;
  name: string;
  variables: Record<string, string>;
  expected: string;
};

export type CaseWrite = Pick<EvalCase, "name" | "variables" | "expected">;

/** A run whose job stopped part-way shows how (`interrupted`, `failed`, `cancelled`). */
export type EvalRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";

/** What a run compares: a prompt version, as its text was when the run started, on a model. */
export type RunCandidate = {
  id: string;
  position: number;
  version_id: string;
  version: number;
  /** It was a draft when the run started. */
  draft: boolean;
  digest: string;
  provider: string;
  model: string;
  reasoning_effort: Effort | null;
};

type RunBase = {
  id: string;
  set_id: string;
  prompt_key: string;
  /** How many cases. */
  cases: number;
  status: EvalRunStatus;
  error: string | null;
  job_id: string | null;
  job_status: Job["status"] | null;
  /** It was cancelled, and the answers it was asking for are still coming in. */
  stopping: boolean;
  resumable: boolean;
  created_at: string;
  finished_at: string | null;
  /** Every model request of the run, the judge's too; `cost_usd` null once one is unpriced. */
  usage: { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };
};

/** A row of GET /evals/{id}/runs, newest first. */
export type EvalRunSummary = RunBase & { candidates: (RunCandidate & Pick<Score, "graded" | "passed">)[] };

/** What a candidate's answers come to. `better` and `worse` count the cases it does better or
 * worse on than the first candidate, of the `compared` ones that are graded for both.
 * `latency_ms` is the median. */
export type Score = {
  graded: number;
  passed: number;
  errors: number;
  better: number;
  worse: number;
  compared: number;
  cost_usd: number | null;
  latency_ms: number | null;
};

/** An answer in brief. `failed` lists the checks it failed, by their place in the run's
 * `checks`: empty once it passed, null while it isn't graded. */
export type AnswerBrief = {
  status: "answered" | "done" | "error";
  failed: number[] | null;
  error: string | null;
  cost_usd: number | null;
  latency_ms: number | null;
  /** Against the first candidate's answer; null while one of the two isn't graded. */
  change: "better" | "worse" | "same" | null;
};

/** One case of a run, with an answer per candidate, in their order; null: not asked yet. */
export type CaseResult = {
  id: string;
  position: number;
  name: string;
  /** Its variables' JSON text, the first 200 characters. */
  preview: string;
  answers: (AnswerBrief | null)[];
};

/** GET /evals/runs/{id}. */
export type EvalRunDetail = RunBase & {
  eval_name: string;
  checks: Check[];
  judge_provider: string | null;
  judge_model: string | null;
  candidates: (RunCandidate & Score)[];
  results: CaseResult[];
};

/** An answer in full, with a verdict per check, in the run's order (null: not graded). */
export type Answer = {
  status: AnswerBrief["status"];
  output: string | null;
  verdicts: { passed: boolean; reason: string }[] | null;
  error: string | null;
  cost_usd: number | null;
  latency_ms: number | null;
};

/** GET /evals/runs/{id}/cases/{case_id}. */
export type CaseDetail = EvalCase & { answers: (Answer | null)[] };

export type CandidateWrite = {
  prompt_version_id: string;
  provider_id: string;
  model: string;
  reasoning_effort: Effort | null;
};

/** POST /evals/{id}/runs. */
export type RunCreate = { candidates: CandidateWrite[]; judge: { provider_id: string; model: string } | null };
