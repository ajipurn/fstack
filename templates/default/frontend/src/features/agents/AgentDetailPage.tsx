import { ArrowLeft, PencilToSquare, Persons, Play, TrashBin } from "../../ui/icons";
import { Button, ButtonLink, IconButton } from "@/components/pui/button/button";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/pui/tabs/tabs";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useCan } from "../../app/session";
import { errorMessage } from "../../lib/api";
import { ago, tokens, usd } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import { Chip, CodeBlock, Dot, Empty, Morph, PageHeader, PageSkeleton, Panel, SaveBar, SectionHeader, SelectionBar, TablePager, useColumnWidths, usePager, type Ticks } from "../../ui";
import { AgentFields } from "./AgentFields";
import { DeleteAgentsDialog } from "./DeleteAgentsDialog";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { formOf, formProblems, sameForm, settingsOf, type AgentForm } from "./form";
import { useAgent, useAgentSessions, useAgentTools, useSaveAgent } from "./hooks";
import { SessionStatusChip } from "./RunStatusChip";
import { NEW_SESSION } from "./session";
import type { Agent, AgentSessionSummary } from "./types";

type Tab = "sessions" | "settings";
/** Unsaved settings, and the revision they started from (a save sends it: 409 if it moved on). */
type Edit = { revision: number; form: AgentForm };

/** The row's own Delete, shown while the row is hovered or focused (`.row-reveal`). */
/** With `onDelete`, each row's own Delete too. */
function sessionColumns(onDelete?: (session: AgentSessionSummary) => void): DataTableColumn<AgentSessionSummary>[] {
  const columns: DataTableColumn<AgentSessionSummary>[] = [
    {
      key: "input",
      header: "Session",
      pinned: true,
      rowHeader: true,
      className: "max-w-[32rem]",
      cell: (session) => (
        <div className="min-w-0">
          <div className="truncate">{session.input.trim() || <span className="text-muted">Images only</span>}</div>
          <div className="mono truncate text-2xs text-faint">{session.id}</div>
        </div>
      ),
    },
    { key: "status", header: "Status", className: "w-0 whitespace-nowrap", cell: (session) => <SessionStatusChip status={session.status} /> },
    { key: "runs", header: "Turns", numeric: true, cell: (session) => <Morph>{session.runs}</Morph> },
    {
      key: "tokens",
      header: "Tokens",
      numeric: true,
      cell: (session) => <Morph>{tokens(session.usage.input_tokens + session.usage.output_tokens)}</Morph>,
    },
    {
      key: "cost",
      header: "Cost",
      numeric: true,
      cell: (session) => (session.usage.cost_usd === null ? <span className="text-muted">unpriced</span> : usd(session.usage.cost_usd, { precise: true })),
    },
    {
      key: "started",
      header: "Started",
      numeric: true,
      className: "whitespace-nowrap",
      cell: (session) => <span className="text-muted">{ago(session.created_at)}</span>,
    },
    {
      key: "last",
      header: "Last activity",
      numeric: true,
      className: "whitespace-nowrap",
      cell: (session) => <span className="text-muted">{ago(session.last_activity_at)}</span>,
    },
  ];
  if (!onDelete) return columns;
  return [
    ...columns,
    {
      key: "action",
      header: <span className="sr-only">Actions</span>,
      className: "col-action",
      // Its button's width, never resized: a fixed-layout table would otherwise share space out to it.
      width: 44,
      minWidth: 44,
      resizable: false,
      cell: (session) => (
        <Tooltip content="Delete">
          <IconButton size="xs" variant="ghost-danger" className="row-reveal" aria-label="Delete session" onClick={() => onDelete(session)}>
            <TrashBin />
          </IconButton>
        </Tooltip>
      ),
    },
  ];
}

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
  // Here rather than in the Settings tab, so unsaved settings survive a look at the sessions.
  const [edit, setEdit] = useState<Edit | null>(null);
  // Its settings are a form: a role without agents.edit sees the sessions alone.
  const canEdit = useCan("agents.edit");
  const canEditPrompts = useCan("prompts.edit");
  const tab: Tab = params.get("tab") === "settings" && canEdit ? "settings" : "sessions";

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
        It may have been deleted. Its sessions are kept.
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
            {canEdit && (
              <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
                <TrashBin /> Delete agent
              </Button>
            )}
            {canEditPrompts && (
              <ButtonLink size="sm" href={`/prompts/${encodeURIComponent(a.prompt_key)}`} variant="secondary">
                <PencilToSquare /> Edit instructions
              </ButtonLink>
            )}
          </>
        }
      />
      <DeleteAgentsDialog agents={[a]} open={deleting} onOpenChange={setDeleting} onDeleted={() => navigate("/agents")} />
      <Tabs value={tab} onValueChange={(next) => setParams(next === "sessions" ? {} : { tab: next }, { replace: true })}>
        <TabsList aria-label="Agent">
          <TabsTrigger value="sessions">Sessions</TabsTrigger>
          {canEdit && (
            <TabsTrigger value="settings">
              Settings
              {dirty && <Dot tone="warn" />}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="sessions">
          <SessionsTab agent={a} />
        </TabsContent>
        {canEdit && (
          <TabsContent value="settings">
            <SettingsTab agent={a} edit={edit} onEdit={setEdit} />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

/** The agent's sessions, newest first: a row opens its session, Start session a new one. */
function SessionsTab({ agent }: { agent: Agent }) {
  const pager = usePager("sessions", agent.id);
  const widths = useColumnWidths("sessions");
  const sessions = useAgentSessions(agent.id, { limit: pager.pageSize, offset: pager.offset });
  const navigate = useNavigate();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The sessions the delete dialog asks about; kept while it closes, so its text doesn't change.
  const [doomed, setDoomed] = useState<{ open: boolean; ids: readonly string[] }>({ open: false, ids: [] });
  // Starting and deleting sessions is running the agent (agents.run).
  const canRun = useCan("agents.run");
  const columns = useMemo(() => sessionColumns(canRun ? (session) => setDoomed({ open: true, ids: [session.id] }) : undefined), [canRun]);
  const ticks: Ticks<AgentSessionSummary> = canRun ? { selectedKeys: selected, onSelectionChange: setSelected } : {};
  const start = `/agents/${agent.id}/sessions/${NEW_SESSION}`;
  return (
    <section>
      <SectionHeader
        title="Sessions"
        actions={
          canRun && (
            <ButtonLink size="sm" href={start}>
              <Play /> Start session
            </ButtonLink>
          )
        }
      />
      <Panel footer={<TablePager label="Sessions pages" pager={pager} total={sessions.data?.total} />}>
        <DataTable
          {...widths}
          aria-label="Sessions"
          columns={columns}
          rows={sessions.data?.items}
          loading={sessions.isPending}
          rowLabel={(session) => session.input.slice(0, 80) || "Images only"}
          onRowAction={(session) => navigate(`/agents/${agent.id}/sessions/${session.id}`)}
          {...ticks}
          empty={
            <Empty
              title="No sessions yet"
              action={
                canRun && (
                  <ButtonLink size="sm" href={start}>
                    <Play /> Start session
                  </ButtonLink>
                )
              }
            >
              A session is a conversation with the agent: each message is a turn that reads the ones before it.
            </Empty>
          }
        />
      </Panel>
      <SelectionBar
        count={selected.size}
        noun="session"
        onClear={() => setSelected(new Set())}
        actions={[{ label: "Delete", icon: <TrashBin />, destructive: true, onClick: () => setDoomed({ open: true, ids: [...selected] }) }]}
      />
      <DeleteSessionDialog
        agentId={agent.id}
        sessionIds={doomed.ids}
        open={doomed.open}
        onOpenChange={(open) => setDoomed((d) => ({ ...d, open }))}
        onDeleted={(ids) => setSelected((ticked) => new Set([...ticked].filter((id) => !ids.includes(id))))}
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
