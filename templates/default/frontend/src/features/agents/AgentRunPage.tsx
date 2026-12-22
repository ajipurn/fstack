import { ArrowRotateRight, Xmark } from "../../ui/icons";
import { AgentRun } from "@/components/pui/blocks/agent-run/agent-run";
import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ago, count, dateTime, tokens, usd } from "../../lib/format";
import { useCan } from "../../app/session";
import { useHealth } from "../../lib/hooks";
import { Card, CopyButton, Empty, Morph, PageHeader, PageSkeleton, Panel } from "../../ui";
import { useAgentRun, useCancelAgentRun, useDecideAgentRun, useResumeAgentRun, useStartAgentSession } from "./hooks";
import { canCancel, runCard, runTask } from "./runs";
import type { AgentRunDetail } from "./types";

export function AgentRunPage() {
  const { agentId = "", runId = "" } = useParams();
  return <RunView key={runId} agentId={agentId} runId={runId} />;
}

/** The time, a second at a time while `ticking`: a running run's clock. */
function useNow(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

function RunView({ agentId, runId }: { agentId: string; runId: string }) {
  const run = useAgentRun(runId);
  const cancel = useCancelAgentRun(runId);
  const decide = useDecideAgentRun(runId);
  const again = useStartAgentSession(agentId);
  // Cancelling, resuming and running again need agents.run. pui's AgentRun draws its
  // approve and reject anyway: for a role without it, the API's 403 says why.
  const canRun = useCan("agents.run");
  const navigate = useNavigate();
  const worker = useHealth().data?.worker;
  const now = useNow(run.data?.status === "running");
  const back = `/agents/${agentId}`;

  if (run.isPending) return <PageSkeleton />;
  if (!run.data) {
    return (
      <Empty
        title="Run not found"
        action={
          <ButtonLink size="sm" href={back} variant="secondary">
            Back to the agent
          </ButtonLink>
        }
      />
    );
  }
  const r = run.data;
  const card = runCard(r, now);
  const finished = card.status === "done" || card.status === "stopped";
  const task = runTask(r);

  function runAgain() {
    if (again.isPending) return;
    again.mutate(
      { input: r.input, attachments: r.attachments.map((file) => file.id) },
      { onSuccess: (session) => navigate(`/agents/${agentId}/sessions/${session.id}`) },
    );
  }

  return (
    <>
      <Breadcrumb
        className="mb-3"
        items={[
          { label: "Agents", href: "/agents" },
          { label: r.agent_name, href: back },
          { label: "Session", href: `${back}/sessions/${r.session_id}` },
          { label: `Turn ${r.seq}` },
        ]}
      />
      <PageHeader
        title="Run"
        eyebrow={`Started ${dateTime(r.created_at)}`}
        actions={
          <>
            {r.status === "completed" && r.answer && <CopyButton size="sm" label="Copy answer" text={r.answer} />}
            {canRun && canCancel(r.status) && (
              <Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                <Xmark /> Cancel run
              </Button>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-3">
          {r.resumable && canRun && <ResumeCard run={r} />}
          <AgentRun
            className="agent-run"
            task={task}
            model={{ name: r.provider ? `${r.provider} · ${r.model}` : r.model }}
            run={card}
            onApprove={(change) => !decide.isPending && decide.mutate({ decision: "approved", approval_label: change.id })}
            onReject={(change, reason) => !decide.isPending && decide.mutate({ decision: "rejected", approval_label: change.id, reason })}
            onRestart={finished && canRun ? runAgain : undefined}
          />
          {r.status === "queued" && worker && !worker.online && (
            <p className="text-xs text-muted">
              The worker is offline: start it with <span className="mono">uv run tasks.py worker</span>.
            </p>
          )}
          {(r.attachments.length > 0 || r.input.trim() !== task) && (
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
          )}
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
      <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
        <ArrowRotateRight /> Resume
      </Button>
    </Card>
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
