import { ArrowRotateRight, Check, ShieldExclamation, Sparkles, ThumbsDown, ThumbsUp, Wrench, Xmark } from "@gravity-ui/icons";
import { Disclosure } from "pui/accordion";
import { AgentStatus } from "pui/agent-status";
import { Breadcrumb } from "pui/breadcrumb";
import { Button, ButtonLink } from "pui/button";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ago, count, dateTime, ms, tokens, usd } from "../../lib/format";
import { useHealth } from "../../lib/hooks";
import { Card, CodeBlock, CopyButton, Empty, Morph, PageHeader, Panel, Skeleton, Spinner } from "../../ui";
import { useAgentRun, useCancelAgentRun, useDecideAgentRun, useResumeAgentRun } from "./hooks";
import { canCancel, isMoving, liveStatus, pendingCall, stepSummary } from "./runs";
import type { AgentRunDetail, AgentStep } from "./types";

export function AgentRunPage() {
  const { agentId = "", runId = "" } = useParams();
  return <RunView key={runId} agentId={agentId} runId={runId} />;
}

function RunView({ agentId, runId }: { agentId: string; runId: string }) {
  const run = useAgentRun(runId);
  const cancel = useCancelAgentRun(runId);
  const back = `/agents/${agentId}`;

  if (run.isPending) return <Skeleton className="h-96" />;
  if (!run.data) {
    return (
      <Empty
        title="Run not found"
        action={
          <ButtonLink href={back} variant="secondary">
            Back to the agent
          </ButtonLink>
        }
      />
    );
  }
  const r = run.data;

  return (
    <>
      {/* AgentStatus opens as wide as its parent allows: this row, not the header's actions. */}
      <div className="mb-3 flex items-center justify-between gap-3">
        <Breadcrumb items={[{ label: "Agents", href: "/agents" }, { label: r.agent_name, href: back }, { label: "Run" }]} />
        <AgentStatus
          {...liveStatus(r)}
          align="end"
          settleAfter={null}
          onStop={canCancel(r.status) && !cancel.isPending ? () => cancel.mutate() : undefined}
        />
      </div>
      <PageHeader
        title="Run"
        eyebrow={`Started ${dateTime(r.created_at)}`}
        description={
          <>
            {r.provider && `${r.provider} · `}
            <span className="mono">{r.model}</span>
          </>
        }
      />
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-3">
          {r.resumable && <ResumeCard run={r} />}
          {r.status === "waiting" && <ApprovalCard run={r} />}
          <Panel title="Input" bodyClassName="space-y-3 p-4">
            {r.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {r.attachments.map((file) => (
                  <a key={file.id} href={file.url} target="_blank" rel="noreferrer">
                    <img src={file.url} alt={file.filename} className="size-20 rounded-md object-cover ring-1 ring-line" />
                  </a>
                ))}
              </div>
            )}
            {r.input.trim() && <div className="whitespace-pre-wrap text-sm">{r.input}</div>}
          </Panel>
          <Outcome run={r} />
          <Steps run={r} />
        </div>
        <div className="min-w-0 space-y-3">
          <UsagePanel run={r} />
          <DetailsPanel run={r} />
          {r.notes.length > 0 && (
            <Panel title={`Notes · ${r.notes.length}`} bodyClassName="divide-y divide-line">
              {r.notes.map((note) => (
                <div key={note.id} className="space-y-1 px-4 py-3">
                  <div className="whitespace-pre-wrap text-sm">{note.body}</div>
                  <div className="text-2xs text-faint">{ago(note.created_at)}</div>
                </div>
              ))}
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

function ResumeCard({ run }: { run: AgentRunDetail }) {
  const resume = useResumeAgentRun(run.id);
  return (
    <Card className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium">The run stopped part-way</div>
        <p className="text-xs text-muted">
          Its job was {run.job_status ?? "stopped"} before it finished. Resume carries it on from its last saved step; a model turn
          that was in flight when it stopped is asked again, and may be billed again.
        </p>
      </div>
      <Button loading={resume.isPending} onClick={() => resume.mutate()}>
        <ArrowRotateRight /> Resume
      </Button>
    </Card>
  );
}

function ApprovalCard({ run }: { run: AgentRunDetail }) {
  const decide = useDecideAgentRun(run.id);
  const call = pendingCall(run);
  const deciding = decide.isPending ? decide.variables : null;
  return (
    <Panel
      title={
        <span className="flex items-center gap-1.5 [&_svg]:size-3.5">
          <ShieldExclamation /> Needs your approval
        </span>
      }
      bodyClassName="space-y-3 p-4"
    >
      <p className="text-sm">
        The agent wants to: <span className="font-medium">{run.awaiting ?? run.approval_label}</span>
      </p>
      {call && (
        <Disclosure title={`${call.name} · arguments`}>
          <CodeBlock title="Arguments" text={JSON.stringify(call.arguments, null, 2)} />
        </Disclosure>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button loading={deciding === "approved"} disabled={deciding === "rejected"} onClick={() => decide.mutate("approved")}>
          <Check /> Approve
        </Button>
        <Button variant="secondary" loading={deciding === "rejected"} disabled={deciding === "approved"} onClick={() => decide.mutate("rejected")}>
          <Xmark /> Reject
        </Button>
        <span className="text-xs text-muted">If you reject it, the agent is told and carries on without it.</span>
      </div>
    </Panel>
  );
}

function Outcome({ run }: { run: AgentRunDetail }) {
  const worker = useHealth().data?.worker;
  if (run.status === "completed") {
    return (
      <Panel title="Answer" actions={run.answer ? <CopyButton size="sm" text={run.answer} /> : undefined} bodyClassName="p-4">
        {run.answer ? <div className="whitespace-pre-wrap text-sm text-ink">{run.answer}</div> : <span className="text-sm text-muted">The agent answered with nothing.</span>}
      </Panel>
    );
  }
  if (run.error) return <CodeBlock title="Error" tone="danger" text={run.error} />;
  if (isMoving(run.status)) {
    return (
      <Panel title="Answer" bodyClassName="space-y-2.5 p-4">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
        <p className="text-xs text-muted">
          {run.status === "running"
            ? "The agent is working; this page follows it."
            : worker && !worker.online
              ? "Queued. The worker is offline: start it with uv run tasks.py worker."
              : "Queued for the worker."}
        </p>
      </Panel>
    );
  }
  if (run.status === "cancelled" && !run.resumable) {
    return <p className="text-sm text-muted">Cancelled. The steps it took before are below.</p>;
  }
  return null;
}

const KIND_ICON = { model: Sparkles, tool: Wrench } as const;

function stepIcon(step: AgentStep): ReactNode {
  if (step.kind === "approval") return step.output.decision === "approved" ? <ThumbsUp /> : <ThumbsDown />;
  const Icon = KIND_ICON[step.kind];
  return <Icon />;
}

function Steps({ run }: { run: AgentRunDetail }) {
  return (
    <Panel
      title={
        <span>
          Steps · <Morph>{run.steps.length}</Morph>
        </span>
      }
      bodyClassName="p-3"
    >
      {run.steps.length === 0 && !isMoving(run.status) ? (
        <p className="px-1 py-2 text-xs text-muted">No steps.</p>
      ) : (
        <ol className="space-y-2">
          {run.steps.map((step) => (
            <li key={step.name} className="fade-up flex items-start gap-2.5">
              <span
                className="mt-1 grid size-6 shrink-0 place-items-center rounded-full bg-surface-2 text-muted ring-1 ring-line [&_svg]:size-3"
                title={step.kind}
              >
                {stepIcon(step)}
              </span>
              <Disclosure
                className="min-w-0 flex-1"
                title={
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="shrink-0 text-ink">{step.name}</span>
                    <span className="min-w-0 flex-1 truncate font-normal text-muted">{stepSummary(step)}</span>
                    {step.kind !== "approval" && (
                      <span className="shrink-0 font-normal tabular-nums text-faint">
                        {ms(new Date(step.finished_at).getTime() - new Date(step.started_at).getTime())}
                      </span>
                    )}
                  </span>
                }
              >
                <CodeBlock title="Output" text={JSON.stringify(step.output, null, 2)} />
              </Disclosure>
            </li>
          ))}
          {isMoving(run.status) && (
            <li className="flex items-center gap-2.5 text-xs text-muted">
              <span className="grid size-6 shrink-0 place-items-center">
                <Spinner />
              </span>
              {run.status === "running" ? "Working on the next step…" : "Waiting for the worker…"}
            </li>
          )}
        </ol>
      )}
    </Panel>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 truncate text-right">{children}</span>
    </div>
  );
}

function UsagePanel({ run }: { run: AgentRunDetail }) {
  const { usage } = run;
  return (
    <Panel title="Usage" bodyClassName="divide-y divide-line px-4 py-1.5 tabular-nums">
      <Row label="Model calls">
        <Morph>{count(usage.calls)}</Morph>
      </Row>
      <Row label="Input tokens">
        <Morph>{tokens(usage.input_tokens)}</Morph>
      </Row>
      <Row label="Output tokens">
        <Morph>{tokens(usage.output_tokens)}</Morph>
      </Row>
      <Row label="Cost">
        <Morph>{usage.cost_usd === null ? "unpriced" : usd(usage.cost_usd, { precise: true })}</Morph>
      </Row>
    </Panel>
  );
}

function DetailsPanel({ run }: { run: AgentRunDetail }) {
  return (
    <Panel title="Details" bodyClassName="divide-y divide-line px-4 py-1.5">
      <Row label="Instructions">
        <Link to={`/prompts/${encodeURIComponent(run.prompt_key)}`} className="text-ink-2 underline">
          {run.prompt_key}
          {run.prompt_version !== null && ` v${run.prompt_version}`}
        </Link>
      </Row>
      <Row label="Turns">
        <Morph>{run.turns}</Morph>
      </Row>
      <Row label="Finished">{run.finished_at ? ago(run.finished_at) : "—"}</Row>
    </Panel>
  );
}
