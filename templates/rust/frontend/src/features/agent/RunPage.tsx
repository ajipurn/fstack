import { ArrowLeft, Check, HandOk, HandStop, Sparkles, Wrench, Xmark } from "@gravity-ui/icons";
import { Link, useParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { ago, count, ms, tokens, usd } from "../../lib/format";
import { useDecide, useRun } from "../../lib/hooks";
import type { Run, Step } from "../../lib/types";
import {
  Button,
  buttonClass,
  CodeBlock,
  CopyButton,
  Disclosure,
  Empty,
  InlineMarkdown,
  Markdown,
  PageHeader,
  Panel,
  Skeleton,
  Spinner,
} from "../../ui";
import { RunStatusChip } from "./RunStatus";

export function RunPage() {
  const { id = "" } = useParams();
  const run = useRun(id);

  if (run.isPending) return <Skeleton className="h-96" />;
  if (run.isError) {
    return (
      <Empty
        title="This run can't be shown"
        action={
          <Link to="/agent" className={buttonClass({})}>
            All runs
          </Link>
        }
      >
        {errorMessage(run.error)}
      </Empty>
    );
  }

  const r = run.data;
  const moving = r.status === "queued" || r.status === "running";
  return (
    <>
      <PageHeader
        eyebrow={
          <Link to="/agent" className="inline-flex items-center gap-1 transition-colors hover:text-ink">
            <ArrowLeft width={12} height={12} /> Agent
          </Link>
        }
        title={r.question}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <RunStatusChip status={r.status} />
            <span>Asked {ago(r.created_at)}</span>
            {r.provider && r.model && (
              <span>
                {r.provider} · <span className="mono">{r.model}</span>
                {r.prompt_version !== null && ` · prompt v${r.prompt_version}`}
              </span>
            )}
            <span className="mono text-xs text-faint">{r.id}</span>
            <CopyButton text={r.id} size="xs" tooltip="Copy run id" />
          </span>
        }
      />

      {r.status === "waiting" && r.awaiting && <Approval id={r.id} awaiting={r.awaiting} />}

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-3">
          <Answer run={r} moving={moving} />
          <Steps steps={r.steps} moving={moving} />
        </div>
        <Panel title="Usage" bodyClassName="p-4">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-3 text-sm">
            <Fact label="Model calls" value={count(r.usage.calls)} />
            <Fact label="Turns" value={count(r.turns)} />
            <Fact label="Tokens in" value={tokens(r.usage.input_tokens)} />
            <Fact label="Tokens out" value={tokens(r.usage.output_tokens)} />
            <Fact label="Cost" value={r.usage.cost_usd === null ? "unpriced" : usd(r.usage.cost_usd, { precise: true })} />
            <Fact label="Took" value={r.finished_at ? ms(Date.parse(r.finished_at) - Date.parse(r.created_at)) : "—"} />
          </dl>
        </Panel>
      </div>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/** The tool call the run waits on: a person approves or rejects it, and the run carries on. */
function Approval({ id, awaiting }: { id: string; awaiting: string }) {
  const decide = useDecide(id);
  return (
    <Panel
      className="fade-up mb-3"
      title={
        <span className="flex items-center gap-2 text-warn-ink">
          <HandStop width={14} height={14} /> Needs your approval
        </span>
      }
      bodyClassName="p-4 space-y-3"
    >
      <p className="text-sm">
        <span className="text-muted">The agent wants to: </span>
        {awaiting}
      </p>
      <div className="flex gap-2">
        <Button
          variant="primary"
          pending={decide.isPending && decide.variables === "approved"}
          isDisabled={decide.isPending}
          onPress={() => decide.mutate("approved")}
        >
          <Check /> Approve
        </Button>
        <Button
          pending={decide.isPending && decide.variables === "rejected"}
          isDisabled={decide.isPending}
          onPress={() => decide.mutate("rejected")}
        >
          <Xmark /> Reject
        </Button>
      </div>
    </Panel>
  );
}

function Answer({ run, moving }: { run: Run; moving: boolean }) {
  if (run.error) return <div className="code fade-up !bg-danger-soft !text-danger-ink">{run.error}</div>;
  return (
    <Panel title="Answer" actions={run.answer && <CopyButton text={run.answer} label="Copy" size="sm" />}>
      <div className="p-4">
        {run.answer ? (
          <Markdown text={run.answer} className="fade-up text-sm leading-relaxed text-ink" />
        ) : moving ? (
          <div className="space-y-2.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : (
          <p className="text-sm text-muted">The agent is waiting for your decision before it answers.</p>
        )}
      </div>
    </Panel>
  );
}

const KIND = {
  model: { icon: <Sparkles />, label: "Model" },
  tool: { icon: <Wrench />, label: "Tool" },
  approval: { icon: <HandOk />, label: "Approval" },
};

/** One line on what a step did: the reply's text or the tools it called, a tool's output, a decision. */
function summary(step: Step): string {
  if (step.kind !== "model") return typeof step.output === "string" ? step.output : JSON.stringify(step.output);
  const reply = step.output as { text?: string | null; tool_calls?: { fn_name: string }[] };
  if (reply.tool_calls?.length) return `Calls ${reply.tool_calls.map((call) => call.fn_name).join(", ")}`;
  return reply.text ?? "";
}

function Steps({ steps, moving }: { steps: Step[]; moving: boolean }) {
  return (
    <Panel title="Steps" actions={<span className="text-xs text-muted">{steps.length} recorded</span>}>
      {steps.length === 0 && !moving ? (
        <div className="px-4 py-10 text-center text-sm text-muted">No steps yet.</div>
      ) : (
        <ol className="divide-y divide-line">
          {steps.map((step) => {
            const kind = KIND[step.kind];
            const text = summary(step);
            return (
              <li key={step.name} className="fade-up px-4 py-3">
                <div className="flex items-baseline gap-3">
                  <span className="self-center text-muted [&_svg]:size-3.5" title={kind.label}>
                    {kind.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{step.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">
                    {step.tries > 1 ? `${step.tries} tries · ` : ""}
                    {ms(Date.parse(step.finished_at) - Date.parse(step.started_at))}
                  </span>
                </div>
                {text && (
                  <p className="markdown mt-1 line-clamp-3 pl-[1.625rem] text-sm text-muted wrap-anywhere">
                    {step.kind === "model" ? <InlineMarkdown text={text} /> : text}
                  </p>
                )}
                {step.kind !== "approval" && (
                  <Disclosure title="Recorded output" className="mt-1 pl-[1.625rem]">
                    <CodeBlock title={kind.label} text={JSON.stringify(step.output, null, 2)} />
                  </Disclosure>
                )}
              </li>
            );
          })}
          {moving && (
            <li className="flex items-center gap-2 px-4 py-3 text-sm text-muted">
              <Spinner /> Working…
            </li>
          )}
        </ol>
      )}
    </Panel>
  );
}
