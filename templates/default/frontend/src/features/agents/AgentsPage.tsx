import { Persons, Plus, TrashBin } from "../../ui/icons";
import { Button, ButtonLink, IconButton } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Textarea } from "@/components/pui/textarea/textarea";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useCan } from "../../app/session";
import { useCreating } from "../../lib/creating";
import { ago } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import { Empty, PageHeader, Panel, SelectionBar, TablePager, useLocalTable, type Ticks } from "../../ui";
import { AgentFields } from "./AgentFields";
import { DeleteAgentsDialog } from "./DeleteAgentsDialog";
import { EMPTY_FORM, formProblems, settingsOf, type AgentForm } from "./form";
import { useAgents, useAgentTools, useCreateAgent } from "./hooks";
import type { AgentSummary } from "./types";

const COLUMNS: DataTableColumn<AgentSummary>[] = [
  {
    key: "name",
    header: "Agent",
    pinned: true,
    className: "max-w-[24rem]",
    sortValue: (agent) => agent.name,
    cell: (agent) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{agent.name}</div>
        {agent.description && <div className="truncate text-xs text-muted">{agent.description}</div>}
      </div>
    ),
  },
  {
    key: "model",
    header: "Model",
    className: "max-w-[16rem] truncate",
    sortValue: (agent) => agent.model,
    cell: (agent) => <span className="mono text-xs text-ink-2">{agent.model}</span>,
  },
  { key: "tools", header: "Tools", numeric: true, sortValue: (agent) => agent.tools.length, cell: (agent) => agent.tools.length },
  { key: "runs", header: "Runs", numeric: true, sortValue: (agent) => agent.runs, firstSort: "desc", cell: (agent) => agent.runs },
  {
    key: "last",
    header: "Last run",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (agent) => agent.last_run_at,
    firstSort: "desc",
    cell: (agent) => <span className="text-muted">{ago(agent.last_run_at)}</span>,
  },
];

/** The row's own Delete, shown while the row is hovered or focused (`.row-reveal`). */
function deleteColumn(onDelete: (agent: AgentSummary) => void): DataTableColumn<AgentSummary> {
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    // Its button's width, never resized: a fixed-layout table would otherwise share space out to it.
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (agent) => (
      <Tooltip content="Delete">
        <IconButton size="xs" variant="ghost-danger" className="row-reveal" aria-label={`Delete ${agent.name}`} onClick={() => onDelete(agent)}>
          <TrashBin />
        </IconButton>
      </Tooltip>
    ),
  };
}

export function AgentsPage() {
  const agents = useAgents();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The agents the delete dialog asks about; kept while it closes, so its text doesn't change.
  const [doomed, setDoomed] = useState<{ open: boolean; agents: readonly AgentSummary[] }>({ open: false, agents: [] });
  // A role without agents.edit sees the list without its new, delete and ticks.
  const canEdit = useCan("agents.edit");
  const columns = useMemo(
    () => (canEdit ? [...COLUMNS, deleteColumn((agent) => setDoomed({ open: true, agents: [agent] }))] : COLUMNS),
    [canEdit],
  );
  const list = useLocalTable(agents.data, columns, "agents");
  const ticks: Ticks<AgentSummary> = canEdit ? { selectedKeys: selected, onSelectionChange: setSelected } : {};
  const providers = useProviders();
  const navigate = useNavigate();
  const [creating, setCreating] = useCreating();
  const noProvider = providers.isSuccess && !providers.data.some((p) => p.enabled);

  return (
    <>
      <PageHeader
        title="Agents"
        description="A model with instructions and tools that works on an input, with images, until it answers. A tool that changes something waits for your approval; the background worker carries each run on."
        actions={
          canEdit && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> New agent
            </Button>
          )
        }
      />
      <Panel footer={<TablePager label="Agents pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Agents"
          {...list.table}
          loading={agents.isPending}
          rowLabel={(agent) => agent.name}
          onRowAction={(agent) => navigate(`/agents/${agent.id}`)}
          {...ticks}
          empty={
            noProvider ? (
              <Empty
                icon={<Persons />}
                title="No providers yet"
                action={
                  <ButtonLink size="sm" href="/configure/providers" variant="secondary">
                    Add a provider
                  </ButtonLink>
                }
              >
                An agent runs on a provider's model. Connect one in Configure → Providers first.
              </Empty>
            ) : (
              <Empty icon={<Persons />} title="No agents yet" action={
                  canEdit && (
                    <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                      New agent
                    </Button>
                  )
                }>
                Give a model instructions and tools, then hand it inputs and images to work on.
              </Empty>
            )
          }
        />
      </Panel>
      <SelectionBar
        count={selected.size}
        noun="agent"
        onClear={() => setSelected(new Set())}
        actions={[
          {
            label: "Delete",
            icon: <TrashBin />,
            destructive: true,
            onClick: () => setDoomed({ open: true, agents: (agents.data ?? []).filter((agent) => selected.has(agent.id)) }),
          },
        ]}
      />
      <DeleteAgentsDialog
        agents={doomed.agents}
        open={doomed.open}
        onOpenChange={(open) => setDoomed((was) => ({ ...was, open }))}
        onDeleted={(ids) => setSelected((ticked) => new Set([...ticked].filter((id) => !ids.includes(id))))}
      />
      <CreateAgentDialog open={creating && canEdit} onOpenChange={setCreating} />
    </>
  );
}

function CreateAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const providers = useProviders();
  const tools = useAgentTools();
  const create = useCreateAgent();
  const navigate = useNavigate();
  const [state, setState] = useState<AgentForm>(EMPTY_FORM);
  const [instructions, setInstructions] = useState("");
  const enabled = (providers.data ?? []).filter((p) => p.enabled);
  const form = { ...state, provider_id: state.provider_id || enabled[0]?.id || "" };
  const { missing, fields } = formProblems(form);
  const ready = !missing && !Object.keys(fields).length && instructions.trim() !== "";

  function submit() {
    if (!ready) return;
    create.mutate(
      { ...settingsOf(form), instructions },
      {
        onSuccess: (agent) => {
          onOpenChange(false);
          setState(EMPTY_FORM);
          setInstructions("");
          navigate(`/agents/${agent.id}`);
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New agent"
        description="Its instructions become a published prompt you can version in Prompts; each run's input is the user message."
        width="38rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!ready} loading={create.isPending} onClick={submit}>
              Create agent
            </Button>
          </>
        }
      >
        {providers.isSuccess && !enabled.length ? (
          <Empty
            title="No providers yet"
            action={
              <ButtonLink size="sm" href="/configure/providers" variant="secondary">
                Add a provider
              </ButtonLink>
            }
          >
            An agent runs on a provider's model. Connect one in Configure → Providers first.
          </Empty>
        ) : (
          <AgentFields form={form} onChange={(patch) => setState((s) => ({ ...s, provider_id: form.provider_id, ...patch }))} providers={providers.data ?? []} tools={tools.data}>
            <div className="col-span-2">
              <Textarea
                label="Instructions"
                description="The system message: who the agent is, how to work, when to use its tools."
                rows={6}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="You read receipts. List each item with its price, then save a note with the total."
              />
            </div>
          </AgentFields>
        )}
      </DialogContent>
    </Dialog>
  );
}
