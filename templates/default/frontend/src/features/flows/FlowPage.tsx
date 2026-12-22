import { Button, ButtonLink } from "@/components/pui/button/button";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useCan } from "../../app/session";
import { errorMessage } from "../../lib/api";
import { useProviders } from "../../lib/hooks";
import { Empty, PageHeader, PageSkeleton, Panel, PanelSkeleton, type ModelRef } from "../../ui";
import { ArrowLeft, Play } from "../../ui/icons";
import { FlowDiagram } from "./FlowDiagram";
import { FlowFields } from "./FlowFields";
import { FlowRuns } from "./FlowRuns";
import { draftOf, inputFields, inputOf, type InputDraft } from "./form";
import { useFlowGraph, useFlows, useStartFlowRun } from "./hooks";
import type { FlowSummary } from "./types";

export function FlowPage() {
  const { name = "" } = useParams();
  const flows = useFlows();
  const flow = flows.data?.find((f) => f.name === name);
  if (flows.isPending) return <PageSkeleton />;
  if (!flow) {
    return (
      <Empty
        title="Flow not found"
        action={
          <ButtonLink size="sm" href="/flows" variant="secondary">
            All flows
          </ButtonLink>
        }
      >
        The catalog has no flow named <span className="mono">{name}</span>. Its runs are kept.
      </Empty>
    );
  }
  // One flow per mount: a draft never carries over into another flow's form.
  return <FlowView key={flow.name} flow={flow} />;
}

function FlowView({ flow }: { flow: FlowSummary }) {
  // Running needs flows.run: a role without it sees the flow and its runs.
  const canRun = useCan("flows.run");
  const canViewPrompts = useCan("prompts.view");
  return (
    <>
      <Link to="/flows" className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink [&_svg]:size-3.5">
        <ArrowLeft /> Flows
      </Link>
      <PageHeader title={flow.title} eyebrow={<span className="mono">{flow.name}</span>} description={flow.about} />
      <Steps flow={flow} />
      <div className="mb-6 grid grid-cols-1 items-start gap-3 empty:hidden lg:grid-cols-[minmax(0,1fr)_18rem]">
        {canRun && <RunForm flow={flow} />}
        {flow.prompts.length > 0 && (
          <Panel title="Prompts" bodyClassName="divide-y divide-line px-4 py-1.5">
            {flow.prompts.map((key) => (
              <div key={key} className="mono truncate py-1.5 text-xs">
                {canViewPrompts ? (
                  <Link to={`/prompts/${encodeURIComponent(key)}`} className="text-ink-2 underline">
                    {key}
                  </Link>
                ) : (
                  key
                )}
              </div>
            ))}
          </Panel>
        )}
      </div>
      <FlowRuns flow={flow.name} title="Runs" empty="Run the flow above: each run shows its steps, what they returned and what they cost." />
    </>
  );
}

/** The flow's nodes and edges, as its code has them now. */
function Steps({ flow }: { flow: FlowSummary }) {
  const graph = useFlowGraph(flow.name);
  if (graph.isPending) {
    return (
      <div className="mb-3">
        <PanelSkeleton rows={3} />
      </div>
    );
  }
  if (graph.isError) return null;
  return (
    <Panel title="Steps" className="mb-3">
      {graph.data ? (
        <FlowDiagram graph={graph.data} label={`Steps of ${flow.title}`} />
      ) : (
        <p className="p-4 text-xs text-muted">These steps can't be drawn. The API's log says why.</p>
      )}
    </Panel>
  );
}

/** The flow's input, built from its schema, and the model it runs on. Run queues it and opens the new run. */
function RunForm({ flow }: { flow: FlowSummary }) {
  const fields = useMemo(() => inputFields(flow.input_schema), [flow.input_schema]);
  const [draft, setDraft] = useState<InputDraft>(() => draftOf(fields));
  const [chosen, setChosen] = useState<ModelRef | null>(null);
  const providers = useProviders();
  const start = useStartFlowRun(flow.name);
  const navigate = useNavigate();
  const enabled = (providers.data ?? []).filter((p) => p.enabled);
  const provider = enabled.find((p) => p.id === chosen?.provider) ?? enabled[0];
  // The model picked on this provider, else its first: the form opens ready to run.
  const pick: ModelRef = { provider: provider?.id ?? "", model: (chosen?.provider === provider?.id && chosen?.model) || provider?.models[0] || "" };
  const { input, missing, problems } = inputOf(fields, draft);
  const ready = !missing && !Object.keys(problems).length && pick.provider !== "" && pick.model.trim() !== "";

  function submit() {
    if (!ready || start.isPending) return;
    start.mutate(
      { input, provider_id: pick.provider, model: pick.model.trim() },
      { onSuccess: (run) => navigate(`/flows/${encodeURIComponent(flow.name)}/runs/${run.id}`) },
    );
  }

  if (providers.isSuccess && !enabled.length) {
    return (
      <Panel title="Run">
        <Empty
          title="No providers yet"
          action={
            <ButtonLink size="sm" href="/configure/providers" variant="secondary">
              Add a provider
            </ButtonLink>
          }
        >
          A flow runs its prompts on a provider's model. Connect one in Configure → Providers first.
        </Empty>
      </Panel>
    );
  }
  return (
    <Panel title="Run" bodyClassName="space-y-4 p-4">
      <FlowFields
        fields={fields}
        draft={draft}
        problems={problems}
        onDraft={(patch) => {
          setDraft((was) => ({ ...was, ...patch }));
          start.reset(); // the error was about the input as it was
        }}
        providers={enabled}
        pick={pick}
        onPick={setChosen}
      />
      {start.isError && (
        <p role="alert" className="text-xs text-danger-ink">
          {errorMessage(start.error)}
        </p>
      )}
      <div className="flex items-center justify-end gap-3">
        {missing && <span className="text-xs text-muted">Fill in the required fields to run.</span>}
        <Button size="sm" disabled={!ready} loading={start.isPending} onClick={submit}>
          <Play /> Run flow
        </Button>
      </div>
    </Panel>
  );
}
