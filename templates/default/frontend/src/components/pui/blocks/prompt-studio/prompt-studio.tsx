"use client";

import { command } from "../../lib/keyboard";
import { isComposing } from "@ui-sdk/core";
import "../../lib/pui-foundation.css";
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, IconButton } from "../../button/button";
import { Input } from "../../input/input";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import SegmentedControl from "../../segmented-control/segmented-control";
import { Switch } from "../../switch/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../tabs/tabs";
import { Check, ChevronDown, CircleAlert, Copy, Pencil, Play, Square } from "./icons";
import { VersionMenu } from "./menus";
import type {
  PromptPart,
  PromptPublishOptions,
  PromptRunHandler,
  PromptRunStats,
  PromptSaveState,
  PromptTemplate,
  PromptTestCase,
  PromptVersion,
} from "./model";
import { PromptEditor } from "./prompt-editor";
import { formatCost, formatSeconds, parse, render, variablesIn, wordDiff, type DiffRun } from "./prompt-math";
import { AutoHeight, Popover, Roll, Swap, cx } from "./parts";
import { useRunner, type RunView } from "./run";
import styles from "./prompt-studio.module.css";

export type {
  PromptPart,
  PromptPublishOptions,
  PromptRunHandler,
  PromptRunRequest,
  PromptRunResult,
  PromptRunStats,
  PromptRunText,
  PromptSaveState,
  PromptTemplate,
  PromptTestCase,
  PromptVersion,
  PromptVersionStatus,
} from "./model";

export interface PromptStudioProps {
  /** Name of the prompt, shown in the header. */
  name: string;
  /** Every version, newest first; at least one. At most one is a draft. */
  versions: PromptVersion[];
  /** The version production serves, or null. */
  productionId: string | null;
  /** Runs the prompt with the current values. Return the reply, or `{ text, stats }`; the text may stream. */
  onRun: PromptRunHandler;
  /** The version open in the editor, controlled. */
  versionId?: string;
  /** The version open first when uncontrolled. Defaults to the draft, then production, then the newest. */
  defaultVersionId?: string;
  onVersionIdChange?: (versionId: string) => void;
  /** Saved inputs for the variables; the first is loaded on mount. Without them the fields start empty. */
  testCases?: PromptTestCase[];
  /** Variable order for colours and fields. Defaults to the order they appear in the open version. */
  variables?: string[];
  /** The app's model picker, shown at the right of the header. `<ModelPicker layout="inline" />` fits it. */
  modelPicker?: ReactNode;
  /** "hidden" leaves out the reply frame until a run starts; "placeholder" shows where the reply will appear. */
  idleOutput?: "placeholder" | "hidden";
  /** The open draft's autosave state, shown next to the version chip. */
  saveState?: PromptSaveState;
  /** Counts the tokens of the open part with its values filled in; without it no count shows. */
  countTokens?: (text: string) => number;
  /** Reference moment for the version menu's relative dates. Defaults to now. */
  now?: string | number | Date;
  /** Every edit to the open draft, for the app to save. */
  onTemplateChange?: (template: PromptTemplate, versionId: string) => void;
  /** Edit as new draft on a published version. Add the draft to `versions`; it opens when it appears. */
  onStartDraft?: (fromVersionId: string) => void;
  /** Publishes the open draft, with its current text. Pending while the Promise runs; a rejection keeps the form open. */
  onPublish?: (draft: PromptVersion, options: PromptPublishOptions) => void | Promise<void>;
  /** Discards the open draft. Drop it from `versions`. */
  onDiscardDraft?: (draft: PromptVersion) => void | Promise<void>;
  /** Promote to production from the version menu, and its Undo. */
  onPromote?: (versionId: string, previousId: string | null) => void;
  className?: string;
}

const PARTS: { id: PromptPart; tab: string; label: string; placeholder: string }[] = [
  { id: "system", tab: "System", label: "System prompt", placeholder: "Describe how the model should behave" },
  { id: "user", tab: "User", label: "User prompt", placeholder: "Write the message, with {{variables}}" },
];

/** A variable is laid out wide when any of its values runs long. */
const WIDE_VALUE = 28;

const SAVE_LABEL: Record<PromptSaveState, string> = { unsaved: "Unsaved changes", saving: "Saving", saved: "Saved", error: "Not saved" };

/** Diff text with placeholders drawn as static chips. */
function DiffText({ text, toneOf }: { text: string; toneOf: (name: string) => number }) {
  return (
    <>
      {parse(text).map((p, i) =>
        p.kind === "text" ? (
          <Fragment key={i}>{p.text}</Fragment>
        ) : (
          <span key={i} className={styles.varChip} data-tone={toneOf(p.name)} data-static="">
            {p.name}
          </span>
        ),
      )}
    </>
  );
}

function DiffRunView({ run, toneOf }: { run: DiffRun; toneOf: (name: string) => number }) {
  if (run.kind === "same") return <DiffText text={run.text} toneOf={toneOf} />;
  const added = run.kind === "add";
  const lead = run.text.match(/^(\{\{[A-Za-z_][\w.-]*\}\}|\S+)/)?.[0] ?? "";
  const Tag = added ? "ins" : "del";
  return (
    <Tag className={added ? styles.added : styles.removed}>
      <span className={styles.srOnly}>{added ? "Added: " : "Removed: "}</span>
      <span className={styles.diffLead}>
        <span className={styles.diffSign} aria-hidden="true">
          {added ? "+" : "−"}
        </span>
        <DiffText text={lead} toneOf={toneOf} />
      </span>
      <DiffText text={run.text.slice(lead.length)} toneOf={toneOf} />
    </Tag>
  );
}

function CopyButton({ text, disabled }: { text: string; disabled: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <>
      <IconButton
        variant="ghost"
        size="sm"
        aria-label="Copy reply"
        data-copy-state={copied ? "copied" : "idle"}
        disabled={disabled}
        onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}
      >
        {copied ? <Check key="done" width={16} height={16} /> : <Copy key="copy" width={16} height={16} />}
      </IconButton>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {copied ? "Copy reply: Copied" : ""}
      </span>
    </>
  );
}

const STATUS: Record<RunView["status"], { label: string; icon?: ReactNode; shimmer?: boolean }> = {
  thinking: { label: "Thinking", shimmer: true },
  streaming: { label: "Writing", shimmer: true },
  done: { label: "Reply", icon: <Check className={styles.statusIcon} /> },
  stopped: { label: "Stopped", icon: <Square className={styles.statusIcon} /> },
  error: { label: "Run failed", icon: <CircleAlert className={styles.statusIcon} /> },
};

const count = (n: number) => n.toLocaleString("en-US");

/** The stats line under a finished reply: latency, tokens, cached tokens and cost, as `onRun` reported them. */
function statsLine({ latencyMs, inputTokens, outputTokens, cachedTokens, costUsd }: PromptRunStats): string {
  return [
    formatSeconds(latencyMs),
    `${count(inputTokens + outputTokens)} tokens`,
    cachedTokens ? `${count(cachedTokens)} cached` : "",
    costUsd === null ? "unpriced" : formatCost(costUsd),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * One card for editing, testing and shipping a prompt template: a header with the version chip, the save state,
 * Publish and the app's model picker; System and User editors with {{variable}} chips; a field per variable,
 * filled from saved test cases; and a run panel that streams the reply from `onRun` with the stats it reports.
 * A published version is read-only: editing it starts a draft through `onStartDraft`.
 */
export function PromptStudio({
  name,
  versions,
  productionId,
  onRun,
  versionId: versionIdProp,
  defaultVersionId,
  onVersionIdChange,
  testCases = NO_CASES,
  variables: variableOrder,
  modelPicker,
  saveState,
  countTokens,
  now,
  onTemplateChange,
  onStartDraft,
  onPublish,
  onDiscardDraft,
  onPromote,
  idleOutput = "placeholder",
  className,
}: PromptStudioProps) {
  const id = useId();
  const reduced = useReducedMotion();
  const nowMs = now !== undefined ? new Date(now).getTime() : Date.now();

  // The open version: the one asked for, else the draft, else production, else the newest.
  const [ownVersionId, setOwnVersionId] = useState<string | null>(defaultVersionId ?? null);
  const draftVersion = versions.find((v) => v.status === "draft");
  const wanted = versionIdProp ?? ownVersionId;
  const open = versions.find((v) => v.id === wanted) ?? draftVersion ?? versions.find((v) => v.id === productionId) ?? versions[0];
  const editable = open.status === "draft";
  const selectVersion = (vid: string) => {
    if (versionIdProp === undefined) setOwnVersionId(vid);
    onVersionIdChange?.(vid);
  };
  // After Edit as new draft, the draft opens as soon as the app adds it.
  const [awaitingDraft, setAwaitingDraft] = useState(false);
  useEffect(() => {
    if (!awaitingDraft || !draftVersion) return;
    setAwaitingDraft(false);
    selectVersion(draftVersion.id);
  }, [awaitingDraft, draftVersion]);

  // The editor's text, reset whenever another version opens.
  const [edit, setEdit] = useState(() => ({ id: open.id, text: { system: open.system, user: open.user } }));
  let draft = edit.text;
  if (edit.id !== open.id) {
    const next = { id: open.id, text: { system: open.system, user: open.user } };
    setEdit(next);
    draft = next.text;
  }

  const [part, setPart] = useState<PromptPart>("system");
  const [caseId, setCaseId] = useState(testCases[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...testCases[0]?.values }));
  const [undo, setUndo] = useState<{ from: string; to: string } | null>(null);
  const [pick, setPick] = useState(() => (versions.find((v) => v.id !== open.id) ?? open).id);
  const [compare, setCompare] = useState<string | null>(null);
  const [menu, setMenu] = useState<"version" | "publish" | null>(null);
  const [publishForm, setPublishForm] = useState({ message: "", activate: true, pending: false });
  const [live, setLive] = useState("");
  const [activeVar, setActiveVar] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ name: string; at: number } | null>(null);

  const versionChip = useRef<HTMLButtonElement>(null);
  const publishButton = useRef<HTMLButtonElement>(null);
  const versionList = useRef<HTMLDivElement>(null);
  const messageField = useRef<HTMLInputElement>(null);
  const reply = useRef<HTMLDivElement>(null);
  const { run, start, stop } = useRunner(reply, setLive);

  const testCase = testCases.find((c) => c.id === caseId) ?? testCases[0];
  const listed = variableOrder ?? variablesIn(open.system, open.user);
  const inDraft = variablesIn(draft.system, draft.user);
  const order = [...listed, ...inDraft.filter((n) => !listed.includes(n))];
  const toneOf = (n: string) => (Math.max(0, order.indexOf(n)) % 4) + 1;
  const fields = order.filter((n) => inDraft.includes(n));
  const missing = fields.filter((n) => !values[n]);
  const wide = (n: string) => Math.max((values[n] ?? "").length, ...testCases.map((c) => (c.values[n] ?? "").length)) > WIDE_VALUE;
  const compared = compare ? versions.find((v) => v.id === compare) : undefined;
  const diff = compared ? wordDiff(compared[part], draft[part]) : null;
  const busy = run?.status === "thinking" || run?.status === "streaming";
  const label = (vid: string | null) => versions.find((v) => v.id === vid)?.label ?? "";

  const updateDraft = (p: PromptPart, text: string) => {
    if (!editable || draft[p] === text) return;
    const next = { ...draft, [p]: text };
    setEdit({ id: open.id, text: next });
    onTemplateChange?.(next, open.id);
  };

  const runPrompt = () => {
    const rendered = { system: render(draft.system, values), user: render(draft.user, values) };
    start({
      request: { template: draft, rendered, values: { ...values }, versionId: open.id, testCaseId: testCase?.id },
      caseLabel: testCase?.label ?? "",
      onRun,
    });
  };

  const selectCase = (cid: string) => {
    const c = testCases.find((x) => x.id === cid);
    if (!c) return;
    setCaseId(cid);
    setValues({ ...c.values });
    setLive(`${c.label} test case loaded`);
  };

  const openPicked = () => {
    setCompare(null);
    selectVersion(pick);
    setMenu(null);
    setLive(`${label(pick)} opened`);
    versionChip.current?.focus();
  };

  const startCompare = () => {
    setCompare(pick);
    setMenu(null);
    setLive(`Comparing ${label(pick)} with ${open.label}`);
    versionChip.current?.focus();
  };

  const exitCompare = () => {
    setCompare(null);
    setLive("Back to editing");
  };

  const promote = () => {
    const previous = productionId;
    setUndo(previous ? { from: previous, to: pick } : null);
    onPromote?.(pick, previous);
    setLive(`${label(pick)} promoted to production.${previous ? " Undo is available." : ""}`);
  };

  const undoPromotion = () => {
    if (!undo) return;
    setUndo(null);
    onPromote?.(undo.from, undo.to);
    setLive(`Promotion undone. Production serves ${label(undo.from)}.`);
  };

  const startDraft = () => {
    if (draftVersion) {
      selectVersion(draftVersion.id);
      setLive(`${draftVersion.label} opened`);
      return;
    }
    setAwaitingDraft(true);
    onStartDraft?.(open.id);
    setLive(`Starting a draft from ${open.label}`);
  };

  const discard = async () => {
    setMenu(null);
    versionChip.current?.focus();
    await onDiscardDraft?.({ ...open, ...draft });
    setLive(`${open.label} discarded`);
  };

  const openPublish = () => {
    setPublishForm({ message: open.message, activate: true, pending: false });
    setMenu((m) => (m === "publish" ? null : "publish"));
  };

  const publish = async () => {
    if (!onPublish || publishForm.pending) return;
    const options = { message: publishForm.message.trim(), activate: publishForm.activate };
    setPublishForm((f) => ({ ...f, pending: true }));
    try {
      await onPublish({ ...open, ...draft }, options);
      setMenu(null);
      setLive(`${open.label} published${options.activate ? " and promoted to production" : ""}`);
    } catch {
      setLive(`${open.label} was not published`);
    } finally {
      setPublishForm((f) => ({ ...f, pending: false }));
    }
  };

  const focusField = (n: string) => document.getElementById(`${id}-field-${n}`)?.focus();

  const onCardKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isComposing(e)) return;
    if (command(e, "enter")) {
      e.preventDefault();
      runPrompt();
    } else if (e.key === "Escape" && compare) {
      e.preventDefault();
      exitCompare();
    }
  };

  const inProduction = productionId === open.id;
  const chipState = inProduction ? "Production" : editable ? "Draft" : open.id === versions[0].id ? "Latest" : "";
  const tokens = countTokens?.(render(draft[part], values));
  const status = run ? STATUS[run.status] : null;
  const copyable = !!run && (run.status === "done" || run.status === "stopped") && run.text.length > 0;
  const foot = run?.status === "done" && run.stats ? statsLine(run.stats) : null;

  return (
    <div className={cx(styles.root, className)}>
      <section className={styles.card} aria-label={`${name} prompt`} onKeyDown={onCardKeyDown}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h2 className={styles.title}>{name}</h2>
            <Button
              ref={versionChip}
              variant="secondary"
              size="sm"
              aria-haspopup="dialog"
              aria-expanded={menu === "version"}
              data-state={menu === "version" ? "open" : "closed"}
              aria-label={`Version ${open.label}${inProduction ? ", in production" : editable ? ", draft" : ""}. Open versions`}
              className={styles.chip}
              onClick={() => setMenu((m) => (m === "version" ? null : "version"))}
            >
              <span className={styles.chipVersion}>{open.label}</span>
              {chipState && (
                <Swap value={chipState} className={styles.chipState} reduced={reduced}>
                  {inProduction && <span className={styles.liveDot} aria-hidden="true" />}
                  {chipState === "Draft" && <span className={styles.draftDot} aria-hidden="true" />}
                  {chipState}
                </Swap>
              )}
              <ChevronDown className={styles.chevron} />
            </Button>
            {editable && saveState && (
              <span className={styles.saveState} data-state={saveState} role="status">
                <Swap value={saveState} reduced={reduced}>
                  {SAVE_LABEL[saveState]}
                </Swap>
              </span>
            )}
          </div>
          <div className={styles.headerEnd}>
            {editable && onPublish && (
              <Button
                ref={publishButton}
                variant="primary"
                size="sm"
                aria-haspopup="dialog"
                aria-expanded={menu === "publish"}
                onClick={openPublish}
              >
                Publish
              </Button>
            )}
            {modelPicker}
          </div>
        </header>

        <Tabs value={part} onValueChange={(next) => setPart(next as PromptPart)} className={styles.editor}>
          <div className={styles.editorBar}>
            <TabsList aria-label="Prompt part">
              {PARTS.map((p) => {
                const changed = !!compared && compared[p.id] !== draft[p.id];
                return (
                  <TabsTrigger key={p.id} value={p.id}>
                    {p.tab}
                    {changed && (
                      <>
                        <span className={styles.tabDot} aria-hidden="true" />
                        <span className={styles.srOnly}>, changed</span>
                      </>
                    )}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <div className={styles.corner}>
              {diff ? (
                <div key="diff" className={styles.cornerItem}>
                  <span className={styles.diffStats}>
                    <span className={styles.statAdd}>
                      <span aria-hidden="true">+</span>
                      {diff.added}
                      <span className={styles.srOnly}> words added</span>
                    </span>
                    <span className={styles.statRemove}>
                      <span aria-hidden="true">−</span>
                      {diff.removed}
                      <span className={styles.srOnly}> words removed</span>
                    </span>
                  </span>
                  <Button variant="secondary" size="xs" onClick={exitCompare}>
                    Back to editing
                  </Button>
                </div>
              ) : (
                tokens !== undefined && (
                  <div key="tokens" className={styles.cornerItem}>
                    <span className={styles.tokens}>
                      <Roll value={tokens} />
                      <span>tokens</span>
                    </span>
                  </div>
                )
              )}
            </div>
          </div>

          <AutoHeight reduced={reduced}>
            <div className={styles.editorStack}>
              {PARTS.map((p) => {
                const hidden = !!compared || part !== p.id;
                return (
                  <TabsContent key={p.id} value={p.id} forceMount tabIndex={-1} className={styles.pane} data-hidden={hidden || undefined} inert={hidden}>
                    <PromptEditor
                      value={draft[p.id]}
                      onChange={(text) => updateDraft(p.id, text)}
                      variables={order}
                      toneOf={toneOf}
                      label={p.label}
                      missing={missing}
                      activeVariable={activeVar}
                      flash={flash}
                      onChipClick={focusField}
                      onSubmit={runPrompt}
                      placeholder={p.placeholder}
                      readOnly={hidden || !editable}
                      aria-describedby={`${id}-hint`}
                      tabIndex={hidden ? -1 : 0}
                    />
                  </TabsContent>
                );
              })}
              {compared && diff && (
                <div className={styles.diffPane} role="region" aria-label={`Changes from ${compared.label} to ${open.label}, ${part} prompt`}>
                  <div className={styles.diffText}>
                    {diff.runs.map((r, i) => (
                      <DiffRunView key={i} run={r} toneOf={toneOf} />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </AutoHeight>

          <div className={styles.hint} id={`${id}-hint`}>
            {!compared && !editable ? (
              // The read-only note wraps on narrow cards, so it stays out of the one-line Swap.
              <span className={styles.readOnly}>
                {open.label} is published and read-only.
                {(draftVersion || onStartDraft) && (
                  <Button variant="secondary" size="xs" onClick={startDraft}>
                    <Pencil width={13} height={13} />
                    {draftVersion ? `Open draft ${draftVersion.label}` : "Edit as new draft"}
                  </Button>
                )}
              </span>
            ) : (
              <Swap value={compared ? `compare-${compared.id}` : "edit"} reduced={reduced}>
                {compared ? (
                  <>
                    <span className={styles.hintVersions}>
                      {compared.label} to {open.label}
                    </span>
                    <span className={styles.legendAdd}>+ added</span>
                    <span className={styles.legendRemove}>− removed</span>
                  </>
                ) : (
                  <>
                    Type <span className={styles.hintKey}>{"{{"}</span> to add a variable
                  </>
                )}
              </Swap>
            )}
          </div>
        </Tabs>

        <div className={styles.vars}>
          <AutoHeight reduced={reduced}>
            <div className={styles.fields}>
              {fields.map((n) => (
                <div key={n} className={styles.field} data-tone={toneOf(n)} data-wide={wide(n) || undefined}>
                  <Input
                    id={`${id}-field-${n}`}
                    label={
                      <span className={styles.fieldLabel}>
                        <span className={styles.fieldDot} aria-hidden="true" />
                        {n}
                      </span>
                    }
                    size="sm"
                    className={styles.input}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="Empty"
                    value={values[n] ?? ""}
                    onChange={(e) => {
                      const v = e.target.value;
                      setValues((cur) => ({ ...cur, [n]: v }));
                      setFlash({ name: n, at: performance.now() });
                    }}
                    onFocus={() => setActiveVar(n)}
                    onBlur={() => setActiveVar((a) => (a === n ? null : a))}
                  />
                </div>
              ))}
            </div>
          </AutoHeight>
          <div className={styles.runRow}>
            {testCases.length > 0 ? (
              <SegmentedControl
                label="Test case"
                size="sm"
                options={testCases.map((c) => ({ value: c.id, label: c.label }))}
                value={testCase?.id ?? ""}
                onValueChange={selectCase}
                className={styles.cases}
              />
            ) : (
              <span />
            )}
            <Button
              variant="primary"
              size="sm"
              className={styles.run}
              aria-label={busy ? "Stop run" : "Run prompt"}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              data-running={busy || undefined}
              onClick={busy ? stop : runPrompt}
            >
              <span className={styles.runIcon} aria-hidden="true">
                <Play data-on={!busy || undefined} />
                <Square data-on={busy || undefined} />
              </span>
              <span className={styles.runLabel} aria-hidden="true">
                <span data-on={!busy || undefined}>Run</span>
                <span data-on={busy || undefined}>Stop</span>
              </span>
              <span className={styles.runKeys} aria-hidden="true">
                ⌘↵
              </span>
            </Button>
          </div>
        </div>

        {(run && status) || idleOutput === "placeholder" ? <AutoHeight className={styles.outputFrame} hold={busy} reduced={reduced}>
          <div className={styles.output} data-state={run?.status ?? "idle"}>
            {!run || !status ? (
              <div className={styles.outputIdle}>
                {testCase ? (
                  <span>
                    Run <span className={styles.idleCase}>{testCase.label}</span> to see the reply here.
                  </span>
                ) : (
                  <span>Run the prompt to see the reply here.</span>
                )}
              </div>
            ) : (
              <>
                <div className={styles.outputHead}>
                  <Swap value={`${run.status}:${run.caseLabel}`} className={styles.outputStatus} reduced={reduced}>
                    <span className={styles.outputStatusInner} data-status={run.status}>
                      {status.icon}
                      <span className={status.shimmer ? styles.shimmer : undefined}>{status.label}</span>
                      {run.caseLabel && <span className={styles.outputCase}>{run.caseLabel}</span>}
                    </span>
                  </Swap>
                  <span className={styles.outputCopy} data-on={copyable || undefined}>
                    <CopyButton text={run.text} disabled={!copyable} />
                  </span>
                </div>
                <div className={styles.outputBody}>
                  <div className={styles.outputRun}>
                    {run.status === "error" ? (
                      <div className={styles.errorBox} role="alert">
                        <p className={styles.errorText}>{run.error}</p>
                        <Button variant="secondary" size="sm" onClick={runPrompt}>
                          Retry
                        </Button>
                      </div>
                    ) : (
                      <div ref={reply} className={styles.reply} aria-busy={busy || undefined} />
                    )}
                  </div>
                </div>
                {foot && (
                  <div className={styles.outputFoot}>
                    <Swap value={foot} className={styles.outputFootText} reduced={reduced}>
                      {foot}
                    </Swap>
                  </div>
                )}
              </>
            )}
          </div>
        </AutoHeight> : null}
      </section>

      <div className={styles.srOnly} role="status" aria-live="polite">
        {live}
      </div>

      <Popover
        open={menu === "version"}
        anchor={versionChip}
        align="start"
        label="Versions"
        className={styles.versionMenu}
        onClose={() => setMenu(null)}
        initialFocus={() => versionList.current?.querySelector<HTMLElement>('[aria-checked="true"]')}
        reduced={reduced}
      >
        <VersionMenu
          versions={versions}
          openId={open.id}
          productionId={productionId}
          pickId={pick}
          canUndo={!!undo}
          now={nowMs}
          reduced={reduced}
          listRef={versionList}
          onPick={setPick}
          onOpen={openPicked}
          onCompare={startCompare}
          onPromote={onPromote && promote}
          onUndo={undoPromotion}
          onDiscard={editable && onDiscardDraft ? discard : undefined}
        />
      </Popover>
      <Popover
        open={menu === "publish"}
        anchor={publishButton}
        align="end"
        label={`Publish ${open.label}`}
        className={styles.publishMenu}
        onClose={() => setMenu(null)}
        initialFocus={() => messageField.current}
        reduced={reduced}
      >
        <form
          className={styles.publishForm}
          onSubmit={(e) => {
            e.preventDefault();
            publish();
          }}
        >
          <p className={styles.publishTitle}>Publish {open.label}</p>
          <p className={styles.publishText}>Published versions are read-only. Edit one later and it starts a new draft.</p>
          <Input
            ref={messageField}
            label="Change note"
            size="sm"
            placeholder="What changed"
            value={publishForm.message}
            onChange={(e) => {
              const message = e.target.value;
              setPublishForm((f) => ({ ...f, message }));
            }}
          />
          <label className={styles.publishToggle}>
            <span>Promote to production</span>
            <Switch checked={publishForm.activate} onCheckedChange={(activate) => setPublishForm((f) => ({ ...f, activate }))} aria-label="Promote to production" />
          </label>
          <div className={styles.publishActions}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setMenu(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={publishForm.pending}>
              {publishForm.activate ? "Publish and promote" : "Publish"}
            </Button>
          </div>
        </form>
      </Popover>
    </div>
  );
}

const NO_CASES: PromptTestCase[] = [];
