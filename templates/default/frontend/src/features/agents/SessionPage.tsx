import { ArrowRotateRight, Persons, Plus, TrashBin, Xmark } from "../../ui/icons";
import { AgentTimeline } from "@/components/pui/agent-timeline/agent-timeline";
import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useCan } from "../../app/session";
import { ApiError } from "../../lib/api";
import { ago, dateTime, tokens, usd } from "../../lib/format";
import { Card, CopyButton, Empty, Morph, PageHeader, PageSkeleton, Skeleton } from "../../ui";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { useAgent, useAgentSession, useCancelAgentRun, useResumeAgentRun } from "./hooks";
import { SessionStatusChip } from "./RunStatusChip";
import { NEW_SESSION, sessionTimeline, sessionTrace, spansOf } from "./session";
import { SessionChat } from "./SessionChat";
import { SpanDetail, TracePanel } from "./SessionTrace";
import type { AgentSession, AgentSessionRun } from "./types";

export function SessionPage() {
  const { agentId = "", sessionId = "" } = useParams();
  return <SessionView key={agentId} agentId={agentId} sessionId={sessionId} />;
}

function SessionView({ agentId, sessionId }: { agentId: string; sessionId: string }) {
  const fresh = sessionId === NEW_SESSION;
  const agent = useAgent(agentId);
  const session = useAgentSession(fresh ? null : sessionId);
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  // The chat stays as it is through the moves it makes itself (a session it started, New chat);
  // any other session opens a chat of its own, once its turns are loaded.
  const [ours, setOurs] = useState<string | null>(null);
  const [seen, setSeen] = useState(sessionId);
  const [chatKey, setChatKey] = useState(0);
  if (seen !== sessionId) {
    setSeen(sessionId);
    setPicked(null);
    setOurs(null);
    if (ours !== sessionId) setChatKey((key) => key + 1);
  }
  // A turn that stopped part-way and was resumed or cancelled (here or on its run's page): the
  // chat opens again, to follow it or show how it ended.
  const [was, setWas] = useState<{ id: string; status: string } | null>(null);
  if (session.data && (was?.id !== session.data.id || was.status !== session.data.status)) {
    setWas({ id: session.data.id, status: session.data.status });
    if (was?.id === session.data.id && was.status === "stopped") setChatKey((key) => key + 1);
  }
  const [chatFor, setChatFor] = useState<number | null>(null);
  if ((fresh || session.data) && chatFor !== chatKey) setChatFor(chatKey);
  const move = (id: string) => {
    setOurs(id);
    navigate(`/agents/${agentId}/sessions/${id}`, { replace: id !== NEW_SESSION });
  };

  const s = session.data ?? null;
  // Deleted elsewhere: its last data stays in the cache, but it is gone.
  const gone = session.error instanceof ApiError && session.error.status === 404;
  const trace = useMemo(() => (s ? sessionTrace(s) : []), [s]);
  const timeline = useMemo(() => (s ? sessionTimeline(s, trace) : null), [s, trace]);
  const spans = spansOf(trace);
  const selected = spans.find((span) => span.id === picked) ?? trace.at(-1) ?? null;
  const back = `/agents/${agentId}`;

  if (agent.isPending || (!fresh && session.isPending)) return <PageSkeleton />;
  if (!agent.data) {
    return (
      <Empty
        icon={<Persons />}
        title="Agent not found"
        action={
          <ButtonLink size="sm" href="/agents" variant="secondary">
            All agents
          </ButtonLink>
        }
      >
        It may have been deleted.
      </Empty>
    );
  }
  if (!fresh && (!s || gone)) {
    return (
      <Empty
        title="Session not found"
        action={
          <ButtonLink size="sm" href={back} variant="secondary">
            Back to the agent
          </ButtonLink>
        }
      >
        It may have been deleted.
      </Empty>
    );
  }
  const a = agent.data;
  const last = s?.runs.at(-1);

  return (
    <>
      <Breadcrumb className="mb-3" items={[{ label: "Agents", href: "/agents" }, { label: a.name, href: back }, { label: "Session" }]} />
      <PageHeader
        title={s ? titleOf(s) : "New session"}
        eyebrow={s ? `Started ${dateTime(s.created_at)}` : `${a.name} · ${a.model}`}
        actions={
          <>
            {s && (
              <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
                <TrashBin /> Delete session
              </Button>
            )}
            {s && <CopyButton size="sm" label="Copy session ID" text={s.id} />}
            {!fresh && (
              <ButtonLink size="sm" variant="secondary" href={`${back}/sessions/${NEW_SESSION}`}>
                <Plus /> New session
              </ButtonLink>
            )}
          </>
        }
      />
      <DeleteSessionDialog agentId={agentId} sessionIds={s ? [s.id] : []} open={deleting} onOpenChange={setDeleting} onDeleted={() => navigate(back)} />
      {s && <SessionFacts session={s} toolCalls={spans.filter((span) => span.kind === "tool").length} />}
      {s?.status === "stopped" && last && <StoppedCard key={last.id} run={last} />}
      {timeline && timeline.spans.length > 0 && (
        <AgentTimeline
          className="session-timeline"
          run={timeline}
          live={s?.status === "queued" || s?.status === "running"}
          onSpanSelect={(span) => span?.id && setPicked(span.id)}
        />
      )}
      <div className="workbench" data-panes="3">
        {chatFor === chatKey ? (
          <SessionChat
            key={chatKey}
            agent={a}
            session={fresh ? null : s}
            onStarted={move}
            onNewChat={() => move(NEW_SESSION)}
            onShow={(runId) => setPicked(`turn:${runId}`)}
          />
        ) : (
          <Skeleton lines={6} />
        )}
        <TracePanel trace={trace} selected={selected?.id ?? null} onSelect={setPicked} />
        <SpanDetail span={selected} session={s} />
      </div>
    </>
  );
}

/** Its first input, cut to a line. */
function titleOf(session: AgentSession): string {
  const first = session.runs[0]?.input.trim().split("\n")[0] ?? "";
  return first ? (first.length > 80 ? `${first.slice(0, 79)}…` : first) : "Session";
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className="truncate text-sm">{children}</div>
    </div>
  );
}

function SessionFacts({ session: s, toolCalls }: { session: AgentSession; toolCalls: number }) {
  const used = s.usage.input_tokens + s.usage.output_tokens;
  return (
    <Card className="mb-3 grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3 sm:grid-cols-3 lg:grid-cols-5">
      <Fact label="Session ID">
        <span className="mono text-xs">{s.id}</span>
      </Fact>
      <Fact label="Status">
        <SessionStatusChip status={s.status} />
      </Fact>
      <Fact label="Model">
        {s.provider && `${s.provider} · `}
        <span className="mono text-xs">{s.model}</span>
      </Fact>
      <Fact label="Instructions">
        <Link to={`/prompts/${encodeURIComponent(s.prompt_key)}`} className="text-ink-2 underline">
          {s.prompt_key}
          {s.prompt_version !== null && ` v${s.prompt_version}`}
        </Link>
      </Fact>
      <Fact label="Last activity">{ago(s.last_activity_at)}</Fact>
      <Fact label="Turns">
        <Morph>{s.runs.length}</Morph>
      </Fact>
      <Fact label="Tool calls">
        <Morph>{toolCalls}</Morph>
      </Fact>
      <Fact label="Tokens">
        <Morph>{tokens(used)}</Morph>
      </Fact>
      <Fact label="Cost">
        <Morph>{s.usage.cost_usd === null ? "unpriced" : usd(s.usage.cost_usd, { precise: true })}</Morph>
      </Fact>
      <Fact label="Model requests">
        <Morph>{s.usage.calls}</Morph>
      </Fact>
    </Card>
  );
}

/** The last turn's job stopped part-way: the session takes no input until it is resumed or
 * cancelled. */
function StoppedCard({ run }: { run: AgentSessionRun }) {
  const resume = useResumeAgentRun(run.id);
  const cancel = useCancelAgentRun(run.id);
  const canRun = useCan("agents.run");
  return (
    <Card className="mb-3 flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium">Turn {run.seq} stopped part-way</div>
        <p className="text-xs text-muted">
          Its job was {run.job_status ?? "stopped"} before it finished, so the session takes no input. Resume carries it on from its last
          saved step (a model turn in flight is asked again, and may be billed again), or cancel it.
        </p>
      </div>
      {canRun && (
        <>
          <Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            <Xmark /> Cancel turn
          </Button>
          <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
            <ArrowRotateRight /> Resume
          </Button>
        </>
      )}
    </Card>
  );
}
