import { Persons, Plus } from "@gravity-ui/icons";
import { Button, ButtonLink } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Textarea } from "pui/textarea";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useCreating } from "../../lib/creating";
import { ago } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import { Empty, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";
import { AgentFields } from "./AgentFields";
import { EMPTY_FORM, formProblems, settingsOf, type AgentForm } from "./form";
import { useAgents, useAgentTools, useCreateAgent } from "./hooks";
import type { AgentSummary } from "./types";

const COLUMNS: DataTableColumn<AgentSummary>[] = [
  {
    key: "name",
    header: "Agent",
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

export function AgentsPage() {
  const agents = useAgents();
  const list = useLocalTable(agents.data, COLUMNS, "agents");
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
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus /> New agent
          </Button>
        }
      />
      <Panel footer={<TablePager label="Agents pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Agents"
          {...list.table}
          loading={agents.isPending}
          rowLabel={(agent) => agent.name}
          onRowAction={(agent) => navigate(`/agents/${agent.id}`)}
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
                  <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                    New agent
                  </Button>
                }>
                Give a model instructions and tools, then hand it inputs and images to work on.
              </Empty>
            )
          }
        />
      </Panel>
      <CreateAgentDialog open={creating} onOpenChange={setCreating} />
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
