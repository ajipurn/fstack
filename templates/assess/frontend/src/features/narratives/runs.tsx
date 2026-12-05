import { ArrowRotateLeft, Play, Xmark } from "@gravity-ui/icons";
import { useState } from "react";
import { Link } from "react-router";
import { ago, count, dateTime, tokens, usd } from "../../lib/format";
import { useHealth, usePrompts, useProviders } from "../../lib/hooks";
import {
  Button,
  buttonClass,
  Chip,
  Dialog,
  Drawer,
  Empty,
  Field,
  Input,
  ModelPicker,
  Panel,
  Progress,
  Select,
  Skeleton,
  Table,
  type TableColumn,
} from "../../ui";
import { useRun, useRunAction, useRuns, useStartRun } from "./hooks";
import { Facts, Problems, RunChip } from "./parts";
import { canRetry, isActive, promptProblems, runProgress } from "./status";
import type { As } from "./reviewer";
import type { Run, RunDetail } from "./types";

// ── generate ────────────────────────────────────────────────────────────────

export const MAX_CONCURRENCY = 16;
const SAVED = "fstack-starter:narratives:generate";
type Choice = { provider_id: string; model: string; concurrency: string };

function savedChoice(): Choice {
  try {
    const value = JSON.parse(localStorage.getItem(SAVED) ?? "null") as Partial<Choice> | null;
    if (value && typeof value === "object") return { provider_id: "", model: "", concurrency: "4", ...value };
  } catch {
    // private window: start empty
  }
  return { provider_id: "", model: "", concurrency: "4" };
}

/** Choose the provider, model and concurrency, then queue one run for the participants. */
export function GenerateDialog({
  open,
  onOpenChange,
  level,
  participantIds,
  skipped = 0,
  calls,
  reviewer,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  level: string;
  /** Those a run can write. */
  participantIds: string[];
  /** Chosen, but a run would skip them (no ratings, no library…). */
  skipped?: number;
  /** Model calls planned, one per paragraph. */
  calls: number;
  reviewer: string;
  onStarted?: (run: RunDetail) => void;
}) {
  const providers = useProviders();
  const prompts = usePrompts();
  const worker = useHealth().data?.worker;
  const start = useStartRun();
  const [choice, setChoice] = useState<Choice>(savedChoice);
  const enabled = (providers.data ?? []).filter((p) => p.enabled);
  const provider = enabled.find((p) => p.id === choice.provider_id) ?? enabled[0];
  const model = provider && provider.id === choice.provider_id ? choice.model : "";
  const concurrency = Number(choice.concurrency);
  const concurrencyOk = Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= MAX_CONCURRENCY;
  const missing = promptProblems(prompts.data);
  const ready = !!provider && !!model.trim() && concurrencyOk && missing.length === 0 && participantIds.length > 0;
  const update = (patch: Partial<Choice>) => setChoice((current) => ({ ...current, ...patch }));
  const close = (next: boolean) => {
    if (start.isPending) return;
    onOpenChange(next);
    if (!next) start.reset();
  };

  function submit() {
    if (!provider || !ready) return;
    const saved = { provider_id: provider.id, model: model.trim(), concurrency: String(concurrency) };
    try {
      localStorage.setItem(SAVED, JSON.stringify(saved));
    } catch {
      // generating works without it
    }
    start.mutate(
      { level, participant_ids: participantIds, provider_id: provider.id, model: model.trim(), concurrency, reviewer },
      {
        onSuccess: (run) => {
          onOpenChange(false);
          start.reset();
          onStarted?.(run);
        },
      },
    );
  }

  const people = participantIds.length;
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      width="36rem"
      title={people === 1 ? "Generate the narrative" : `Generate narratives for ${count(people)} participants`}
      description={`${level} · one model call per paragraph, ${count(calls)} in all (a failed check costs one more). Each section uses its prompt's active published version.`}
      footer={
        <>
          <Button onPress={() => close(false)}>Cancel</Button>
          <Button variant="primary" isDisabled={!ready} pending={start.isPending} onPress={submit}>
            <Play /> Generate
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {providers.isPending || prompts.isPending ? (
          <Skeleton className="h-32" />
        ) : !enabled.length ? (
          <Empty title="No providers yet" action={<Link to="/configure/providers" className={buttonClass({ size: "sm" })}>Add a provider</Link>}>
            Connect a provider in Configure first.
          </Empty>
        ) : (
          <div className="grid gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]">
            <Field label="Provider">
              <Select
                value={provider?.id ?? ""}
                disabled={start.isPending}
                onChange={(id) => update({ provider_id: id, model: "" })}
                options={enabled.map((p) => ({ value: p.id, label: p.name, description: p.models.length ? `${p.models.length} models` : "no models loaded" }))}
              />
            </Field>
            <Field label="Model">
              <ModelPicker
                aria-label="Model"
                models={provider?.models ?? []}
                value={model}
                disabled={!provider || start.isPending}
                onChange={(next) => provider && update({ provider_id: provider.id, model: next })}
              />
            </Field>
            <Field label="Concurrency" error={concurrencyOk ? undefined : `1 to ${MAX_CONCURRENCY}`}>
              <Input
                type="number"
                min={1}
                max={MAX_CONCURRENCY}
                step={1}
                value={choice.concurrency}
                invalid={!concurrencyOk}
                disabled={start.isPending}
                onChange={(event) => update({ concurrency: event.target.value })}
              />
            </Field>
          </div>
        )}
        {missing.length > 0 && (
          <div role="status" className="rounded-md bg-warn-soft px-3.5 py-3 text-xs text-warn-ink">
            <p className="mb-1 font-medium">The prompts aren’t ready to generate:</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {missing.map(({ key, problem }) => (
                <li key={key}>
                  <Link to={`/prompts/${key}`} className="mono underline underline-offset-2">
                    {key}
                  </Link>{" "}
                  {problem}
                </li>
              ))}
            </ul>
          </div>
        )}
        {missing.length === 0 && prompts.data && <p className="text-xs text-muted">All five section prompts have a published version.</p>}
        {skipped > 0 && (
          <p className="text-xs text-muted">
            {count(skipped)} chosen {skipped === 1 ? "participant is" : "participants are"} left out: a run can’t write them yet (see the board’s status).
          </p>
        )}
        {worker && !worker.online && (
          <p role="status" className="text-xs text-warn-ink">
            No worker is running: the run waits in the queue until <code className="mono">uv run tasks.py worker</code> starts.
          </p>
        )}
        <Problems error={start.error} title="Not queued" />
      </div>
    </Dialog>
  );
}

// ── the level's runs ────────────────────────────────────────────────────────

function cost(run: Pick<Run, "usage">): string {
  if (!run.usage) return "—";
  if (run.usage.cost_usd === null) return `${count(run.usage.unpriced_calls)} unpriced`;
  return usd(run.usage.cost_usd, { precise: true });
}

function RunProgress({ run }: { run: Run }) {
  const { done, total } = runProgress(run);
  const message = run.progress?.message;
  return (
    <Progress
      value={run.status === "queued" && done === 0 ? null : done}
      max={Math.max(total, 1)}
      label={message || (run.status === "queued" ? "Waiting for a worker" : "Writing")}
      valueLabel={`${count(done)} of ${count(total)}`}
      tone={run.counts.failed ? "warn" : "accent"}
    />
  );
}

/** The level's queued or running runs, each with its progress, counts and cost so far. */
export function ActiveRuns({ level, onOpen, as }: { level: string; onOpen: (id: string) => void; as: As }) {
  const runs = useRuns(level);
  const action = useRunAction();
  const shown = (runs.data ?? []).filter((run) => isActive(run) || run.stopping);
  if (!shown.length) return null;
  return (
    <div className="mb-4 space-y-3">
      {shown.map((run) => (
        <Panel
          key={run.id}
          title={
            <span className="flex items-center gap-2">
              <span className="font-medium">Generating narratives</span>
              <RunChip run={run} />
              <span className="truncate text-xs text-muted">
                {run.provider} · <span className="mono">{run.model}</span>
              </span>
            </span>
          }
          actions={
            <>
              <Button size="sm" variant="ghost" onPress={() => onOpen(run.id)}>
                Details
              </Button>
              {isActive(run) && (
                <Button
                  size="sm"
                  variant="ghost"
                  pending={action.isPending}
                  onPress={() => as((name) => action.mutate({ id: run.id, action: "cancel", reviewer: name }))}
                >
                  <Xmark /> Cancel
                </Button>
              )}
            </>
          }
          bodyClassName="grid gap-4 p-4 sm:grid-cols-[minmax(0,1fr)_auto]"
        >
          <RunProgress run={run} />
          <RunCounts run={run} />
        </Panel>
      ))}
    </div>
  );
}

function RunCounts({ run }: { run: Run }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted sm:justify-end">
      <Chip tone="ok">{count(run.counts.succeeded)} written</Chip>
      {run.counts.failed > 0 && <Chip tone="danger">{count(run.counts.failed)} failed</Chip>}
      {run.counts.skipped > 0 && <Chip>{count(run.counts.skipped)} skipped</Chip>}
      <span className="tabular-nums">
        {count(run.usage?.calls ?? 0)} calls · {cost(run)}
      </span>
    </div>
  );
}

const RUN_COLUMNS: TableColumn<Run>[] = [
  {
    id: "run",
    header: "Run",
    cell: (run) => (
      <div className="flex min-w-0 items-center gap-2">
        <RunChip run={run} />
        <span className="mono truncate text-xs text-ink-2">{run.model}</span>
      </div>
    ),
  },
  {
    id: "participants",
    header: "Participants",
    cell: (run) => {
      const { done, total } = runProgress(run);
      return (
        <span className="text-xs text-ink-2">
          {count(done)}/{count(total)} done
          {run.counts.failed > 0 && <span className="text-danger-ink"> · {count(run.counts.failed)} failed</span>}
          {run.counts.skipped > 0 && <span className="text-muted"> · {count(run.counts.skipped)} skipped</span>}
        </span>
      );
    },
  },
  { id: "calls", header: "Calls", numeric: true, cell: (run) => count(run.usage?.calls ?? 0) },
  { id: "cost", header: "Cost", numeric: true, cell: (run) => cost(run) },
  { id: "by", header: "By", cell: (run) => <span className="text-ink-2">{run.created_by}</span> },
  { id: "when", header: "Queued", numeric: true, className: "whitespace-nowrap", sortValue: (run) => run.created_at, firstSort: "descending", cell: (run) => <span className="text-muted">{ago(run.created_at)}</span> },
];

/** The level's recent runs; a row opens its participants. */
export function RunsTable({ level, onOpen }: { level: string; onOpen: (id: string) => void }) {
  const runs = useRuns(level);
  if (runs.isError) return <Problems error={runs.error} title="Can't read the runs" />;
  return (
    <Table
      aria-label="Narrative runs"
      columns={RUN_COLUMNS}
      rows={runs.data}
      loading={runs.isPending}
      rowLabel={(run) => `${run.status} ${run.model} ${run.created_at}`}
      onRowAction={(run) => onOpen(run.id)}
      empty={<Empty title="No runs yet">Tick participants on the board and generate their narratives.</Empty>}
    />
  );
}

type RunPerson = RunDetail["participants"][number];
const PERSON_TONE = { queued: "neutral", succeeded: "ok", failed: "danger", skipped: "neutral" } as const;

/** A run: each participant's status and reason, its progress and what its calls cost; retry or cancel it. */
export function RunDrawer({ id, onClose, as }: { id: string | null; onClose: () => void; as: As }) {
  const query = useRun(id);
  const action = useRunAction();
  const run = query.data;
  const columns: TableColumn<RunPerson>[] = [
    {
      id: "participant",
      header: "Participant",
      sortValue: (p) => p.ref ?? p.participant_id,
      cell: (p) => (
        <Link to={`/participants/${encodeURIComponent(p.participant_id)}`} className="outline-none focus-visible:underline" onClick={onClose}>
          <span className="font-medium text-ink">{p.name ?? "Removed participant"}</span> <span className="text-xs text-muted">{p.ref}</span>
        </Link>
      ),
    },
    { id: "status", header: "Status", sortValue: (p) => p.status, cell: (p) => <Chip tone={PERSON_TONE[p.status]}>{p.status}</Chip> },
    { id: "reason", header: "Reason", className: "max-w-[18rem]", cell: (p) => <span className="text-xs whitespace-normal text-ink-2">{p.reason ?? ""}</span> },
  ];
  return (
    <Drawer
      open={!!id}
      onOpenChange={(open) => !open && onClose()}
      width="44rem"
      title={run ? `Run · ${run.level}` : "Run"}
      description={run ? `${run.provider} · ${run.model} · queued by ${run.created_by} ${ago(run.created_at)}` : undefined}
      actions={
        run && (
          <>
            {isActive(run) && (
              <Button size="sm" variant="ghost" pending={action.isPending} onPress={() => as((name) => action.mutate({ id: run.id, action: "cancel", reviewer: name }))}>
                <Xmark /> Cancel
              </Button>
            )}
            {canRetry(run) && (run.counts.failed > 0 || run.counts.queued > 0) && (
              <Button size="sm" pending={action.isPending} onPress={() => as((name) => action.mutate({ id: run.id, action: "retry", reviewer: name }))}>
                <ArrowRotateLeft /> Retry {count(run.counts.failed + run.counts.queued)}
              </Button>
            )}
          </>
        )
      }
    >
      {!run ? (
        query.isError ? <Problems error={query.error} title="Can't read the run" /> : <Skeleton className="h-48" />
      ) : (
        <div className="space-y-6">
          <RunProgress run={run} />
          {run.error && run.status !== "cancelled" && <p className="text-xs text-danger-ink">{run.error}</p>}
          <Facts
            items={[
              ["Status", <RunChip key="s" run={run} />],
              ["Calls", `${count(run.usage?.calls ?? 0)}${run.usage?.errors ? ` · ${count(run.usage.errors)} errors` : ""} · ${tokens(run.usage?.tokens ?? 0)} tokens`],
              ["Cost", cost(run)],
              ["Language", run.language],
              ["Concurrency", count(run.concurrency)],
              ["Rules", `${run.ranking_rule} · ${run.selection_rule}`],
              ["Prompts", Object.values(run.prompts).map((p) => `${p.key} v${p.version}`).join(", ")],
              ["Finished", run.finished_at ? dateTime(run.finished_at) : "—"],
            ]}
          />
          <Table
            aria-label="The run's participants"
            columns={columns}
            rows={run.participants}
            rowKey={(p) => p.participant_id}
            rowLabel={(p) => `${p.ref ?? p.participant_id} ${p.status}`}
          />
        </div>
      )}
    </Drawer>
  );
}
