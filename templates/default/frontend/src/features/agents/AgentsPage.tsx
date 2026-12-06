import { Persons, Plus } from "@gravity-ui/icons";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ago } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import { Button, buttonClass, Dialog, Empty, Field, PageHeader, Panel, Table, Textarea, type TableColumn } from "../../ui";
import { AgentFields } from "./AgentFields";
import { EMPTY_FORM, formProblems, settingsOf, type AgentForm } from "./form";
import { useAgents, useAgentTools, useCreateAgent } from "./hooks";
import type { AgentSummary } from "./types";

const COLUMNS: TableColumn<AgentSummary>[] = [
  {
    id: "name",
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
    id: "model",
    header: "Model",
    className: "max-w-[16rem] truncate",
    sortValue: (agent) => agent.model,
    cell: (agent) => <span className="mono text-xs text-ink-2">{agent.model}</span>,
  },
  { id: "tools", header: "Tools", numeric: true, sortValue: (agent) => agent.tools.length, cell: (agent) => agent.tools.length },
  { id: "runs", header: "Runs", numeric: true, sortValue: (agent) => agent.runs, firstSort: "descending", cell: (agent) => agent.runs },
  {
    id: "last",
    header: "Last run",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (agent) => agent.last_run_at,
    firstSort: "descending",
    cell: (agent) => <span className="text-muted">{ago(agent.last_run_at)}</span>,
  },
];

export function AgentsPage() {
  const agents = useAgents();
  const providers = useProviders();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const noProvider = providers.isSuccess && !providers.data.some((p) => p.enabled);

  return (
    <>
      <PageHeader
        title="Agents"
        description="A model with instructions and tools that works on an input, with images, until it answers. A tool that changes something waits for your approval; the background worker carries each run on."
        actions={
          <Button variant="primary" onPress={() => setCreating(true)}>
            <Plus /> New agent
          </Button>
        }
      />
      <Panel>
        <Table
          aria-label="Agents"
          columns={COLUMNS}
          rows={agents.data}
          loading={agents.isPending}
          rowLabel={(agent) => agent.name}
          onRowAction={(agent) => navigate(`/agents/${agent.id}`)}
          empty={
            noProvider ? (
              <Empty
                icon={<Persons />}
                title="No providers yet"
                action={
                  <Link to="/configure/providers" className={buttonClass({})}>
                    Add a provider
                  </Link>
                }
              >
                An agent runs on a provider's model. Connect one in Configure → Providers first.
              </Empty>
            ) : (
              <Empty icon={<Persons />} title="No agents yet" action={<Button onPress={() => setCreating(true)}>New agent</Button>}>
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
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New agent"
      description="Its instructions become a published prompt you can version in Prompts; each run's input is the user message."
      width="38rem"
      footer={
        <>
          <Button onPress={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" isDisabled={!ready} pending={create.isPending} onPress={submit}>
            Create agent
          </Button>
        </>
      }
    >
      {providers.isSuccess && !enabled.length ? (
        <Empty
          title="No providers yet"
          action={
            <Link to="/configure/providers" className={buttonClass({})}>
              Add a provider
            </Link>
          }
        >
          An agent runs on a provider's model. Connect one in Configure → Providers first.
        </Empty>
      ) : (
        <AgentFields form={form} onChange={(patch) => setState((s) => ({ ...s, provider_id: form.provider_id, ...patch }))} providers={providers.data ?? []} tools={tools.data}>
          <Field label="Instructions" className="col-span-2" hint="The system message: who the agent is, how to work, when to use its tools.">
            <Textarea
              rows={6}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="You read receipts. List each item with its price, then save a note with the total."
            />
          </Field>
        </AgentFields>
      )}
    </Dialog>
  );
}
