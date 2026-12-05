import { ArrowUp, Sparkles } from "@gravity-ui/icons";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ago } from "../../lib/format";
import { useAgent, useAsk, useChooseAgentModel, useProviders, useRuns } from "../../lib/hooks";
import type { Agent } from "../../lib/types";
import {
  Button,
  buttonClass,
  Empty,
  Field,
  Input,
  Kbd,
  ModelPicker,
  PageHeader,
  Panel,
  PlainButton,
  SectionHeader,
  Select,
  Skeleton,
  Textarea,
} from "../../ui";
import { RunStatusChip } from "./RunStatus";

const EXAMPLES = [
  "How much have we spent on the model so far, and what time is it in UTC?",
  "Save a note for the team: the launch moves to Friday.",
];

export function AgentPage() {
  const agent = useAgent();
  const ask = useAsk();
  const [question, setQuestion] = useState("");
  const ready = !!agent.data && !agent.data.problem;
  const text = question.trim();

  function submit() {
    if (!ready || !text || ask.isPending) return;
    ask.mutate(text);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      <PageHeader
        title="Agent"
        description="Ask a question. Each one is a durable run: every model turn and tool call is recorded, so a restart picks it up where it stopped. Saving a note waits for your approval."
        actions={
          agent.data?.prompt && (
            <Link to={`/configure/prompts/${agent.data.prompt.key}`} className="chip transition-colors hover:text-ink">
              Prompt v{agent.data.prompt.version} · <span className="mono">{agent.data.prompt.digest.slice(0, 8)}</span>
            </Link>
          )
        }
      />

      {agent.data?.problem && <Problem agent={agent.data} />}

      <Panel title="Ask" bodyClassName="p-4 space-y-3">
        {agent.data && <ModelChoice agent={agent.data} />}
        <Textarea
          aria-label="Question"
          rows={4}
          maxLength={2000}
          placeholder="What should the agent do?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          {EXAMPLES.map((example) => (
            <PlainButton
              key={example}
              className="chip chip-outline max-w-full cursor-pointer truncate transition-colors hover:text-ink"
              onPress={() => setQuestion(example)}
            >
              {example}
            </PlainButton>
          ))}
          <div className="flex-1" />
          <Button variant="primary" pending={ask.isPending} isDisabled={!ready || !text} onPress={submit}>
            <ArrowUp /> Ask <Kbd>⌘↵</Kbd>
          </Button>
        </div>
      </Panel>

      <section className="mt-6">
        <SectionHeader title="Runs" meta="The latest 20" />
        <RunList />
      </section>
    </>
  );
}

/** What stops runs, with the page that fixes it (the picker below fixes the rest). */
function Problem({ agent }: { agent: Agent }) {
  const providers = useProviders();
  const noProvider = providers.data && !providers.data.some((p) => p.enabled);
  const fix = noProvider
    ? { to: "/configure/providers", label: "Open Providers" }
    : !agent.prompt
      ? { to: "/configure/prompts", label: "Open Prompts" }
      : null;
  return (
    <div className="fade-up mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn-ink">
      <span className="min-w-0 flex-1">{agent.problem}</span>
      {fix && (
        <Link to={fix.to} className={buttonClass({ size: "sm" })}>
          {fix.label}
        </Link>
      )}
    </div>
  );
}

/**
 * The provider and model new runs use, for everyone in the workspace. A provider whose model
 * list wasn't loaded takes a typed model id.
 */
function ModelChoice({ agent }: { agent: Agent }) {
  const providers = useProviders();
  const choose = useChooseAgentModel();
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const enabled = (providers.data ?? []).filter((p) => p.enabled);
  if (providers.isPending) return <Skeleton className="h-14" />;
  if (!enabled.length) return null;
  const providerId = picked ?? (enabled.some((p) => p.id === agent.provider_id) ? agent.provider_id : enabled[0].id);
  const provider = enabled.find((p) => p.id === providerId);
  const model = provider && provider.id === agent.provider_id ? (agent.model ?? "") : "";
  const save = (next: string) => {
    if (provider && next.trim() && (provider.id !== agent.provider_id || next !== agent.model)) {
      choose.mutate({ provider_id: provider.id, model: next.trim() }, { onSuccess: () => setPicked(null) });
    }
  };
  return (
    <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
      <Field label="Provider">
        <Select
          value={providerId ?? ""}
          onChange={(id) => {
            setPicked(id);
            setTyped("");
          }}
          options={enabled.map((p) => ({ value: p.id, label: p.name, description: `${p.models.length} models` }))}
        />
      </Field>
      <Field
        label="Model"
        hint={
          provider && !provider.models.length
            ? "No models loaded: type an id, or load them in Configure → Providers."
            : "New runs use it, for everyone in this workspace."
        }
      >
        {provider && !provider.models.length ? (
          <div className="flex gap-2">
            <Input
              className="mono min-w-0 flex-1"
              value={typed || model}
              placeholder="model id"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save(typed)}
            />
            <Button pending={choose.isPending} isDisabled={!typed.trim()} onPress={() => save(typed)}>
              Use
            </Button>
          </div>
        ) : (
          <ModelPicker models={provider?.models ?? []} value={model} disabled={!provider || choose.isPending} onChange={save} />
        )}
      </Field>
    </div>
  );
}

function RunList() {
  const runs = useRuns();
  const navigate = useNavigate();
  return (
    <Panel>
      {runs.isPending ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </div>
      ) : !runs.data?.length ? (
        <Empty icon={<Sparkles />} title="No runs yet">
          Ask the agent something above. Each run shows its model turns, tool calls and cost.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Question</th>
                <th>Status</th>
                <th className="num">Asked</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.map((run) => (
                <tr key={run.id} data-clickable="" onClick={() => navigate(`/agent/runs/${run.id}`)}>
                  <td className="max-w-0 w-full">
                    <div className="truncate font-medium">{run.question}</div>
                  </td>
                  <td>
                    <RunStatusChip status={run.status} />
                  </td>
                  <td className="num whitespace-nowrap text-muted">{ago(run.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
