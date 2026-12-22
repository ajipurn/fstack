export interface PromptTemplate {
  system: string;
  user: string;
}

export type PromptPart = keyof PromptTemplate;

/** A draft can be edited; a published version is read-only, and editing it starts a new draft. */
export type PromptVersionStatus = "draft" | "published";

export interface PromptVersion extends PromptTemplate {
  id: string;
  /** Short label such as "v4". */
  label: string;
  status: PromptVersionStatus;
  /** The change note shown in the version menu. A draft's note is what Publish starts with. */
  message: string;
  author: { name: string; avatar?: string };
  /** ISO date. */
  createdAt: string;
}

export interface PromptTestCase {
  id: string;
  label: string;
  values: Record<string, string>;
}

/** What Run sends to `onRun`. */
export interface PromptRunRequest {
  template: PromptTemplate;
  /** The template with every placeholder that has a value filled in. */
  rendered: PromptTemplate;
  values: Record<string, string>;
  versionId: string;
  /** The test case the values came from, when there are test cases. */
  testCaseId?: string;
}

/** Measured numbers of one run, shown under the reply. */
export interface PromptRunStats {
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  /** Null when the model has no price; the footer then reads "unpriced". */
  costUsd: number | null;
}

/** A whole reply, or its text arriving in pieces. */
export type PromptRunText = string | AsyncIterable<string>;

/** The reply, optionally with its stats; for a stream the stats may be a Promise that settles when it ends. */
export type PromptRunResult = PromptRunText | { text: PromptRunText; stats?: PromptRunStats | Promise<PromptRunStats> };

/** Runs the prompt. Throw or reject to show the error state with the message; `signal` aborts when the user stops. */
export type PromptRunHandler = (request: PromptRunRequest, signal: AbortSignal) => PromptRunResult | Promise<PromptRunResult>;

/** The open draft's autosave, as the app reports it. */
export type PromptSaveState = "unsaved" | "saving" | "saved" | "error";

export interface PromptPublishOptions {
  /** The change note. */
  message: string;
  /** Whether production should serve the version once it is published. */
  activate: boolean;
}
