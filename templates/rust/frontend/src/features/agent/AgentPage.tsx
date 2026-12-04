import { ArrowUp, Sparkles } from "@gravity-ui/icons";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { ago } from "../../lib/format";
import { useAgent, useAsk, useRuns } from "../../lib/hooks";
import { Button, Chip, Empty, Kbd, PageHeader, Panel, PlainButton, SectionHeader, Skeleton, Textarea } from "../../ui";
import { RunStatusChip } from "./RunStatus";

const EXAMPLES = [
  "How much have we spent on the model so far, and what time is it in UTC?",
  "Save a note for the team: the launch moves to Friday.",
];

export function AgentPage() {
  const agent = useAgent();
  const ask = useAsk();
  const [question, setQuestion] = useState("");
  const ready = !!agent.data?.model;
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
          agent.data?.model && (
            <Chip>
              {agent.data.provider} · <span className="mono">{agent.data.model}</span>
            </Chip>
          )
        }
      />

      {agent.data && !ready && (
        <div className="fade-up mb-3 rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn-ink">
          No model yet. Set <span className="mono">APP_LLM_MODEL</span> and <span className="mono">APP_LLM_API_KEY</span> in{" "}
          <span className="mono">backend/.env</span>, then restart <span className="mono">make dev</span>.
        </div>
      )}

      <Panel title="Ask" bodyClassName="p-4 space-y-3">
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
