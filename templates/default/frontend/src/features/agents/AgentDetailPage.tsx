import { ArrowLeft, PencilToSquare, Persons, TrashBin } from "@gravity-ui/icons";
import { AiChat, type AiChatMessage, type ChatRespond } from "pui/ai-chat";
import { Button, ButtonLink } from "pui/button";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "pui/tabs";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { ago, tokens, usd } from "../../lib/format";
import { useChatAttach, useHealth, useProviders } from "../../lib/hooks";
import { notify } from "../../lib/notify";
import { Chip, CodeBlock, Dot, Empty, Morph, PageHeader, PageSkeleton, Panel, SaveBar, SectionHeader, TablePager, useColumnWidths, usePager } from "../../ui";
import { AgentFields } from "./AgentFields";
import { DeleteAgentsDialog } from "./DeleteAgentsDialog";
import { formOf, formProblems, sameForm, settingsOf, type AgentForm } from "./form";
import { changes, continues, pause, runReply, type ChatSession, type RunReply } from "./chat";
import { cancelRun, decideRun, readRun, sendToSession, startSession, useAgent, useAgentRuns, useAgentTools, useSaveAgent } from "./hooks";
import { canCancel } from "./runs";
import { RunStatusChip } from "./RunStatusChip";
import type { Agent, AgentRunDetail, AgentRunStatus, AgentRunSummary } from "./types";

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

type Tab = "runs" | "settings";
/** Unsaved settings, and the revision they started from (a save sends it: 409 if it moved on). */
type Edit = { revision: number; form: AgentForm };

const RUN_COLUMNS: DataTableColumn<AgentRunSummary>[] = [
  { key: "status", header: "Status", className: "w-0 whitespace-nowrap", cell: (run) => <RunStatusChip status={run.status} /> },
  {
    key: "input",
    header: "Input",
    rowHeader: true,
    className: "max-w-[36rem]",
    cell: (run) => (
      <div className="min-w-0">
        <div className="truncate">{run.input.trim() || <span className="text-muted">Images only</span>}</div>
        {run.status === "waiting" && run.awaiting ? (
          <div className="truncate text-xs text-warn-ink">{run.awaiting}</div>
        ) : run.error ? (
          <div className="truncate text-xs text-danger-ink">{run.error}</div>
        ) : null}
      </div>
    ),
  },
  { key: "turns", header: "Turns", numeric: true, cell: (run) => <Morph>{run.turns}</Morph> },
  {
    key: "age",
    header: "Started",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (run) => <span className="text-muted">{ago(run.created_at)}</span>,
  },
];

export function AgentDetailPage() {
  const { agentId = "" } = useParams();
  return <AgentView key={agentId} agentId={agentId} />;
}

function AgentView({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const providers = useProviders();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [deleting, setDeleting] = useState(false);
  // Here rather than in the Settings tab, so unsaved settings survive a look at the runs.
  const [edit, setEdit] = useState<Edit | null>(null);
  const tab: Tab = params.get("tab") === "settings" ? "settings" : "runs";

  if (agent.isPending) return <PageSkeleton />;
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
        It may have been deleted. Its runs are kept.
      </Empty>
    );
  }
  const a = agent.data;
  const provider = providers.data?.find((p) => p.id === a.provider_id);
  const dirty = edit !== null && !sameForm(edit.form, formOf(a));

  return (
    <>
      <Link to="/agents" className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink [&_svg]:size-3.5">
        <ArrowLeft /> Agents
      </Link>
      <PageHeader
        title={a.name}
        description={a.description || undefined}
        eyebrow={
          <>
            {provider && `${provider.name} · `}
            <span className="mono">{a.model}</span>
          </>
        }
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(true)}>
              <TrashBin /> Delete
            </Button>
            <ButtonLink size="sm" href={`/prompts/${encodeURIComponent(a.prompt_key)}`} variant="secondary">
              <PencilToSquare /> Edit instructions
            </ButtonLink>
          </>
        }
      />
      <DeleteAgentsDialog agents={[a]} open={deleting} onOpenChange={setDeleting} onDeleted={() => navigate("/agents")} />
      <Tabs value={tab} onValueChange={(next) => setParams(next === "runs" ? {} : { tab: next }, { replace: true })}>
        <TabsList aria-label="Agent">
          <TabsTrigger value="runs">Runs</TabsTrigger>
          <TabsTrigger value="settings">
            Settings
            {dirty && <Dot tone="warn" />}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="runs">
          <RunsTab agent={a} />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab agent={a} edit={edit} onEdit={setEdit} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function RunsTab({ agent }: { agent: Agent }) {
  const pager = usePager("runs", agent.id);
  const widths = useColumnWidths("runs");
  const runs = useAgentRuns(agent.id, { limit: pager.pageSize, offset: pager.offset });
  const navigate = useNavigate();
  return (
    <>
      <RunChat agent={agent} />
      <section className="mt-6">
        <SectionHeader title="Runs" />
        <Panel footer={<TablePager label="Runs pages" pager={pager} total={runs.data?.total} />}>
          <DataTable
            {...widths}
            aria-label="Runs"
            columns={RUN_COLUMNS}
            rows={runs.data?.items}
            loading={runs.isPending}
            rowLabel={(run) => run.input.slice(0, 80) || "Images only"}
            onRowAction={(run) => navigate(`/agents/${agent.id}/runs/${run.id}`)}
            empty={<Empty title="No runs yet">Write a message above, with images if it needs them: each one is a run.</Empty>}
          />
        </Panel>
      </section>
    </>
  );
}

/** The chat is a session: its first message starts one, and each message after it is the
 * session's next run, which reads the completed turns before it. A reply follows its run: tool
 * calls and approvals as chips, a status line while it waits for the worker, then its answer,
 * with a link to the run's page. */
function RunChat({ agent }: { agent: Agent }) {
  const providers = useProviders();
  const worker = useHealth().data?.worker;
  const upload = useChatAttach();
  // The run each reply follows, by reply id.
  const [runs, setRuns] = useState<Record<string, AgentRunDetail>>({});
  // The session the messages go on in; New chat starts the next message in a new one.
  const talk = useRef<ChatSession | null>(null);

  const provider = providers.data?.find((p) => p.id === agent.provider_id);
  const blocked = !agent.prompt
    ? "Its instructions have no active version: publish one in Prompts."
    : providers.isSuccess && !provider
      ? "Its provider was removed: pick another in Settings."
      : provider && !provider.enabled
        ? `${provider.name} is disabled: turn it on in Configure → Providers, or pick another provider in Settings.`
        : null;
  // AiChat keeps the `respond` it was given: it reads these as they are when it sends.
  const now = useRef({ blocked, online: worker?.online });
  useEffect(() => {
    now.current = { blocked, online: worker?.online };
  });

  const respond = useCallback<ChatRespond>(
    async function* (messages, { signal, replyId }) {
      const asked = messages.at(-1);
      if (asked?.role !== "user") return;
      if (now.current.blocked) {
        yield { type: "error", message: now.current.blocked };
        return;
      }
      const body = { input: asked.content, attachments: (asked.attachments ?? []).flatMap((a) => (a.id ? [a.id] : [])) };
      const before = messages.slice(0, -1).flatMap((m) => (m.role === "assistant" ? [m.id] : []));
      // The turn this reply follows: the request that makes it, then the run as last read. Stop
      // cancels it within the abort itself, so the next message, which AiChat starts right
      // after, finds the cancel to wait for. The requests that make a run aren't aborted with
      // the reply: a run they made goes on, so Stop cancels it once they answer.
      let live: { session: ChatSession | null; run: Promise<{ id: string; status: AgentRunStatus }> } | null = null;
      const stop = () => {
        if (!live) return;
        const cancelled = live.run.then((run) => (canCancel(run.status) ? cancelRun(run.id) : undefined)).catch(() => undefined);
        if (live.session) live.session.settling = cancelled;
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        let session: ChatSession;
        let run: AgentRunDetail;
        try {
          if (continues(talk.current, before)) {
            session = talk.current;
            await session.settling;
            signal.throwIfAborted();
            const posted = sendToSession(session.id, body);
            live = { session, run: posted };
            run = await posted;
          } else {
            const posted = startSession(agent.id, body);
            live = { session: null, run: posted.then((started) => ({ id: started.runs[0].id, status: "queued" as const })) };
            const started = await posted;
            signal.throwIfAborted();
            session = { id: started.id, completed: [] };
            talk.current = session;
            live = { session, run: live.run };
            run = await readRun(started.runs[0].id, signal);
          }
          signal.throwIfAborted();
        } catch (error) {
          if (signal.aborted) throw error;
          yield { type: "error", message: errorMessage(error) };
          return;
        }
        let shown: RunReply | null = null;
        for (;;) {
          const current = run;
          live = { session, run: Promise.resolve(run) };
          setRuns((all) => ({ ...all, [replyId]: current }));
          const reply = runReply(run, now.current.online);
          // Before the reply's last events: AiChat stops reading a reply at its error.
          if (run.status === "completed") session.completed.push(replyId);
          // A run that stopped part-way would hold the session; its reply ends, so it does.
          else if (reply.end && run.resumable) session.settling = cancelRun(run.id).catch(() => undefined);
          yield* changes(shown, reply);
          shown = reply;
          if (reply.end) return;
          await pause(1500, signal);
          run = await readRun(run.id, signal);
        }
      } catch (error) {
        if (signal.aborted) throw error;
        yield { type: "error", message: errorMessage(error) };
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    [agent.id],
  );

  function decide(message: AiChatMessage, body: { decision: "approved" } | { decision: "rejected"; reason: string }) {
    const run = runs[message.id];
    if (!run) return;
    decideRun(run.id, body).catch((error) => notify.error(errorMessage(error)));
  }

  return (
    <section className="agent-chat">
      {blocked && <p className="mb-2 text-xs text-warn-ink">{blocked}</p>}
      <AiChat
        respond={respond}
        greeting="What should the agent work on?"
        placeholder="Messages go on in one session. Drop or paste images to attach them."
        onNewChat={() => (talk.current = null)}
        onAttach={upload}
        accept={ACCEPT}
        renderMeta={(message) => {
          const run = runs[message.id];
          if (!run) return null;
          const used = run.usage.input_tokens + run.usage.output_tokens;
          return (
            <span className="flex items-center gap-2">
              <span className="tabular-nums">{`${tokens(used)} tok · ${run.usage.cost_usd === null ? "unpriced" : usd(run.usage.cost_usd, { precise: true })}`}</span>
              <Link to={`/agents/${agent.id}/runs/${run.id}`} className="underline">
                Open run
              </Link>
            </span>
          );
        }}
        onApprove={(_, message) => decide(message, { decision: "approved" })}
        onDeny={(_, message) => decide(message, { decision: "rejected", reason: "Denied in the chat." })}
      />
    </section>
  );
}

function SettingsTab({ agent, edit, onEdit }: { agent: Agent; edit: Edit | null; onEdit: (edit: Edit | null) => void }) {
  const providers = useProviders();
  const tools = useAgentTools();
  const save = useSaveAgent(agent.id);
  const saved = formOf(agent);
  const form = edit?.form ?? saved;
  const dirty = edit !== null && !sameForm(edit.form, saved);
  const { missing, fields } = formProblems(form);
  const problem = missing
    ? "Fill in the name, provider, model and max turns to save."
    : Object.keys(fields).length
      ? "Fix the fields marked above to save."
      : null;

  const change = (patch: Partial<AgentForm>) => onEdit({ revision: edit?.revision ?? agent.revision, form: { ...form, ...patch } });
  const onSave = () => {
    if (!edit || problem) return;
    save.mutate({ ...settingsOf(edit.form), revision: edit.revision }, { onSuccess: () => onEdit(null) });
  };
  const onDiscard = () => {
    onEdit(null);
    save.reset();
  };

  return (
    <>
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <Panel title="Settings" bodyClassName="p-4">
          <AgentFields form={form} onChange={change} providers={providers.data ?? []} tools={tools.data} />
        </Panel>
        <div className="space-y-2">
          {agent.prompt ? (
            <CodeBlock title="Instructions" badge={<Chip outline>v{agent.prompt.version}</Chip>} text={agent.prompt.system} />
          ) : (
            <p className="text-xs text-warn-ink">Its instructions have no active version, so runs can't start.</p>
          )}
          <p className="text-xs text-muted">
            Each run uses the active version of <span className="mono">{agent.prompt_key}</span> when it starts.{" "}
            <Link to={`/prompts/${encodeURIComponent(agent.prompt_key)}`} className="text-ink-2 underline">
              Edit in Prompts
            </Link>
          </p>
        </div>
      </div>
      <SaveBar
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? errorMessage(save.error) : undefined}
        message={dirty && problem ? problem : undefined}
        onSave={onSave}
        onDiscard={onDiscard}
      />
    </>
  );
}
